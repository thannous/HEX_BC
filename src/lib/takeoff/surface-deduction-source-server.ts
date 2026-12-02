import "server-only";

import { mapSupabaseError } from "@/lib/http/api-response";
import type { AuthenticatedTakeoffContext, TakeoffJobDetailRow } from "@/lib/takeoff/job-read-server";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { parsePreparationSnapshot } from "@/lib/takeoff/preparation-source-loader";

/** A linked estimate extends surface editing. Saving a pipe route still requires ownership or an administrator. */
export async function getVectorReviewPermissions(context: AuthenticatedTakeoffContext, job: TakeoffJobDetailRow) {
  const denied = { canEditSurface: false, canValidatePipeTrace: false };
  if (job.status !== "completed" || job.level !== "C" || !job.plan_set_id) return denied;
  if (context.tenantRole !== "admin" && context.tenantRole !== "engineer") return denied;
  const { data: project, error } = await context.supabase.from("estimate_projects").select("user_id")
    .eq("tenant_id", context.tenantId).eq("id", job.project_id).eq("is_archived", false).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de vérifier les droits sur cette feuille.");
  if (!project) return denied;
  const canValidatePipeTrace = context.tenantRole === "admin" || project.user_id === context.userId;
  return { canEditSurface: canValidatePipeTrace || Boolean(job.estimate_version_id), canValidatePipeTrace };
}

export async function readSurfaceDeductionSources(context: AuthenticatedTakeoffContext, job: TakeoffJobDetailRow) {
  const sources = new Map<string, TakeoffPreparationSource>();
  if (!job.plan_set_id) return sources;
  const { data, error } = await context.supabase.from("takeoff_jobs").select("preparation_snapshot")
    .eq("tenant_id", context.tenantId).eq("id", job.id).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de relire la préparation du plan.");
  const snapshot = parsePreparationSnapshot(data?.preparation_snapshot);
  for (const source of snapshot?.preparation.sources ?? []) {
    if (source.kind === "plan" && source.active && source.confirmed && source.plan_set_id === job.plan_set_id
      && source.file_path && source.content_hash) sources.set(source.document_id, source);
  }
  return sources;
}

export function surfaceDeductionSource(sources: ReadonlyMap<string, TakeoffPreparationSource>, page: {
  plan_file_id: string | null; source_page: number;
}) {
  const source = page.plan_file_id ? sources.get(page.plan_file_id) : undefined;
  return source && (source.pages.length === 0 || source.pages.includes(page.source_page)) ? source : undefined;
}
