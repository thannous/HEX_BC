import "server-only";
import { MAIL_LIMIT, MAIL_TOO_LARGE } from "@/lib/email/message";

import {
  AFFAIRE_INTAKE_BUCKET,
  isIntakeEmail,
  inferAffaireIntakeMimeType,
} from "@/lib/affaires/intake";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { readLinkedDriveDocument } from "@/lib/affaires/google-drive/content";
import { DriveError } from "@/lib/affaires/google-drive/errors";
import {
  ApiError,
  badRequest,
  internalError,
  notFound,
} from "@/lib/http/api-response";

const MAX_BYTES = 50 * 1024 * 1024;
const INLINE_TYPES = new Set([
  "message/rfc822",
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "text/plain",
  "text/csv",
]);

/** Reads the active dossier piece with the same tenant/project boundary as its listing. */
export async function readAffaireDocumentSource(
  projectId: string,
  documentId: string,
  download: boolean,
  /** Stops the download (storage or Drive) when the caller no longer waits for it. */
  signal?: AbortSignal,
) {
  const { context, project } = await requireAffaireAccess(projectId, "read");
  const { data, error } = await context.supabase
    .from("affaire_intake_documents")
    .select(
      "tenant_id,file_name,mime_type,size_bytes,storage_path,drive_connection_id,drive_file_id",
    )
    .eq("tenant_id", context.tenantId)
    .eq("project_id", project.id)
    .eq("id", documentId)
    .eq("upload_status", "uploaded")
    .is("deleted_at", null)
    .is("deletion_token", null)
    .maybeSingle();
  if (error) throw internalError("Impossible de charger le document.", error);
  if (!data || (!data.storage_path && !data.drive_file_id))
    throw notFound("Ce document n'est plus disponible dans l'affaire.");
  if (data.size_bytes <= 0 || data.size_bytes > MAX_BYTES)
    throw badRequest("La taille du document ne permet pas son ouverture.");
  const storedType = data.mime_type?.split(";")[0].trim().toLowerCase();
  // A piece stored without a type is known by its name, as the assistant's
  // reader knows it: a PDF it cites must open at the cited page.
  const email = isIntakeEmail(data.file_name, storedType);
  if (email && !download && data.size_bytes > MAIL_LIMIT) throw badRequest(MAIL_TOO_LARGE);
  const mimeType = email ? "message/rfc822" :
    storedType && storedType !== "application/octet-stream"
      ? storedType
      : (inferAffaireIntakeMimeType(data.file_name) ??
        "application/octet-stream");
  if (!download && !INLINE_TYPES.has(mimeType))
    throw badRequest(
      "L'aperçu de ce format n'est pas disponible. Téléchargez le document pour l'ouvrir.",
    );
  let content: Blob | Uint8Array;
  if (data.storage_path) {
    const stored = await context.supabase.storage
      .from(AFFAIRE_INTAKE_BUCKET)
      .download(data.storage_path, undefined, signal ? { signal } : undefined);
    if (stored.error || !stored.data)
      throw notFound(
        "Le fichier n'est plus disponible. Actualisez le dossier.",
      );
    if (stored.data.size > MAX_BYTES)
      throw badRequest("Le document dépasse la taille autorisée.");
    content = stored.data;
  } else {
    try {
      content = (await readLinkedDriveDocument(data, signal)).bytes;
    } catch (cause) {
      if (cause instanceof DriveError)
        throw new ApiError({
          status: cause.status,
          code: cause.code,
          message: cause.message,
        });
      throw cause;
    }
  }
  const byteLength = content instanceof Blob ? content.size : content.byteLength;
  if (email && !download && byteLength > MAIL_LIMIT) throw badRequest(MAIL_TOO_LARGE);
  if (!byteLength || byteLength > MAX_BYTES)
    throw badRequest("Le document est vide ou dépasse la taille autorisée.");
  return {
    content,
    byteLength,
    fileName: data.file_name,
    mimeType: download
      ? "application/octet-stream"
      : mimeType === "text/csv"
        ? "text/plain; charset=utf-8"
        : mimeType,
  };
}

/** Only parsers that need random access should materialize the full byte array. */
export async function readAffaireDocumentPreview(...args: Parameters<typeof readAffaireDocumentSource>) {
  const { content, fileName, mimeType } = await readAffaireDocumentSource(...args);
  const bytes = content instanceof Blob ? new Uint8Array(await content.arrayBuffer()) : content;
  return { bytes, fileName, mimeType };
}
