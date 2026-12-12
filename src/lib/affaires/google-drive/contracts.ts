import { z } from "zod";
import {
  AFFAIRE_INTAKE_ALLOWED_EXTENSIONS,
  getAffaireIntakeAllowedMimeTypes,
} from "@/lib/affaires/intake";

export const DRIVE_READ_SCOPE =
  "https://www.googleapis.com/auth/drive.readonly";
export const DRIVE_WRITE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const drivePurposeSchema = z.enum(["read", "write"]);
export const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
// Full-size file and folder IDs for 64 links use 27,223 of the route’s 32,768 JSON bytes.
export const DRIVE_MAX_FILES = 64;
export const DRIVE_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const DRIVE_OAUTH_START_PATH = "/api/google-drive/oauth/start";
export const driveIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
export const driveFileSchema = z.object({
  id: driveIdSchema,
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255),
  version: z.string().regex(/^\d+$/).optional(),
  size: z.string().regex(/^\d+$/).optional(),
  modifiedTime: z.string().optional(),
  parents: z.array(driveIdSchema).optional(),
  driveId: driveIdSchema.optional(),
  trashed: z.boolean().optional(),
  capabilities: z.object({ canDownload: z.boolean().optional() }).optional(),
  md5Checksum: z.string().optional(),
  shortcutDetails: z
    .object({
      targetId: driveIdSchema,
      targetMimeType: z.string().max(255).optional(),
    })
    .optional(),
});
export type DriveFile = z.infer<typeof driveFileSchema>;
// "root" is My Drive; a shared drive is browsed from its root folder, whose id is the drive id.
export const driveLocationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("folder"), folderId: driveIdSchema }).strict(),
  z.object({ kind: z.literal("shared_with_me") }).strict(),
  z.object({ kind: z.literal("shared_drives") }).strict(),
]);
export type DriveLocation = z.infer<typeof driveLocationSchema>;
const connectionIdSchema = z.string().uuid();
export const driveRequestSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("list"),
      connectionId: connectionIdSchema,
      location: driveLocationSchema,
      pageToken: z.string().max(2048).optional(),
    })
    .strict(),
  z.object({ action: z.literal("picker_read"), connectionId: connectionIdSchema }).strict(),
  // Each file names the folder it was chosen in, if any, so its link keeps that folder.
  z
    .object({
      action: z.literal("link_files"),
      connectionId: connectionIdSchema,
      files: z
        .array(
          z
            .object({ id: driveIdSchema, folderId: driveIdSchema.optional() })
            .strict(),
        )
        .min(1)
        .max(DRIVE_MAX_FILES),
    })
    .strict(),
  z
    .object({
      action: z.literal("link_folder"),
      connectionId: connectionIdSchema,
      folderId: driveIdSchema,
    })
    .strict(),
  z.object({ action: z.literal("unlink_folder") }).strict(),
  z.object({ action: z.literal("check_version"), documentId: z.string().uuid() }).strict(),
  z
    .object({
      action: z.literal("disconnect"),
      connectionId: connectionIdSchema,
      grantVersion: z.string().uuid(),
    })
    .strict(),
]);
export type DriveRequest = z.infer<typeof driveRequestSchema>;

export const driveVersionStatusSchema = z.enum(["unchanged", "newer", "unknown"]);
export type DriveVersionStatus = z.infer<typeof driveVersionStatusSchema>;

export const driveConnectionSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
  displayName: z.string(),
  status: z.enum(["active", "reconnect_required"]),
  writeEnabled: z.boolean(),
  grantVersion: z.string().uuid(),
  connectedAt: z.string(),
});
export type DriveConnection = z.infer<typeof driveConnectionSchema>;
export const driveConnectionStateSchema = z.object({
  enabled: z.boolean(),
  writingAvailable: z.boolean(),
  pickerRead: z.literal(true).optional(),
  connection: driveConnectionSchema.nullable(),
});
/** What became of the Google grant of a removed account: stillUsed when another connection keeps it. */
export const driveGrantReleaseSchema = z.object({
  revoked: z.boolean(),
  stillUsed: z.boolean(),
});
export type DriveGrantRelease = z.infer<typeof driveGrantReleaseSchema>;
export function driveRemovalNotice(account: string, release: DriveGrantRelease) {
  if (release.revoked) return `${account} retiré de MergeOne et son accès Google révoqué.`;
  if (release.stillUsed)
    return `${account} retiré. Il reste connecté ailleurs dans MergeOne : son accès Google n'est pas révoqué.`;
  return `${account} retiré de MergeOne, mais Google n'a pas confirmé la révocation de son accès. Révoquer MergeOne dans Google peut aussi couper les autres connexions de ce compte à l’application.`;
}
const ownConnection = {
  connectionId: connectionIdSchema,
  grantVersion: z.string().uuid(),
};
export const driveConnectionRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("disconnect"), ...ownConnection }).strict(),
  z.object({ action: z.literal("disable_write"), ...ownConnection }).strict(),
  z.object({ action: z.literal("picker"), ...ownConnection }).strict(),
  z
    .object({
      action: z.literal("comment"),
      ...ownConnection,
      fileId: driveIdSchema,
      content: z.string().trim().min(1).max(4000),
    })
    .strict(),
  z
    .object({
      action: z.literal("rename"),
      ...ownConnection,
      fileId: driveIdSchema,
      name: z.string().trim().min(1).max(255),
    })
    .strict(),
]);
export type DriveConnectionRequest = z.infer<
  typeof driveConnectionRequestSchema
