import "server-only";
import { PLAN_SELECTION_LIMIT } from "./plan-selection-limit";

import { localInstanceHeaders } from "@/lib/supabase/local-instance";
import type { Database } from "@/types/database";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { type AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { readAllRows } from "@/lib/supabase/read-all";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { assertDraftStatus } from "@/lib/estimates/server-context";
import { mapSupabaseError } from "@/lib/http/api-response";
import {
  TakeoffError,
  TakeoffErrorCode,
  toTakeoffError,
} from "@/lib/takeoff/errors";
import {
  inspectPlanSetResourceBudget,
  PLAN_SET_MAX_FILES,
  PLAN_SET_MAX_TOTAL_SIZE_BYTES,
} from "@/lib/takeoff/plans";
import { TAKEOFF_PLAN_SET_LEVEL, type TakeoffJobRow } from "@/lib/takeoff/job-creation-input";

type CreationSupabase = Awaited<ReturnType<typeof getAuthenticatedContext>>["supabase"];
type TakeoffJobInsert = Database["public"]["Tables"]["takeoff_jobs"]["Insert"];

/** The invoker RPC admits the job and writes its creation record in the same transaction. */
export async function admitPreparedTakeoffJob(input: {
  supabase: CreationSupabase;
  row: TakeoffJobInsert;
}) {
  const command = input.supabase.rpc("admit_prepared_takeoff_job", { p_job: input.row });
  for (const [name, value] of Object.entries(localInstanceHeaders())) command.setHeader(name, value);
  const { data, error } = await command;
  return { data: data?.[0] ?? null, error };
}

/** Call only after the user's session has read and authorized this job. */
export async function assertTakeoffJobCreationRecorded(tenantId: string, job: TakeoffJobRow) {
  // Use the existing version and tenant/table/created_at indexes for legacy and RPC receipts.
  const query = createServiceRoleClient().from("audit_logs").select("id")
    .eq("tenant_id", tenantId).eq("record_id", job.id).eq("table_name", "takeoff_jobs")
    .eq("action", "takeoff.job.created");
  const { data, error } = await (job.estimate_version_id === null
    ? query.is("estimate_version_id", null)
    : query.eq("estimate_version_id", job.estimate_version_id))
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de vérifier l'audit de création du métré.");
  if (!data) throw new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT,
    message: "Le lancement de cette analyse n’a pas de confirmation enregistrée.", retryable: false, jobId: job.id });
}

export async function assertPlanSetAccessibleForCreation(input: {
  supabase: CreationSupabase;
  tenantId: string;
  projectId: string;
  planSetId: string;
}) {
  const { data, error } = await input.supabase
    .from("plan_sets" as never)
    .select("id" as never)
    .eq("id" as never, input.planSetId as never)
    .eq("project_id" as never, input.projectId as never)
    .eq("tenant_id" as never, input.tenantId as never)
    .single();

  if (error || !data) {
    throw new TakeoffError({
      status: 404,
      code: TakeoffErrorCode.NOT_FOUND,
      message: "Jeu de plans introuvable.",
      retryable: false,
    });
  }
}

