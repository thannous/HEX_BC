import { PLAN_SELECTION_LIMIT } from "@/lib/takeoff/plan-selection-limit";
import { browserStorageUrl } from "@/lib/supabase/browser-storage-url";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { randomUUID } from "node:crypto";

import { requestCache } from "@/lib/http/route-request-scope";
import { reportError } from "@/lib/observability/error-reporter";
import { z } from "zod";

import {
  conflict,
  forbidden,
  internalError,
  mapSupabaseError,
  notFound,
  payloadTooLarge,
  unprocessableEntity,
} from "@/lib/http/api-response";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import {
  buildPlanFileStoragePath,
  sanitizePlanPdfFilename,
  withPlanFileOriginalName,
} from "@/lib/takeoff/plan-file-display-name";
import { resolveTakeoffPdfMimeType } from "@/lib/takeoff/pdf-validation";
import { DEFAULT_IMPORT_PLAN_SET_NAME, hasDefaultImportPlanSetMarker, selectProjectImportPlanSet } from "@/lib/takeoff/default-import-plan-set";
import { stableImportPlanSetId } from "@/lib/takeoff/default-import-plan-set-id";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { coerceNumericSearchParam } from "@/lib/takeoff/schemas";
import { parseWithSchema } from "@/lib/takeoff/server-helpers";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";

const PLAN_FILE_ALLOWED_MIME_TYPE = "application/pdf";
const PLAN_FILE_ALLOWED_EXTENSION = ".pdf";
export const PLAN_FILE_MAX_SIZE_BYTES = 50 * 1024 * 1024;
const PLAN_FILE_MAX_SIZE_LABEL = "50 Mo";
export const PLAN_SET_MAX_FILES = 20;
export const PLAN_SET_MAX_TOTAL_SIZE_BYTES = 100 * 1024 * 1024;
const PLAN_FILE_UPLOAD_SIGNED_URL_TTL_SECONDS = 60 * 60 * 2;
const PLAN_FILE_DOWNLOAD_SIGNED_URL_TTL_SECONDS = 60 * 10;
const DEFAULT_PLAN_SETS_LIST_LIMIT = 50;
const MAX_PLAN_SETS_LIST_LIMIT = 100;

export type PlanSetResourceBudgetFile = {
  file_size_bytes?: number | null;
  page_count?: number | null;
};

export type PlanSetResourceBudget = {
  fileCount: number;
  totalSizeBytes: number;
  knownPageCount: number;
  unknownPageCount: number;
  violation:
    | "file_count"
    | "file_size"
    | "total_size"
    | "page_count"
    | "total_pages"
    | "file_pages"
    | null;
};

/**
 * The plan budget of what one analysis reads: its files' number and sizes, and its pages within `maxPages`, together
 * (`pagesPer: "set"`, a grouped job reads them all) or each file on its own (`"file"`: a request read plan by plan, each
 * plan read by its own job).
 */
export function inspectPlanSetResourceBudget(
  files: PlanSetResourceBudgetFile[],
  input?: { maxPages?: number | null; selection?: boolean; pagesPer?: "set" | "file" }
): PlanSetResourceBudget {
  let totalSizeBytes = 0;
  let knownPageCount = 0;
  let unknownPageCount = 0;
  let violation: PlanSetResourceBudget["violation"] =
    files.length > (input?.selection ? PLAN_SELECTION_LIMIT : PLAN_SET_MAX_FILES) ? "file_count" : null;

  for (const file of files) {
    if (
      !Number.isSafeInteger(file.file_size_bytes) ||
      (file.file_size_bytes ?? 0) <= 0 ||
      (file.file_size_bytes ?? 0) > PLAN_FILE_MAX_SIZE_BYTES
    ) {
      violation ??= "file_size";
    } else {
      totalSizeBytes += file.file_size_bytes ?? 0;
      if (!Number.isSafeInteger(totalSizeBytes)) {
        violation ??= "total_size";
      }
    }

    if (file.page_count === null || file.page_count === undefined) {
      unknownPageCount += 1;
    } else if (!Number.isSafeInteger(file.page_count) || file.page_count <= 0) {
      violation ??= "page_count";
    } else {
      knownPageCount += file.page_count;
      if (!Number.isSafeInteger(knownPageCount)) {
        violation ??= "total_pages";
      }
    }
  }

  if (totalSizeBytes > PLAN_SET_MAX_TOTAL_SIZE_BYTES) {
    violation ??= "total_size";
  }

  const maxPages = input?.maxPages;
  if (typeof maxPages === "number" && Number.isSafeInteger(maxPages) && maxPages > 0) {
    if (input?.pagesPer === "file") {
      if (files.some((file) => typeof file.page_count === "number" && file.page_count > maxPages)) violation ??= "file_pages";
    } else if (knownPageCount > maxPages) {
      violation ??= "total_pages";
    }
  }

  return {
    fileCount: files.length,
    totalSizeBytes,
    knownPageCount,
    unknownPageCount,
    violation,
  };
}

const PLAN_SET_SELECT = [
  "id",
  "created_at",
  "updated_at",
  "tenant_id",
  "project_id",
  "estimate_version_id",
  "name",
  "description",
  "metadata",
  "created_by",
].join(", ");

const PLAN_FILE_SELECT = [
  "id",
  "created_at",
  "updated_at",
  "tenant_id",
  "plan_set_id",
  "file_path",
  "file_name",
  "file_type",
  "file_size_bytes",
  "page_count",
  "file_hash",
  "metadata",
  "created_by",
].join(", ");

