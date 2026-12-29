import { readAllRows } from "@/lib/supabase/read-all";
import { conflict } from "@/lib/http/api-response";
import { hashIntakeContent } from "@/lib/affaires/intake-content-identity";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  AFFAIRE_INTAKE_BUCKET,
  getAffaireIntakeFileExtension,
} from "@/lib/affaires/intake";
import { DriveError } from "@/lib/affaires/google-drive/errors";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { stableImportPlanSetId, stableIntakePlanFileId } from "@/lib/takeoff/default-import-plan-set-id";
import {
  AFFAIRE_INTAKE_PLAN_SET_METADATA,
  DEFAULT_IMPORT_PLAN_SET_NAME,
  selectProjectImportPlanSet,
} from "@/lib/takeoff/default-import-plan-set";
import {
  PLAN_FILE_ORIGINAL_NAME_KEY,
  buildPlanFileStoragePath,
  normalizePlanFileOriginalName,
  sanitizePlanPdfFilename,
} from "@/lib/takeoff/plan-file-display-name";
import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import type { Database } from "@/types/database";
import { isRecord } from "@/lib/value-guards";

type Supabase = SupabaseClient<Database>;

type SyncProject = {
  id: string;
  tenant_id: string;
};

export type SyncDocument = {
  id: string;
  tenant_id?: string;
  upload_id: string;
  created_by: string | null;
  storage_path: string | null;
  file_name: string;
  mime_type: string | null;
  size_bytes: number;
  upload_status: string;
  classification_status: string;
  document_kind: string;
  classified_at?: string | null;
  plan_copy_generation?: string | null;
  source_provider?: string | null;
  drive_connection_id?: string | null;
  drive_file_id?: string | null;
};

/** Reads a Drive-linked piece with the account that linked it (google-drive/content). */
export type LinkedDrivePlanReader = (document: { tenant_id: string; mime_type: string | null;
  drive_connection_id: string | null; drive_file_id: string | null }) => Promise<{ bytes: ArrayBuffer | Uint8Array }>;

type PlanSetRow = {
  id: string;
  estimate_version_id: string | null;
  name: string;
  metadata: Record<string, unknown>;
  updated_at: string;
  file_count: number;
};

export type PlanFileRow = {
  id: string;
  file_path: string;
  file_size_bytes?: number;
  metadata: Record<string, unknown>;
};

// A Drive plan has no stored source: its copy names the Drive file instead of a storage path.
type IntakePlanFileMetadata = {
  source: "affaire-intake";
  intake_document_id: string;
  intake_upload_id: string;
  intake_storage_path: string | null;
  intake_drive_file_id?: string;
  intake_classified_at: string | null;
  intake_generation: string | null;
  [PLAN_FILE_ORIGINAL_NAME_KEY]?: string;
};
function isDrivePlanSource(document: Pick<SyncDocument, "source_provider" | "storage_path" | "drive_file_id">) {
  return document.source_provider === "google_drive" && !document.storage_path && Boolean(document.drive_file_id);
}

/** A plan of the dossier that the takeoff reads: an uploaded, classified PDF plan, whatever its source. */
function isClassifiedPdfPlan(document: SyncDocument) {
  if (
    document.upload_status !== "uploaded" ||
    document.classification_status !== "classified" ||
    document.document_kind !== "plans"
  ) {
    return false;
  }

  if (document.mime_type?.toLowerCase() === "application/pdf") {
    return true;
  }

  return getAffaireIntakeFileExtension(document.file_name) === "pdf";
}

/** A dossier piece that must have a working copy in the affaire's plan set: an uploaded, classified PDF plan. */
function isEligiblePlanDocument(document: SyncDocument) {
  return isClassifiedPdfPlan(document) && Boolean(document.storage_path || isDrivePlanSource(document));
}

function normalizeMetadata(value: unknown) {
  return isRecord(value) ? value : {};
}

