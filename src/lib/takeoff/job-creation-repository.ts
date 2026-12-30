import "server-only";
import { PLAN_SELECTION_LIMIT } from "./plan-selection-limit";

import { type AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { readAllRows } from "@/lib/supabase/read-all";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";
import { mapSupabaseError } from "@/lib/http/api-response";
import {
  TakeoffError,
  TakeoffErrorCode,
} from "@/lib/takeoff/errors";
import {
  inspectPlanSetResourceBudget,
  PLAN_SET_MAX_FILES,
  PLAN_SET_MAX_TOTAL_SIZE_BYTES,
} from "@/lib/takeoff/plans";
import { TAKEOFF_PLAN_SET_LEVEL } from "@/lib/takeoff/job-creation-input";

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
    .from("plan_files")
    .select("file_path, file_name, file_type, file_size_bytes, page_count, id, metadata", { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .eq("plan_set_id", input.planSetId)
    .order("created_at", { ascending: true });
    if (input.selectedFileIds) query = query.in("id", input.selectedFileIds);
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