const requiredTextSchema = z
  .string()
  .trim()
  .min(1, "Champ obligatoire.");

const optionalNullableDescriptionSchema = z.preprocess(
  (value) => {
    if (value === null || value === undefined) return null;
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  },
  z.string().max(2000, "Description trop longue.").nullable()
);

const optionalNullableHashSchema = z.preprocess(
  (value) => {
    if (value === null || value === undefined) return null;
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  },
  z.string().max(256, "file_hash trop long.").nullable()
);

const optionalUuidSearchParamSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  },
  z.string().uuid("estimate_version_id invalide.").optional()
);

const optionalProjectUuidSearchParamSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  },
  z.string().uuid("project_id invalide.").optional()
);

const optionalLimitSearchParamSchema = z.preprocess(
  coerceNumericSearchParam,
  z
    .number()
    .int("limit doit être un entier.")
    .min(1, "limit doit être >= 1.")
    .max(MAX_PLAN_SETS_LIST_LIMIT, `limit doit être <= ${MAX_PLAN_SETS_LIST_LIMIT}.`)
    .optional()
);

const optionalBooleanFlagSearchParamSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value === "boolean") return value;
    if (typeof value !== "string") return value;
    const normalized = value.trim().toLowerCase();
    if (normalized === "1" || normalized === "true") return true;
    if (normalized === "0" || normalized === "false") return false;
    return value;
  },
  z.boolean().optional()
);

const normalizedMimeTypeSchema = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    return value.trim().toLowerCase();
  },
  z.string()
);

const metadataSchema = z.record(z.string(), z.unknown());

export const planSetIdSchema = z.string().uuid("setId invalide.");
export const planFileIdSchema = z.string().uuid("fileId invalide.");

export const listPlanSetsQuerySchema = z
  .object({
    project_id: optionalProjectUuidSearchParamSchema,
    estimate_version_id: optionalUuidSearchParamSchema,
    limit: optionalLimitSearchParamSchema,
    import_default_only: optionalBooleanFlagSearchParamSchema,
  })
  .strict();

export const listPlanFilesQuerySchema = z
  .object({
    include_download_url: optionalBooleanFlagSearchParamSchema,
  })
  .strict();

export const getPlanFileDetailQuerySchema = z
  .object({
    include_download_url: optionalBooleanFlagSearchParamSchema,
  })
  .strict();

export const createPlanSetSchema = z
  .object({
    project_id: z.string().uuid("project_id invalide.").optional(),
    estimate_version_id: z.string().uuid("estimate_version_id invalide.").optional(),
    name: requiredTextSchema.max(255, "Nom trop long."),
    description: optionalNullableDescriptionSchema,
    metadata: metadataSchema.optional().default({}),
  })
  .superRefine((input, ctx) => {
    if (!input.project_id && !input.estimate_version_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["project_id"],
        message: "project_id ou estimate_version_id est requis.",
      });
    }
  })
  .strict();

export const createPlanFileSchema = z
  .object({
    file_name: requiredTextSchema.max(255, "Nom de fichier trop long."),
    file_type: normalizedMimeTypeSchema,
    file_size_bytes: z.number().int("Entier attendu.").positive("Doit être > 0."),
    page_count: z
      .number()
      .int("Entier attendu.")
      .min(1, "Doit être >= 1.")
      .nullable()
      .optional(),
    file_hash: optionalNullableHashSchema,
    metadata: metadataSchema.optional().default({}),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (!input.file_name.toLowerCase().endsWith(PLAN_FILE_ALLOWED_EXTENSION)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["file_name"],
        message: "Le fichier doit avoir l'extension .pdf.",
      });
    }

    if (
      !resolveTakeoffPdfMimeType({
        fileName: input.file_name,
        mimeType: input.file_type,
      })
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["file_type"],
        message:
          "Le type MIME du fichier n'est pas compatible avec un PDF. Vérifiez l'export ou l'extension .pdf.",
      });
    }
  });

type AuthenticatedContext = Awaited<ReturnType<typeof getAuthenticatedContext>>;
type Supabase = AuthenticatedContext["supabase"];

const planSetRowSchema = z
  .object({
    id: z.string().uuid(),
    created_at: z.string(),
    updated_at: z.string(),
    tenant_id: z.string().uuid(),
    project_id: z.string().uuid(),
    estimate_version_id: z.string().uuid().nullable(),
    name: z.string(),
    description: z.string().nullable(),
    metadata: metadataSchema,
    created_by: z.string().uuid().nullable(),
  })
  .strict();

const planFileRowSchema = z
  .object({
    id: z.string().uuid(),
    created_at: z.string(),
    updated_at: z.string(),
    tenant_id: z.string().uuid(),
    plan_set_id: z.string().uuid(),
    file_path: z.string(),
    file_name: z.string(),
    file_type: z.string(),
    file_size_bytes: z.number().int().nonnegative(),
    page_count: z.number().int().nullable(),
    file_hash: z.string().nullable(),
    metadata: metadataSchema,
    created_by: z.string().uuid().nullable(),
  })
  .strict();