function toIntakeDocumentId(planFile: PlanFileRow) {
  const intakeDocumentId = planFile.metadata.intake_document_id;
  return typeof intakeDocumentId === "string" ? intakeDocumentId : null;
}

/**
 * Whether a working copy holds its dossier piece's current generation: its generation marker, or, for a copy made before
 * generations were recorded, the classification it was made from (also what an analysis's « Dossier modifié » compares).
 */
export function isSameIntakePlanGeneration(file: Pick<PlanFileRow, "metadata">,
  document: Pick<SyncDocument, "storage_path" | "source_provider" | "drive_file_id" | "plan_copy_generation" | "classified_at">) {
  if (file.metadata.intake_storage_path !== document.storage_path) return false;
  if (isDrivePlanSource(document) && file.metadata.intake_drive_file_id !== document.drive_file_id) return false;
  // Older copies predate the generation marker; keep them until a cleanup has
  // actually been reserved, rather than migrating or deleting user files.
  if ("intake_generation" in file.metadata) return file.metadata.intake_generation === (document.plan_copy_generation ?? null);
  return !("intake_classified_at" in file.metadata) || file.metadata.intake_classified_at === (document.classified_at ?? null);
}

/**
 * The plans of the dossier that the plan set does not hold as working copies of their current generation: a copy not
 * made yet, removed, skipped because Google Drive could not be read, or a piece with no usable source at all. Nothing
 * analyses them until they have one, so an analysis that starts on its own names them instead of reading the other
 * plans as if they were all.
 */
export function findIntakePlansWithoutWorkingCopy(documents: SyncDocument[], files: PlanFileRow[]) {
  const copies = new Map<string, PlanFileRow[]>();
  for (const file of files) {
    const documentId = file.metadata.source === "affaire-intake" ? toIntakeDocumentId(file) : null;
    if (documentId && file.metadata.intake_cleanup_pending !== true) copies.set(documentId, [...(copies.get(documentId) ?? []), file]);
  }
  return documents.filter((document) => isClassifiedPdfPlan(document)
    && !(copies.get(document.id) ?? []).some((file) => isSameIntakePlanGeneration(file, document)));
}

async function findProjectPlanSet(input: {
  supabase: Supabase;
  project: SyncProject;
}) {
  const { data, error } = await readAllRows(() => input.supabase
    .from("plan_sets")
    .select("id, estimate_version_id, name, metadata, updated_at, plan_files(count)", { count: "exact" })
    .eq("project_id", input.project.id)
    .order("updated_at", { ascending: false }));

  if (error) {
    throw error;
  }

  const planSets = ((data ?? []) as unknown[])
    .map((row) => {
      if (!isRecord(row) || typeof row.id !== "string" || typeof row.name !== "string") {
        return null;
      }

      return {
        id: row.id,
        estimate_version_id:
          typeof row.estimate_version_id === "string" ? row.estimate_version_id : null,
        name: row.name,
        metadata: normalizeMetadata(row.metadata),
        updated_at: typeof row.updated_at === "string" ? row.updated_at : "",
        file_count: Array.isArray(row.plan_files) && isRecord(row.plan_files[0]) && typeof row.plan_files[0].count === "number"
          ? row.plan_files[0].count : 0,
      } satisfies PlanSetRow;
    })
    .filter((row): row is PlanSetRow => row !== null);

  return selectProjectImportPlanSet(planSets);

}