export async function resolvePlanSetSourceFile(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  planSetId: string;
  jobId: string;
  maxPages: number;
  selectedFileIds?: string[];
  /** A request read plan by plan: the page limit is each plan's (each is read by its own job), not the selection's. */
  pagesPerPlan?: boolean;
}) {
  const { data, error } = await readAllRows(() => {
    let query = input.supabase
    .from("plan_files" as never)
    .select("file_path, file_name, file_type, file_size_bytes, page_count, id, metadata" as never, { count: "exact" })
    .eq("tenant_id" as never, input.tenantId as never)
    .eq("plan_set_id" as never, input.planSetId as never)
    .order("created_at" as never, { ascending: true });
    if (input.selectedFileIds) query = query.in("id" as never, input.selectedFileIds as never);
    return query;
  });

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les fichiers du jeu de plans.");
  }

  const planFiles = ((data ?? []) as Array<{
    file_path?: string | null;
    file_name?: string | null;
    file_type?: string | null;
    file_size_bytes?: number | null;
    page_count?: number | null;
    metadata?: unknown;
  }>).map((planFile) => ({
    ...planFile,
    // M1b : le libellé d'origine (M1a), pas la clé Storage nettoyée, nomme le job et ses fichiers.
    source_label:
      typeof planFile.file_name === "string" && planFile.file_name.trim().length > 0
        ? getPlanFileDisplayName({
            file_name: planFile.file_name.trim(),
            metadata:
              planFile.metadata && typeof planFile.metadata === "object" && !Array.isArray(planFile.metadata)
                ? (planFile.metadata as Record<string, unknown>)
                : null,
          })
        : null,
  }));

  if (planFiles.length === 0) {
    throw new TakeoffError({
      status: 422,
      code: TakeoffErrorCode.BAD_REQUEST,
      message: "Le jeu de plans ne contient aucun fichier.",
      retryable: false,
      jobId: input.jobId,
      level: TAKEOFF_PLAN_SET_LEVEL,
    });
  }

  const resourceBudget = inspectPlanSetResourceBudget(planFiles, {
    selection: !!input.selectedFileIds,
    maxPages: input.maxPages,
    pagesPer: input.pagesPerPlan ? "file" : "set",
  });
  if (resourceBudget.violation) {
    throw new TakeoffError({
      status: 413,
      code: TakeoffErrorCode.TAKEOFF_FILE_TOO_LARGE,
      message: "Le jeu de plans depasse les limites de traitement autorisees.",
      details: {
        violation: resourceBudget.violation,
        file_count: resourceBudget.fileCount,
        max_file_count: input.selectedFileIds ? PLAN_SELECTION_LIMIT : PLAN_SET_MAX_FILES,
        total_size_bytes: resourceBudget.totalSizeBytes,
        max_total_size_bytes: PLAN_SET_MAX_TOTAL_SIZE_BYTES,
        known_page_count: resourceBudget.knownPageCount,
        unknown_page_count: resourceBudget.unknownPageCount,
        max_pdf_pages: input.maxPages,
      },
      retryable: false,
      jobId: input.jobId,
      level: TAKEOFF_PLAN_SET_LEVEL,
    });
  }

  const firstPlanFile = planFiles[0];
  const sourceFilePath =
    typeof firstPlanFile?.file_path === "string" && firstPlanFile.file_path.trim().length > 0
      ? firstPlanFile.file_path.trim()
      : null;
  const sourceFileName = firstPlanFile?.source_label ?? `plan-set-${input.planSetId}.pdf`;
  const sourceFileType =
    typeof firstPlanFile?.file_type === "string" && firstPlanFile.file_type.trim().length > 0
      ? firstPlanFile.file_type.trim()
      : "application/pdf";
  const sourceFileSizeBytes =
    resourceBudget.totalSizeBytes;

  if (!sourceFilePath) {
    throw new TakeoffError({
      status: 422,
      code: TakeoffErrorCode.NOT_FOUND,
      message: "Le jeu de plans ne référence aucun fichier stocke.",
      retryable: false,
      jobId: input.jobId,
      level: TAKEOFF_PLAN_SET_LEVEL,
    });
  }

  return {
    sourceFileName,
    sourceFilePath,
    sourceFileType,
    sourceFileSizeBytes,
  };
}

export async function getTakeoffJobById(input: {
  supabase: Awaited<ReturnType<typeof getAuthenticatedContext>>["supabase"];
  tenantId: string;
  jobId: string;
  projectId?: string;
}) {
  const query = input.supabase
    .from("takeoff_jobs" as never)
    .select(
      "id, status, level, source_file_name, source_file_path, estimate_version_id, created_at, project_id, plan_set_id, preparation_snapshot, execution_provider, execution_host_id, created_by" as never
    )
    .eq("tenant_id" as never, input.tenantId as never)
    .eq("id" as never, input.jobId as never)
    .abortSignal(new AbortController().signal);
  if (input.projectId) query.eq("project_id" as never, input.projectId as never);
  const { data, error } = await query.maybeSingle();

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de vérifier l'idempotence du job."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
        jobId: input.jobId,
      }
    );
  }

  return (data ?? null) as TakeoffJobRow | null;
}