export type ListPlanSetsQuery = z.infer<typeof listPlanSetsQuerySchema>;
export type ListPlanFilesQuery = z.infer<typeof listPlanFilesQuerySchema>;
export type GetPlanFileDetailQuery = z.infer<typeof getPlanFileDetailQuerySchema>;
export type CreatePlanSetInput = z.infer<typeof createPlanSetSchema>;
export type CreatePlanFileInput = z.infer<typeof createPlanFileSchema>;
export type PlanSet = z.infer<typeof planSetRowSchema>;
export type PlanFile = z.infer<typeof planFileRowSchema>;

type PlanCleanupIssue = {
  resource: "metadata" | "storage";
  file_id?: string;
  path?: string | null;
  message: string;
};

type PlanCleanupStatus = {
  metadata_deleted: boolean;
  storage_cleanup_attempted: boolean;
  storage_deleted_count: number;
  storage_failed_count: number;
  errors: PlanCleanupIssue[];
};

type CompensationFailure = {
  ok: false;
  stage: string;
  error: unknown;
};

type CompensationSuccess = {
  ok: true;
};

function assertCanonicalPlanFileStoragePath(planFile: PlanFile) {
  const canonicalFileName = sanitizePlanPdfFilename(planFile.file_name);
  const canonicalPath = buildPlanFileStoragePath({
    tenantId: planFile.tenant_id,
    setId: planFile.plan_set_id,
    fileId: planFile.id,
    fileName: canonicalFileName,
  });

  if (
    planFile.file_name !== canonicalFileName ||
    planFile.file_path !== canonicalPath
  ) {
    throw conflict(
      `Le fichier « ${planFile.file_name} » ne peut pas être supprimé. Contactez votre administrateur.`,
      {
        file_id: planFile.id,
        plan_set_id: planFile.plan_set_id,
      },
      "PLAN_FILE_STORAGE_PATH_MISMATCH"
    );
  }

  return canonicalPath;
}

export function getStorageErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") {
    return null;
  }

  const status = (error as { status?: unknown }).status;
  if (typeof status === "number" && Number.isFinite(status)) {
    return status;
  }

  const statusCode = (error as { statusCode?: unknown }).statusCode;
  if (typeof statusCode === "string") {
    const parsed = Number.parseInt(statusCode, 10);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return null;
}

export function isMissingStorageObjectError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  const status = getStorageErrorStatus(error);
  if (status !== 400 && status !== 404) {
    return false;
  }

  const code = (error as { code?: unknown }).code;
  if (typeof code === "string") {
    const normalizedCode = code.toLowerCase();
    if (normalizedCode.includes("not_found") || normalizedCode.includes("nosuchkey")) {
      return true;
    }
  }

  const message = (error as { message?: unknown }).message;
  if (typeof message !== "string") {
    return false;
  }

  const normalizedMessage = message.toLowerCase();
  return (
    normalizedMessage.includes("not found") ||
    normalizedMessage.includes("does not exist") ||
    normalizedMessage.includes("no such")
  );
}

function normalizePlanSetRow(row: unknown): PlanSet {
  return parseWithSchema(
    planSetRowSchema,
    row,
    "Ce jeu de plans ne peut pas être relu. Rechargez la page."
  );
}

function normalizePlanSetRows(rows: unknown[]): PlanSet[] {
  return rows.map((row) => normalizePlanSetRow(row));
}

function normalizePlanFileRow(row: unknown): PlanFile {
  return parseWithSchema(
    planFileRowSchema,
    row,
    "Données plan_file invalides en base."
  );
}

function normalizePlanFileRows(rows: unknown[]): PlanFile[] {
  return rows.map((row) => normalizePlanFileRow(row));
}

function assertPlanSetMutationRole(role: string | null | undefined) {
  if (role === "admin" || role === "engineer") return;
  throw forbidden("Action réservée aux administrateurs et ingénieurs.");
}

async function resolveProjectIdForEstimateVersion(input: {
  supabase: Supabase;
  tenantId: string;
  estimateVersionId: string;
}): Promise<string | null> {
  const { data, error } = await input.supabase
    .from("estimate_versions" as never)
    .select("id, project_id" as never)
    .eq("tenant_id" as never, input.tenantId as never)
    .eq("id" as never, input.estimateVersionId as never)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, "Impossible de résoudre la version de devis.");
  }

  if (!data || typeof (data as { project_id?: unknown }).project_id !== "string") {
    return null;
  }

  return (data as { project_id: string }).project_id;
}

async function getPlanSetByIdOrThrow(input: {
  supabase: Supabase;
  setId: string;
}): Promise<PlanSet> {
  const { data, error } = await input.supabase
    .from("plan_sets" as never)
    .select(PLAN_SET_SELECT as never)
    .eq("id" as never, input.setId as never)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger le jeu de plans.");
  }

  if (!data) {
    throw notFound(
      "Jeu de plans introuvable.",
      {
        set_id: input.setId,
      }
    );
  }

  return normalizePlanSetRow(data);
}

async function getPlanFileByIdOrThrow(input: {
  supabase: Supabase;
  setId: string;
  fileId: string;
}): Promise<PlanFile> {
  const { data, error } = await input.supabase
    .from("plan_files" as never)
    .select(PLAN_FILE_SELECT as never)
    .eq("plan_set_id" as never, input.setId as never)
    .eq("id" as never, input.fileId as never)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger le fichier de plan.");
  }

  if (!data) {
    throw notFound(
      "Fichier de plan introuvable.",
      {
        set_id: input.setId,
        file_id: input.fileId,
      }
    );
  }

  return normalizePlanFileRow(data);
}