async function createProjectPlanSet(input: {
  supabase: Supabase;
  project: SyncProject;
  createdBy: string | null;
}) {
  const response = await input.supabase
    .from("plan_sets")
    .insert(
      {
        id: stableImportPlanSetId(input.project.tenant_id, input.project.id, null),
        tenant_id: input.project.tenant_id,
        project_id: input.project.id,
        estimate_version_id: null,
        name: DEFAULT_IMPORT_PLAN_SET_NAME,
        metadata: AFFAIRE_INTAKE_PLAN_SET_METADATA,
        created_by: input.createdBy,
      }
    )
    .select("id, estimate_version_id, name, metadata")
    .single();
  const createdData = response.data as unknown;
  const insertError = response.error;

  if (insertError?.code === "23505") {
    const existing = await findProjectPlanSet(input);
    if (existing) return existing;
  }

  if (insertError || !createdData || !isRecord(createdData) || typeof createdData.id !== "string") {
    throw insertError ?? new Error("Unable to create intake plan set.");
  }

  return {
    id: createdData.id,
    estimate_version_id:
      typeof createdData.estimate_version_id === "string"
        ? createdData.estimate_version_id
        : null,
    name: typeof createdData.name === "string" ? createdData.name : DEFAULT_IMPORT_PLAN_SET_NAME,
    metadata: normalizeMetadata(createdData.metadata),
    updated_at: typeof createdData.updated_at === "string" ? createdData.updated_at : "",
    file_count: 0,
  } satisfies PlanSetRow;
}

async function listSyncedPlanFiles(input: {
  supabase: Supabase;
  planSetId: string;
}) {
  const { data, error } = await readAllRows(() => input.supabase
    .from("plan_files")
    .select("id, file_path, file_size_bytes, metadata", { count: "exact" })
    .eq("plan_set_id", input.planSetId));

  if (error) {
    throw error;
  }

  return ((data ?? []) as unknown[])
    .map((row) => {
      if (!isRecord(row) || typeof row.id !== "string" || typeof row.file_path !== "string") {
        return null;
      }

      const metadata = normalizeMetadata(row.metadata);
      if (metadata.source !== "affaire-intake") {
        return null;
      }

      return {
        id: row.id,
        file_path: row.file_path,
        ...(typeof row.file_size_bytes === "number" ? { file_size_bytes: row.file_size_bytes } : {}),
        metadata,
      } satisfies PlanFileRow;
    })
    .filter((row): row is PlanFileRow => row !== null);
}

async function deleteSyncedPlanFiles(input: {
  supabase: Supabase;
  files: PlanFileRow[];
}) {
  if (input.files.length === 0) {
    return 0;
  }

  let removed = 0;
  for (const file of input.files) {
    // An older classifier snapshot cannot retire another import's eligible plan.
    // The database reserves cleanup under a lock; metadata remains for Storage RLS.
    const { data: path, error } = await input.supabase.rpc("delete_stale_intake_plan_file",
      { p_file_id: file.id });
    if (error) throw error;
    if (typeof path !== "string") continue;
    const { error: storageError } = await input.supabase.storage.from(PLAN_FILES_BUCKET).remove([path]);
    if (storageError) throw storageError;
    const remaining = await input.supabase.storage.from(PLAN_FILES_BUCKET).download(path);
    const status = Number((remaining.error as { statusCode?: string; status?: number } | null)?.statusCode
      ?? (remaining.error as { status?: number } | null)?.status);
    if (remaining.data || !remaining.error || ![400, 404].includes(status)) throw new Error("Plan cleanup storage removal was not confirmed");
    const { error: deleteError } = await input.supabase.from("plan_files").delete()
      .eq("id", file.id).contains("metadata", { intake_cleanup_pending: true });
    if (deleteError) throw deleteError;
    removed += 1;
  }
  return removed;
}

class IntakePlanCopyRequiresReimport extends Error {}
class DrivePlanUnreadable extends Error {}
// The caller's lease could not be renewed before a Drive read: the whole sync stops with its cause.
class IntakePlanSyncStopped extends Error {}

