import "server-only";

import { mapSupabaseError } from "@/lib/http/api-response";
import type { AuthenticatedTakeoffContext, TakeoffJobDetailRow } from "@/lib/takeoff/job-read-server";

// Apart from surface-deduction-source-server.ts, which loads the PDF readers: the route that lists a job's questions
// checks rights and opens no plan (check-pdf-runtime.mjs refuses a route that carries the readers without their files).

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