async function listPlanFilesBySetId(input: {
  supabase: Supabase;
  setId: string;
}): Promise<PlanFile[]> {
  const { data, error } = await readAllRows(() => input.supabase
    .from("plan_files" as never)
    .select(PLAN_FILE_SELECT as never, { count: "exact" })
    .eq("plan_set_id" as never, input.setId as never)
    .order("created_at" as never, { ascending: false }));

  if (error) {
    throw mapSupabaseError(error, "Impossible de lister les fichiers de plan.");
  }

  return normalizePlanFileRows((data ?? []) as unknown[]);
}

async function getPlanFileStatsBySetIds(input: {
  supabase: Supabase;
  setIds: string[];
}) {
  if (input.setIds.length === 0) {
    return new Map<string, { fileCount: number; totalSizeBytes: number }>();
  }

  const { data, error } = await readAllRowsInChunks(input.setIds, (ids) => input.supabase
    .from("plan_files" as never)
    .select("id, plan_set_id, file_size_bytes" as never, { count: "exact" })
    .in("plan_set_id" as never, ids as never));

  if (error) {
    throw mapSupabaseError(error, "Impossible de compter les fichiers de plan.");
  }

  const stats = new Map<string, { fileCount: number; totalSizeBytes: number }>();
  for (const row of (data ?? []) as Array<{ id?: string; plan_set_id?: string; file_size_bytes?: number }>) {
    if (typeof row.plan_set_id !== "string") continue;
    const existing = stats.get(row.plan_set_id) ?? { fileCount: 0, totalSizeBytes: 0 };
    existing.fileCount += 1;
    existing.totalSizeBytes += (typeof row.file_size_bytes === "number" ? row.file_size_bytes : 0);
    stats.set(row.plan_set_id, existing);
  }

  return stats;
}

async function deletePlanFileMetadataById(input: {
  supabase: Supabase;
  setId: string;
  fileId: string;
}) {
  const { error } = await input.supabase
    .from("plan_files" as never)
    .delete()
    .eq("plan_set_id" as never, input.setId as never)
    .eq("id" as never, input.fileId as never);

  if (error) {
    return {
      ok: false as const,
      error,
    };
  }

  return {
    ok: true as const,
  };
}

async function restoreDeletedPlanFile(input: {
  supabase: Supabase;
  planFile: PlanFile;
}): Promise<CompensationSuccess | CompensationFailure> {
  const { error } = await input.supabase
    .from("plan_files" as never)
    .insert(
      {
        id: input.planFile.id,
        created_at: input.planFile.created_at,
        updated_at: input.planFile.updated_at,
        tenant_id: input.planFile.tenant_id,
        plan_set_id: input.planFile.plan_set_id,
        file_path: input.planFile.file_path,
        file_name: input.planFile.file_name,
        file_type: input.planFile.file_type,
        file_size_bytes: input.planFile.file_size_bytes,
        page_count: input.planFile.page_count,
        file_hash: input.planFile.file_hash,
        metadata: input.planFile.metadata,
        created_by: input.planFile.created_by,
      } as never
    );

  if (error) {
    return {
      ok: false,
      stage: "restore_plan_file",
      error,
    };
  }

  return {
    ok: true,
  };
}

async function restoreDeletedPlanSet(input: {
  supabase: Supabase;
  planSet: PlanSet;
  planFiles: PlanFile[];
}): Promise<CompensationSuccess | CompensationFailure> {
  const { error: restoreSetError } = await input.supabase
    .from("plan_sets" as never)
    .insert(
      {
        id: input.planSet.id,
        created_at: input.planSet.created_at,
        updated_at: input.planSet.updated_at,
        tenant_id: input.planSet.tenant_id,
        project_id: input.planSet.project_id,
        estimate_version_id: input.planSet.estimate_version_id,
        name: input.planSet.name,
        description: input.planSet.description,
        metadata: input.planSet.metadata,
        created_by: input.planSet.created_by,
      } as never
    );

  if (restoreSetError) {
    return {
      ok: false,
      stage: "restore_plan_set",
      error: restoreSetError,
    };
  }

  if (input.planFiles.length === 0) {
    return {
      ok: true,
    };
  }

  const { error: restoreFilesError } = await input.supabase
    .from("plan_files" as never)
    .insert(
      input.planFiles.map((file) => ({
        id: file.id,
        created_at: file.created_at,
        updated_at: file.updated_at,
        tenant_id: file.tenant_id,
        plan_set_id: file.plan_set_id,
        file_path: file.file_path,
        file_name: file.file_name,
        file_type: file.file_type,
        file_size_bytes: file.file_size_bytes,
        page_count: file.page_count,
        file_hash: file.file_hash,
        metadata: file.metadata,
        created_by: file.created_by,
      })) as never
    );

  if (restoreFilesError) {
    return {
      ok: false,
      stage: "restore_plan_files",
      error: restoreFilesError,
    };
  }

  return {
    ok: true,
  };
}

export function parseListPlanSetsQuery(payload: unknown): ListPlanSetsQuery {
  return parseWithSchema(
    listPlanSetsQuerySchema,
    payload,
    "Paramètres de requête invalides."
  );
}

export function parseListPlanFilesQuery(payload: unknown): ListPlanFilesQuery {
  return parseWithSchema(
    listPlanFilesQuerySchema,
    payload,
    "Paramètres de requête invalides."
  );
}