// The working copy of a Drive plan is read from Drive with the linker's account. An account
// that must reconnect, or Drive turned off, leaves the plan without a copy until a later sync.
async function readDrivePlanSource(input: { project: SyncProject; document: SyncDocument; readDriveDocument?: LinkedDrivePlanReader;
  beforeDriveRead?: () => Promise<void> }) {
  if (!input.readDriveDocument) throw new DrivePlanUnreadable("Drive reader unavailable.");
  try {
    await input.beforeDriveRead?.();
  } catch (cause) {
    throw new IntakePlanSyncStopped("Intake plan sync stopped before a Drive read.", { cause });
  }
  try {
    const { bytes } = await input.readDriveDocument({ tenant_id: input.document.tenant_id ?? input.project.tenant_id,
      mime_type: input.document.mime_type, drive_connection_id: input.document.drive_connection_id ?? null,
      drive_file_id: input.document.drive_file_id ?? null });
    return new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
  } catch (error) {
    if (error instanceof DriveError) throw new DrivePlanUnreadable(`${error.code}: ${error.message}`);
    throw error;
  }
}

async function createSyncedPlanFile(input: {
  supabase: Supabase;
  project: SyncProject;
  planSetId: string;
  document: SyncDocument;
  existing?: PlanFileRow;
  readDriveDocument?: LinkedDrivePlanReader;
  beforeDriveRead?: () => Promise<void>;
}) {
  const sourcePath = input.document.storage_path;
  const drive = isDrivePlanSource(input.document);
  if (!sourcePath && !drive) return;
  // Legacy v4 paths are permitted temporarily for the old worker during rollout.
  // The new worker never uploads to them, so it cannot resurrect a removed row.
  if (input.existing && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.existing.id)) {
    throw new IntakePlanCopyRequiresReimport();
  }
  if (input.existing && !isSameIntakePlanGeneration(input.existing, input.document)) {
    throw new Error("The existing plan copy belongs to another intake generation.");
  }
  let sourceBlob: Blob;
  if (sourcePath) {
    const { data, error: downloadError } = await input.supabase.storage
      .from(AFFAIRE_INTAKE_BUCKET).download(sourcePath);
    if (downloadError || !data) throw downloadError ?? new Error("Unable to download intake document.");
    if (data.size !== input.document.size_bytes || data.size === 0) {
      throw new Error("La copie du plan dans le dossier est incomplète.");
    }
    sourceBlob = data;
  } else {
    sourceBlob = await readDrivePlanSource(input);
    if (sourceBlob.size === 0) throw new Error("Le plan lu dans Google Drive est vide.");
    // A reservation records the size of the copy it was made for: other bytes cannot complete it.
    if (input.existing?.file_size_bytes !== undefined && input.existing.file_size_bytes !== sourceBlob.size) {
      throw new IntakePlanCopyRequiresReimport();
    }
  }

  const sourceKey = sourcePath ?? `google-drive:${input.document.drive_file_id}`;
  const fileId = input.existing?.id ?? stableIntakePlanFileId(
    input.project.tenant_id, input.planSetId, input.document.id, sourceKey, input.document.plan_copy_generation ?? null
  );
  const fileName = input.existing?.file_path.split("/").at(-1) ?? sanitizePlanPdfFilename(input.document.file_name);
  const filePath = input.existing?.file_path ?? buildPlanFileStoragePath({
    tenantId: input.project.tenant_id, setId: input.planSetId, fileId, fileName,
  });
  const originalFileName = normalizePlanFileOriginalName(input.document.file_name);
  const metadata: IntakePlanFileMetadata = {
    source: "affaire-intake", intake_document_id: input.document.id,
    intake_upload_id: input.document.upload_id, intake_storage_path: sourcePath ?? null,
    ...(drive ? { intake_drive_file_id: input.document.drive_file_id! } : {}),
    intake_classified_at: input.document.classified_at ?? null,
    intake_generation: input.document.plan_copy_generation ?? null,
    ...(originalFileName ? { [PLAN_FILE_ORIGINAL_NAME_KEY]: originalFileName } : {}),
  };

  if (!input.existing) {
    // Persist the deterministic reservation before upload: Storage RLS can then
    // authorize the path and a later refresh can recover an interrupted upload.
    const { error: insertError } = await input.supabase.from("plan_files").insert({
      id: fileId, tenant_id: input.project.tenant_id, plan_set_id: input.planSetId,
      file_path: filePath, file_name: fileName, file_type: "application/pdf",
      file_size_bytes: sourceBlob.size, page_count: null, file_hash: null,
      metadata, created_by: input.document.created_by,
    });
    if (insertError) {
      if (insertError.code !== "23505") throw insertError;
      const { data: existing, error } = await input.supabase.from("plan_files")
        .select("id,file_path,file_size_bytes,metadata").eq("id", fileId).maybeSingle();
      const row = existing as PlanFileRow | null;
      if (error || !row || row.file_path !== filePath || row.metadata?.intake_document_id !== input.document.id ||
          row.metadata?.intake_storage_path !== (sourcePath ?? null) || row.metadata?.intake_drive_file_id !== metadata.intake_drive_file_id ||
          row.metadata?.intake_classified_at !== (input.document.classified_at ?? null) ||
          row.metadata?.intake_generation !== (input.document.plan_copy_generation ?? null) ||
          row.metadata?.source !== "affaire-intake") {
        throw insertError;
      }
      // A concurrent sync reserved this copy for another Drive revision: it completes it.
      if (drive && row.file_size_bytes !== sourceBlob.size) {
        throw new DrivePlanUnreadable("A concurrent sync reserved this copy for another Drive revision.");
      }
    }
  }

  const storage = input.supabase.storage.from(PLAN_FILES_BUCKET);
  const { error: uploadError } = await storage.upload(filePath, sourceBlob, {
    contentType: "application/pdf", upsert: false,
  });
  if (uploadError) {
    // Another producer may have uploaded the same bytes after the reservation.
    const { data: stored, error: readError } = await storage.download(filePath);
    if (readError || !stored) throw uploadError;
    if (stored.size !== sourceBlob.size || await hashIntakeContent(stored) !== await hashIntakeContent(sourceBlob)) {
      throw new IntakePlanCopyRequiresReimport();
    }
  }
}