/** A reopened hub targets the created fork, while the first receipt used its parent. */
export async function getTakeoffPlanSetJobByPreparation(input: {
  supabase: CreationSupabase; tenantId: string; projectId: string; estimateVersionId: string;
  planSetId: string; preparationRevision: number | null; level: import("@/lib/takeoff/types").TakeoffLevel;
  provider?: "auto" | "chatgpt" | "gemini";
  executionProvider?: "gemini" | "chatgpt_local";
}) {
  if (input.preparationRevision === null) return null;
  let query = input.supabase.from("takeoff_jobs")
    .select("id,status,level,source_file_name,source_file_path,estimate_version_id,created_at,project_id,plan_set_id,preparation_snapshot,execution_provider,execution_host_id,created_by")
    .eq("tenant_id", input.tenantId).eq("project_id", input.projectId).eq("estimate_version_id", input.estimateVersionId)
    .eq("plan_set_id", input.planSetId).eq("level", input.level)
    .eq("preparation_snapshot->>preparation_revision", String(input.preparationRevision))
    // A launch request's job is never the receipt of a launch on a version, even once sent to that version.
    .is("launch_request_id", null);
  if (input.executionProvider) query = query.eq("execution_provider", input.executionProvider);
  else if (input.provider && input.provider !== "auto") query = query.eq("execution_provider", input.provider === "chatgpt" ? "chatgpt_local" : "gemini");
  const { data, error } = await query.order("created_at", { ascending: false }).limit(1).abortSignal(new AbortController().signal).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de retrouver l'analyse de cette préparation.");
  return data as TakeoffJobRow | null;
}

type TakeoffTargetVersionAccess = {
  supabase: Awaited<ReturnType<typeof getAuthenticatedContext>>["supabase"];
  estimateVersionId: string;
  tenantId: string;
  userId: string;
  tenantRole: string;
};

export async function assertEstimateVersionAccessibleAsDraft(input: TakeoffTargetVersionAccess) {
  const version = await assertEstimateVersionAccessibleForTakeoff(input);
  assertDraftStatus(version.status);
}

export async function assertEstimateVersionAccessibleForTakeoff(input: TakeoffTargetVersionAccess) {
  const { data, error } = await input.supabase
    .from("estimate_versions")
    .select("id, status, estimate_projects!inner(tenant_id, user_id)")
    .eq("id", input.estimateVersionId)
    .eq("tenant_id", input.tenantId)
    .single();

  if (error || !data) {
    throw new TakeoffError({
      status: 404,
      code: TakeoffErrorCode.NOT_FOUND,
      message: "Version de chiffrage introuvable.",
      retryable: false,
    });
  }

  const estimateProjects = data.estimate_projects as
    | { tenant_id: string; user_id: string }
    | Array<{ tenant_id: string; user_id: string }>
    | null;
  const project = Array.isArray(estimateProjects)
    ? estimateProjects[0]
    : estimateProjects;

  if (!project || project.tenant_id !== input.tenantId) {
    throw new TakeoffError({
      status: 404,
      code: TakeoffErrorCode.NOT_FOUND,
      message: "Version de chiffrage introuvable.",
      retryable: false,
    });
  }

  const canAccess =
    project.user_id === input.userId || input.tenantRole === "admin";
  if (!canAccess) {
    throw new TakeoffError({
      status: 403,
      code: TakeoffErrorCode.TAKEOFF_TENANT_UNAUTHORIZED,
      message: "Accès interdit aux ressources de ce tenant.",
      retryable: false,
    });
  }

  return data;
}