export function parseGetPlanFileDetailQuery(
  payload: unknown
): GetPlanFileDetailQuery {
  return parseWithSchema(
    getPlanFileDetailQuerySchema,
    payload,
    "Paramètres de requête invalides."
  );
}

export function parseCreatePlanSetInput(payload: unknown): CreatePlanSetInput {
  return parseWithSchema(createPlanSetSchema, payload, "Payload invalide.");
}

export function parseCreatePlanFileInput(payload: unknown): CreatePlanFileInput {
  return parseWithSchema(createPlanFileSchema, payload, "Payload invalide.");
}

export async function listPlanSets(input: ListPlanSetsQuery) {
  const { supabase, tenantId } = await getAuthenticatedTakeoffContext();
  let targetProjectId = input.project_id ?? null;

  if (input.estimate_version_id) {
    const resolvedProjectId = await resolveProjectIdForEstimateVersion({
      supabase,
      tenantId,
      estimateVersionId: input.estimate_version_id,
    });

    if (!resolvedProjectId) {
      return {
        plan_sets: [],
      };
    }

    if (targetProjectId && targetProjectId !== resolvedProjectId) {
      throw unprocessableEntity(
        "project_id et estimate_version_id ne pointent pas vers la même affaire.",
        {
          project_id: targetProjectId,
          estimate_version_id: input.estimate_version_id,
          resolved_project_id: resolvedProjectId,
        },
        "PLAN_SETS_SCOPE_MISMATCH"
      );
    }

    targetProjectId = resolvedProjectId;
  }

  let query = supabase
    .from("plan_sets" as never)
    .select(PLAN_SET_SELECT as never, { count: "exact" })
    .eq("tenant_id" as never, tenantId as never)
    .order("created_at" as never, { ascending: false });

  if (targetProjectId) {
    query = query.eq(
      "project_id" as never,
      targetProjectId as never
    );
  }

  if (input.import_default_only && (!targetProjectId || input.estimate_version_id || input.limit)) {
    throw unprocessableEntity("La recherche du jeu d'import nécessite une affaire, sans limite ni version.");
  }
  const { data, error } = input.import_default_only
    ? await readAllRows(() => query.is("estimate_version_id" as never, null))
    : await query.limit(input.limit ?? DEFAULT_PLAN_SETS_LIST_LIMIT);

  if (error) {
    throw mapSupabaseError(error, "Impossible de lister les jeux de plans.");
  }

  const planSets = normalizePlanSetRows((data ?? []) as unknown[]);
  const fileStats = await getPlanFileStatsBySetIds({
    supabase,
    setIds: planSets.map((item) => item.id),
  });

  const withStats = planSets.map((item) => {
    const stats = fileStats.get(item.id);
    return {
      ...item,
      file_count: stats?.fileCount ?? 0,
      total_size_bytes: stats?.totalSizeBytes ?? 0,
    };
  });
  if (input.import_default_only) {
    const selected = selectProjectImportPlanSet(withStats);
    return { plan_sets: selected ? [selected] : [] };
  }
  return { plan_sets: withStats };
}

const projectIdParamSchema = z.string().uuid("project_id invalide.");

export const fetchPlanSetsForProject = requestCache(async (projectId: string) => {
  const parsedProjectId = parseWithSchema(
    projectIdParamSchema,
    projectId,
    "project_id invalide."
  );

  const response = await listPlanSets({
    project_id: parsedProjectId,
  });

  return response.plan_sets;
});

/** Whether the affaire already has a métré analysis, as the hub's latest-job query sees it. */
export const hasTakeoffAnalysisForProject = requestCache(async (projectId: string) => {
  const parsedProjectId = parseWithSchema(
    projectIdParamSchema,
    projectId,
    "project_id invalide."
  );
  const { supabase, tenantId } = await getAuthenticatedTakeoffContext();
  const { data, error } = await supabase
    .from("takeoff_jobs")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("project_id", parsedProjectId)
    .limit(1)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, "Impossible de vérifier les analyses de l'affaire.");
  }

  return data !== null;
});

export async function getPlanSet(setId: string) {
  const { supabase } = await getAuthenticatedTakeoffContext();

  const planSet = await getPlanSetByIdOrThrow({
    supabase,
    setId,
  });

  const planFiles = await listPlanFilesBySetId({
    supabase,
    setId,
  });

  const totalSizeBytes = planFiles.reduce(
    (acc, f) => acc + (typeof f.file_size_bytes === "number" ? f.file_size_bytes : 0),
    0
  );

  return {
    plan_set: {
      ...planSet,
      file_count: planFiles.length,
      total_size_bytes: totalSizeBytes,
    },
  };
}