export async function syncTakeoffPlanSetFromAffaireIntake(input: {
  supabase: Supabase;
  project: SyncProject;
  documents: SyncDocument[];
  selectedDocumentIds?: ReadonlySet<string>;
  readDriveDocument?: LinkedDrivePlanReader;
  /** Runs before each Drive read, e.g. to renew a worker lease; its failure stops the sync. */
  beforeDriveRead?: () => Promise<void>;
}) {
  const enabled = await isTakeoffEnabled(input.project.tenant_id, {
    supabase: input.supabase,
  });

  if (!enabled) {
    return {
      syncedDocumentCount: 0,
      removedDocumentCount: 0,
    };
  }

  const selected = input.selectedDocumentIds;
  const eligibleDocuments = input.documents.filter(document =>
    (!selected || selected.has(document.id)) && isEligiblePlanDocument(document)
  );
  let planSet = await findProjectPlanSet({
    supabase: input.supabase,
    project: input.project,
  });

  if (!planSet && eligibleDocuments.length === 0) {
    return {
      syncedDocumentCount: 0,
      removedDocumentCount: 0,
    };
  }

  if (!planSet) {
    planSet = await createProjectPlanSet({
      supabase: input.supabase,
      project: input.project,
      createdBy: eligibleDocuments[0]?.created_by ?? null,
    });
  }

  const syncedPlanFiles = await listSyncedPlanFiles({
    supabase: input.supabase,
    planSetId: planSet.id,
  });

  const syncedByDocumentId = new Map<string, PlanFileRow>();
  for (const file of syncedPlanFiles) {
    const intakeDocumentId = toIntakeDocumentId(file);
    if (intakeDocumentId && file.metadata.intake_cleanup_pending !== true) {
      syncedByDocumentId.set(intakeDocumentId, file);
    }
  }

  const desiredDocuments = new Map(eligibleDocuments.map((document) => [document.id, document]));
  const staleFiles = syncedPlanFiles.filter((file) => {
    const intakeDocumentId = toIntakeDocumentId(file);
    if (selected && (!intakeDocumentId || !selected.has(intakeDocumentId))) return false;
    const document = intakeDocumentId ? desiredDocuments.get(intakeDocumentId) : undefined;
    return intakeDocumentId !== null && (file.metadata.intake_cleanup_pending === true || !document || !isSameIntakePlanGeneration(file, document));
  });
  for (const file of staleFiles) {
    const documentId = toIntakeDocumentId(file);
    if (documentId && syncedByDocumentId.get(documentId)?.id === file.id) syncedByDocumentId.delete(documentId);
  }

  const removedDocumentCount = await deleteSyncedPlanFiles({
    supabase: input.supabase,
    files: staleFiles,
  });

  const failures: Array<{ documentId: string; error: unknown }> = [];
  let syncedDocumentCount = 0;

  for (const document of eligibleDocuments) {
    const existing = syncedByDocumentId.get(document.id);
    try {
      if (existing && isSameIntakePlanGeneration(existing, document)) {
        // A Drive copy holds the bytes read from Drive, recorded on its own row.
        const expectedSize = isDrivePlanSource(document) ? existing.file_size_bytes ?? 0 : document.size_bytes;
        const { data: object, error } = await input.supabase.storage.from(PLAN_FILES_BUCKET).info(existing.file_path);
        if (!error && object?.size === expectedSize && expectedSize > 0) continue;
        const status = Number(error?.statusCode ?? error?.status);
        if (error && status !== 400 && status !== 404) throw error;
      }
      await createSyncedPlanFile({
        supabase: input.supabase,
        project: input.project,
        planSetId: planSet.id,
        document,
        existing,
        readDriveDocument: input.readDriveDocument,
        beforeDriveRead: input.beforeDriveRead,
      });
      syncedDocumentCount += 1;
    } catch (error) {
      if (error instanceof IntakePlanSyncStopped) throw error.cause;
      if (error instanceof DrivePlanUnreadable) {
        console.warn("Drive plan working copy skipped", { documentId: document.id, reason: error.message });
        continue;
      }
      failures.push({
        documentId: document.id,
        error,
      });
    }
  }

  const incomplete = failures.filter((failure) => failure.error instanceof IntakePlanCopyRequiresReimport)
    .map((failure) => desiredDocuments.get(failure.documentId));
  if (incomplete.length > 0) {
    throw conflict(incomplete.every((document) => document && isDrivePlanSource(document))
      ? "Une copie de plan est incomplète. Retirez le lien Google Drive du dossier puis liez de nouveau le fichier."
      : "Une copie de plan est incomplète. Supprimez sa pièce source du dossier puis importez-la à nouveau.");
  }
  const limits = failures.map(({ error }) => {
    if (!isRecord(error) || error.code !== "23514") return null;
    switch (error.message) {
      case "PLAN_SET_FILE_COUNT_BUDGET_EXCEEDED": return "nombre de plans";
      case "PLAN_SET_TOTAL_SIZE_BUDGET_EXCEEDED": return "taille totale des plans";
      case "PLAN_FILE_SIZE_BUDGET_EXCEEDED": return "taille par fichier";
      default: return null;
    }
  });
  if (limits.length > 0 && limits.every(Boolean)) {
    throw conflict(
      `Synchronisation incomplète. Limite atteinte (${[...new Set(limits)].join(", ")}). Les originaux restent dans le dossier. Vérifiez le classement des plans avant de réessayer.`,
      undefined, "INTAKE_PLAN_COPY_BUDGET"
    );
  }
  if (failures.length > 0) {
    throw new Error(
      `Intake plan sync failed for ${failures.length} document(s): ${failures
        .map((failure) => failure.documentId)
        .join(", ")}`
    );
  }

  return {
    syncedDocumentCount,
    removedDocumentCount,
  };
}