>;
export type DriveFolderLink = {
  folderId: string;
  folderName: string;
  sharedDriveId: string | null;
  connectionId: string | null;
  linkedAt: string;
  url: string;
};
/** A Drive piece of the affaire: MergeOne keeps the link, the file stays in Drive. */
export type DriveProvenance = {
  provider: "google_drive";
  fileId: string;
  sourceName: string;
  sourceUrl: string;
  folderId: string | null;
  folderName: string | null;
  revision: string | null;
  linkedAt: string;
  connectionAvailable: boolean;
};
export type DriveLinkedFile = {
  documentId: string;
  uploadId: string;
  source: DriveProvenance;
};
export type DriveListing = {
  location: DriveLocation;
  folder?: DriveFile;
  files: DriveFile[];
  nextPageToken?: string;
};
export type DriveLinkResult = {
  fileId: string;
  name: string;
  status: "linked" | "already_linked" | "failed";
  message: string;
  documentId?: string;
  retryable?: boolean;
};
export type DriveState = {
  enabled: boolean;
  pickerRead?: true;
  projectName: string;
  connections: DriveConnection[];
  folder: DriveFolderLink | null;
  links: DriveLinkedFile[];
};

export const DRIVE_OAUTH_OUTCOMES = {
  connected:
    "Compte Google ajouté. Il reste enregistré pour vos prochaines visites.",
  refused: "Connexion Google annulée. Aucun compte ajouté.",
  scope:
    "La lecture de Google Drive n'a pas été accordée. Recommencez en autorisant l'accès à Drive.",
  offline:
    "Google n'a pas accordé d'accès durable. Réessayez ou contactez votre administrateur. Ne retirez pas MergeOne de votre compte Google.",
  expired:
    "La connexion a expiré ou a été ouverte depuis une autre session. Recommencez.",
  disabled: "Google Drive n'est pas activé sur cet environnement.",
  failed: "Le compte Google n'a pas pu être ajouté. Réessayez.",
  account:
    "Utilisez le compte Google déjà enregistré, ou retirez-le pour en changer. Si vous avez autorisé un autre compte chez Google, vérifiez ses autorisations dans votre compte Google.",
  writing:
    "Écriture activée pour les fichiers choisis. La lecture du Drive reste disponible.",
  picker_unavailable:
    "L’écriture attend la configuration du sélecteur Google sur cet environnement.",
} as const;
export type DriveOAuthOutcome = keyof typeof DRIVE_OAUTH_OUTCOMES;

export const driveFileUrl = (fileId: string) =>
  `https://drive.google.com/file/d/${fileId}/view`;
export const driveFolderUrl = (folderId: string) =>
  `https://drive.google.com/drive/folders/${folderId}`;

const GOOGLE_PDF_EXPORT_TYPES = new Set([
  "application/vnd.google-apps.document",
  "application/vnd.google-apps.spreadsheet",
  "application/vnd.google-apps.presentation",
]);

export function isDrivePdfExport(file: DriveFile) {
  return GOOGLE_PDF_EXPORT_TYPES.has(file.mimeType);
}

export function driveFileReadRejection(file: DriveFile) {
  if (!isDrivePdfExport(file)) return driveFileRejection(file);
  if (file.trashed) return "Fichier supprimé de Drive.";
  if (file.capabilities?.canDownload === false)
    return "Lecture interdite par le propriétaire.";
  if (!file.version) return "Révision source indisponible.";
  return null;
}

export function driveFilePreviewMime(file: DriveFile) {
  if (isDrivePdfExport(file)) return "application/pdf";
  switch (file.mimeType) {
    case "application/pdf":
    case "image/png":
    case "image/jpeg":
    case "image/webp":
      return file.mimeType;
    case "text/csv":
    case "text/plain":
      return "text/plain; charset=utf-8";
    default:
      return null;
  }
}

export function driveFileRejection(file: DriveFile): string | null {
  if (file.trashed) return "Fichier supprimé de Drive.";
  if (file.mimeType === "application/vnd.google-apps.spreadsheet") {
    return "Pour lier cette feuille Google Sheets, exportez-la au format Excel (.xlsx) puis choisissez le fichier exporté.";
  }
  if (file.mimeType.startsWith("application/vnd.google-apps.")) {
    return "Google Docs, Sheets, Slides et raccourcis vers un fichier ne peuvent pas encore être liés.";
  }
  if (file.capabilities?.canDownload === false)
    return "Lecture interdite par le propriétaire.";
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (
    !(AFFAIRE_INTAKE_ALLOWED_EXTENSIONS as readonly string[]).includes(
      extension,
    ) ||
    !getAffaireIntakeAllowedMimeTypes(file.name).includes(
      file.mimeType,
    )
  ) {
    return "Format non pris en charge.";
  }
  const size = Number(file.size);
  if (!Number.isSafeInteger(size) || size <= 0)
    return "Fichier vide ou taille inconnue.";
  if (size > DRIVE_MAX_FILE_BYTES) return "Le fichier dépasse 50 Mo.";
  if (!file.version) return "Révision source indisponible.";
  return null;
}