export async function createPlanSet(input: CreatePlanSetInput) {
  const { supabase, tenantId, userId, tenantRole } =
    await getAuthenticatedTakeoffContext();
  assertPlanSetMutationRole(tenantRole);
  let targetProjectId = input.project_id ?? null;
  const estimateVersionId = input.estimate_version_id ?? null;

  if (estimateVersionId) {
    const resolvedProjectId = await resolveProjectIdForEstimateVersion({
      supabase,
      tenantId,
      estimateVersionId,
    });

    if (!resolvedProjectId) {
      throw notFound(
        "Version de devis introuvable.",
        {
          estimate_version_id: estimateVersionId,
        }
      );
    }

    if (targetProjectId && targetProjectId !== resolvedProjectId) {
      throw unprocessableEntity(
        "project_id et estimate_version_id ne pointent pas vers la même affaire.",
        {
          project_id: targetProjectId,
          estimate_version_id: estimateVersionId,
          resolved_project_id: resolvedProjectId,
        },
        "PLAN_SETS_SCOPE_MISMATCH"
      );
    }

    targetProjectId = resolvedProjectId;
  }

  if (!targetProjectId) {
    throw unprocessableEntity(
      "project_id ou estimate_version_id est requis.",
      {
        project_id: input.project_id ?? null,
        estimate_version_id: estimateVersionId,
      },
      "VALIDATION_ERROR"
    );
  }

  // A stable ID makes simultaneous preparations from separate tabs idempotent
  // without imposing a new constraint on existing, user-created plan sets.
  const canonicalImportId = input.name === DEFAULT_IMPORT_PLAN_SET_NAME &&
    input.metadata.source === "import-flow" && input.metadata.default_import_plan_set === true
    ? stableImportPlanSetId(tenantId, targetProjectId, estimateVersionId)
    : null;

  const { data, error } = await supabase
    .from("plan_sets" as never)
    .insert(
      {
        ...(canonicalImportId ? { id: canonicalImportId } : {}),
        tenant_id: tenantId,
        project_id: targetProjectId,
        estimate_version_id: estimateVersionId,
        name: input.name,
        description: input.description,
        metadata: input.metadata,
        created_by: userId,
      } as never
    )
    .select(PLAN_SET_SELECT as never)
    .single();

  if (error) {
    if (canonicalImportId && error.code === "23505") {
      const existing = await getPlanSetByIdOrThrow({ supabase, setId: canonicalImportId });
      if (existing.tenant_id === tenantId && existing.project_id === targetProjectId &&
          existing.estimate_version_id === estimateVersionId &&
          existing.name === DEFAULT_IMPORT_PLAN_SET_NAME && hasDefaultImportPlanSetMarker(existing.metadata)) {
        return { plan_set: existing };
      }
    }
    throw mapSupabaseError(error, "Impossible de créer le jeu de plans.");
  }

  if (!data) {
    throw internalError("Impossible de créer le jeu de plans.");
  }

  return {
    plan_set: normalizePlanSetRow(data),
  };
}

export async function reconcilePlanSetDossier(setId: string) {
  const { supabase, tenantRole } = await getAuthenticatedTakeoffContext();
  assertPlanSetMutationRole(tenantRole);
  const planSet = await getPlanSetByIdOrThrow({ supabase, setId });
  let changed = false;
  if (planSet.project_id) {
    const { reconcileAffairePlanPresence } = await import("@/lib/affaires/intake-derived-state-server");
    ({ changed } = await reconcileAffairePlanPresence(planSet.project_id));
  }
  return { synchronized: true as const, changed };
}

async function reconcilePlanDossierAfterDeletion(projectId: string | null) {
  if (!projectId) return true;
  try {
    const { reconcileAffairePlanPresence } = await import("@/lib/affaires/intake-derived-state-server");
    await reconcileAffairePlanPresence(projectId);
    return true;
  } catch (error) {
    console.error("Plan dossier reconciliation failed after deletion", { projectId, error });
    return false;
  }
}

export async function deletePlanSet(setId: string) {
  const { supabase, tenantRole } = await getAuthenticatedTakeoffContext();
  assertPlanSetMutationRole(tenantRole);

  const planSet = await getPlanSetByIdOrThrow({
    supabase,
    setId,
  });

  const planFiles = await listPlanFilesBySetId({
    supabase,
    setId,
  });
  if (planFiles.some((file) => file.metadata.source === "affaire-intake")) {
    throw conflict("Ce jeu contient des plans issus du dossier. Supprimez leurs pièces sources dans le dossier de l'affaire.");
  }
  const storagePaths = planFiles.map(assertCanonicalPlanFileStoragePath);

  const { error: deleteError } = await supabase
    .from("plan_sets" as never)
    .delete()
    .eq("id" as never, setId as never);

  if (deleteError) {
    throw mapSupabaseError(deleteError, "Impossible de supprimer le jeu de plans.");
  }

  if (storagePaths.length > 0) {
    // Metadata authorization is evaluated with the caller before deletion.
    // Cleanup then uses the server-only client because plan_files were removed
    // by the plan_set cascade and can no longer satisfy the Storage DELETE RLS.
    const storageAdmin = createServiceRoleClient();
    const { error: cleanupError } = await storageAdmin.storage
      .from(PLAN_FILES_BUCKET)
      .remove(storagePaths);

    if (cleanupError) {
      const compensation = await restoreDeletedPlanSet({
        supabase,
        planSet,
        planFiles,
      });

      const dossierSynchronized = await reconcilePlanDossierAfterDeletion(planSet.project_id);
      if (!compensation.ok) {
        throw internalError(
          `Suppression du jeu de plans incomplete: échec cleanup storage et échec compensation.${dossierSynchronized ? "" : " Le dossier n'a pas pu être actualisé."}`,
          {
            set_id: setId,
            storage_error: cleanupError,
            dossier_synchronized: dossierSynchronized,
            compensation: {
              restored: false,
              stage: compensation.stage,
              error: compensation.error,
            },
          }
        );
      }

      // The person reads a refusal: without this, nobody learns that the storage failed.
      reportError({ error: cleanupError, source: "takeoff.plan-set-deletion", context: { set_id: setId } });
      throw conflict(
        `Suppression du jeu de plans annulée car le nettoyage du stockage a échoué.${dossierSynchronized ? "" : " Le dossier n'a pas pu être actualisé."}`,
        {
          set_id: setId,
          storage_error: cleanupError,
          dossier_synchronized: dossierSynchronized,
          compensation: {
            restored: true,
          },
        }
      );
    }
  }

  return {
    deleted: true as const,
    plan_set_id: setId,
    dossier_synchronized: await reconcilePlanDossierAfterDeletion(planSet.project_id),
    cleanup: {
      metadata_deleted: true,
      storage_cleanup_attempted: storagePaths.length > 0,
      storage_deleted_count: storagePaths.length,
      storage_failed_count: 0,
      errors: [],
    } satisfies PlanCleanupStatus,
  };
}

export async function listPlanFiles(input: {
  setId: string;
  includeDownloadUrl?: boolean;
}) {
  const { supabase } = await getAuthenticatedTakeoffContext();

  await getPlanSetByIdOrThrow({
    supabase,
    setId: input.setId,
  });

  const planFiles = await listPlanFilesBySetId({
    supabase,
    setId: input.setId,
  });

  if (!input.includeDownloadUrl) {
    return {
      plan_files: planFiles,
    };
  }

  const signedResults = await Promise.all(
    planFiles.map((planFile) =>
      supabase.storage
        .from(PLAN_FILES_BUCKET)
        .createSignedUrl(planFile.file_path, PLAN_FILE_DOWNLOAD_SIGNED_URL_TTL_SECONDS, {
          download: planFile.file_name,
        })
    )
  );

  return {
    plan_files: await Promise.all(planFiles.map(async (planFile, index) => ({
      ...planFile,
      download_url: await browserStorageUrl(signedResults[index]?.data?.signedUrl ?? null),
    }))),
  };
}

export async function createPlanFile(setId: string, input: CreatePlanFileInput) {
  const { supabase, tenantId, userId } = await getAuthenticatedTakeoffContext();

  await getPlanSetByIdOrThrow({
    supabase,
    setId,
  });

  if (input.file_size_bytes > PLAN_FILE_MAX_SIZE_BYTES) {
    throw payloadTooLarge(
      `Le fichier depasse ${PLAN_FILE_MAX_SIZE_LABEL}.`,
      {
        max_file_size_bytes: PLAN_FILE_MAX_SIZE_BYTES,
      },
      "TAKEOFF_FILE_TOO_LARGE"
    );
  }

  const existingPlanFiles = await listPlanFilesBySetId({
    supabase,
    setId,
  });
  const prospectiveBudget = inspectPlanSetResourceBudget([
    ...existingPlanFiles,
    input,
  ]);
  if (prospectiveBudget.violation) {
    throw payloadTooLarge(
      "Le jeu de plans depasse les limites de fichiers ou de taille cumulee.",
      {
        violation: prospectiveBudget.violation,
        file_count: prospectiveBudget.fileCount,
        max_file_count: PLAN_SET_MAX_FILES,
        total_size_bytes: prospectiveBudget.totalSizeBytes,
        max_total_size_bytes: PLAN_SET_MAX_TOTAL_SIZE_BYTES,
      },
      "TAKEOFF_PLAN_SET_BUDGET_EXCEEDED"
    );
  }

  const fileId = randomUUID();
  const normalizedFileName = sanitizePlanPdfFilename(input.file_name);
  const storagePath = buildPlanFileStoragePath({
    tenantId,
    setId,
    fileId,
    fileName: normalizedFileName,
  });

  const { data, error } = await supabase
    .from("plan_files" as never)
    .insert(
      {
        id: fileId,
        tenant_id: tenantId,
        plan_set_id: setId,
        file_path: storagePath,
        file_name: normalizedFileName,
        file_type: PLAN_FILE_ALLOWED_MIME_TYPE,
        file_size_bytes: input.file_size_bytes,
        page_count: input.page_count ?? null,
        file_hash: input.file_hash,
        metadata: withPlanFileOriginalName(input.metadata, input.file_name),
        created_by: userId,
      } as never
    )
    .select(PLAN_FILE_SELECT as never)
    .single();

  if (error) {
    const databaseBudgetViolation = [
      "PLAN_FILE_SIZE_BUDGET_EXCEEDED",
      "PLAN_SET_FILE_COUNT_BUDGET_EXCEEDED",
      "PLAN_SET_TOTAL_SIZE_BUDGET_EXCEEDED",
    ].find((code) => error.message.includes(code));
    if (databaseBudgetViolation) {
      throw payloadTooLarge(
        "Le jeu de plans depasse les limites de fichiers ou de taille cumulee.",
        {
          database_violation: databaseBudgetViolation,
          max_file_count: PLAN_SET_MAX_FILES,
          max_total_size_bytes: PLAN_SET_MAX_TOTAL_SIZE_BYTES,
        },
        "TAKEOFF_PLAN_SET_BUDGET_EXCEEDED"
      );
    }
    throw mapSupabaseError(error, "Impossible d'enregistrer le fichier de plan.");
  }

  if (!data) {
    throw internalError(
      "Impossible d'enregistrer le fichier de plan.",
      {
        set_id: setId,
      }
    );
  }

  const planFile = normalizePlanFileRow(data);

  const { data: signedData, error: signedError } = await supabase.storage
    .from(PLAN_FILES_BUCKET)
    .createSignedUploadUrl(storagePath, {
      upsert: false,
    });

  if (signedError || !signedData?.signedUrl || !signedData.token) {
    const rollbackResult = await deletePlanFileMetadataById({
      supabase,
      setId,
      fileId,
    });

    if (!rollbackResult.ok) {
      throw internalError(
        "Impossible de générer l'URL d'upload signee et échec du rollback metadata.",
        {
          set_id: setId,
          file_id: fileId,
          storage_error: signedError,
          rollback_error: rollbackResult.error,
        }
      );
    }

    throw internalError(
      "Impossible de générer l'URL d'upload signee.",
      {
        set_id: setId,
        file_id: fileId,
        storage_error: signedError,
        compensation: {
          metadata_deleted: true,
        },
      }
    );
  }

  return {
    plan_file: planFile,
    signed_upload: {
      url: await browserStorageUrl(signedData.signedUrl),
      method: "PUT" as const,
      path: signedData.path,
      token: signedData.token,
      expires_in_seconds: PLAN_FILE_UPLOAD_SIGNED_URL_TTL_SECONDS,
    },
  };
}

/** The plan centre's short signed address of a plan file, made with the caller's session (the bucket's rules apply). */
export function createPlanFileDownloadUrl(supabase: Supabase, planFile: { file_path: string; file_name: string }) {
  return supabase.storage
    .from(PLAN_FILES_BUCKET)
    .createSignedUrl(planFile.file_path, PLAN_FILE_DOWNLOAD_SIGNED_URL_TTL_SECONDS, {
      download: planFile.file_name,
    });
}

export async function getPlanFileDetail(input: {
  setId: string;
  fileId: string;
  includeDownloadUrl?: boolean;
}) {
  const { supabase } = await getAuthenticatedTakeoffContext();

  await getPlanSetByIdOrThrow({
    supabase,
    setId: input.setId,
  });

  const planFile = await getPlanFileByIdOrThrow({
    supabase,
    setId: input.setId,
    fileId: input.fileId,
  });

  if (!input.includeDownloadUrl) {
    return {
      plan_file: planFile,
    };
  }

  const { data: signedData, error: signedError } = await createPlanFileDownloadUrl(supabase, planFile);

  if (signedError && isMissingStorageObjectError(signedError)) {
    return {
      plan_file: {
        ...planFile,
        download_url: null,
      },
    };
  }

  if (signedError || !signedData?.signedUrl) {
    throw internalError(
      "Impossible de générer l'URL de téléchargement signee.",
      {
        set_id: input.setId,
        file_id: input.fileId,
        storage_error: signedError,
      }
    );
  }

  return {
    plan_file: {
      ...planFile,
      download_url: await browserStorageUrl(signedData.signedUrl),
    },
  };
}

export async function deletePlanFile(setId: string, fileId: string) {
  const { supabase, tenantRole } = await getAuthenticatedTakeoffContext();
  assertPlanSetMutationRole(tenantRole);

  const planSet = await getPlanSetByIdOrThrow({
    supabase,
    setId,
  });

  const planFile = await getPlanFileByIdOrThrow({
    supabase,
    setId,
    fileId,
  });
  if (planFile.metadata.source === "affaire-intake") {
    throw conflict("Ce plan provient du dossier. Supprimez sa pièce source dans le dossier de l'affaire.");
  }
  const storagePath = assertCanonicalPlanFileStoragePath(planFile);

  const { error: deleteError } = await supabase
    .from("plan_files" as never)
    .delete()
    .eq("plan_set_id" as never, setId as never)
    .eq("id" as never, fileId as never);

  if (deleteError) {
    throw mapSupabaseError(deleteError, "Impossible de supprimer le fichier de plan.");
  }

  // The authenticated metadata delete removes the row required by the
  // restrictive Storage policy. Use the server-only client only for the exact
  // path captured from the authorized row above.
  const storageAdmin = createServiceRoleClient();
  const { error: cleanupError } = await storageAdmin.storage
    .from(PLAN_FILES_BUCKET)
    .remove([storagePath]);

  if (cleanupError) {
    const compensation = await restoreDeletedPlanFile({
      supabase,
      planFile,
    });

    const dossierSynchronized = await reconcilePlanDossierAfterDeletion(planSet.project_id);
    if (!compensation.ok) {
      throw internalError(
        `Suppression du fichier incomplete: échec cleanup storage et échec compensation.${dossierSynchronized ? "" : " Le dossier n'a pas pu être actualisé."}`,
        {
          set_id: setId,
          file_id: fileId,
          storage_error: cleanupError,
          dossier_synchronized: dossierSynchronized,
          compensation: {
            restored: false,
            stage: compensation.stage,
            error: compensation.error,
          },
        }
      );
    }

    throw conflict(
      `Suppression du fichier annulée car le nettoyage du stockage a échoué.${dossierSynchronized ? "" : " Le dossier n'a pas pu être actualisé."}`,
      {
        set_id: setId,
        file_id: fileId,
        storage_error: cleanupError,
        dossier_synchronized: dossierSynchronized,
        compensation: {
          restored: true,
        },
      }
    );
  }

  return {
    deleted: true as const,
    plan_set_id: setId,
    file_id: fileId,
    dossier_synchronized: await reconcilePlanDossierAfterDeletion(planSet.project_id),
    cleanup: {
      metadata_deleted: true,
      storage_cleanup_attempted: true,
      storage_deleted_count: 1,
      storage_failed_count: 0,
      errors: [],
    } satisfies PlanCleanupStatus,
  };
}
