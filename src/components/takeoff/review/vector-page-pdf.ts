import { attestedTakeoffPlanHref } from "@/lib/takeoff/review-href";

/**
 * Where the vector viewer reads the PDF of one of its pages: the bytes the takeoff attested (a takeoff of an affaire),
 * the plan file signed for the member (a plan set), or the job's own upload (a page without plan file). Null when none
 * is available.
 */
export async function vectorPagePdfUrl({ jobId, planSetId, attested, planFileId, uploadUrl }: {
  jobId: string; planSetId: string | null; attested: boolean; planFileId: string | null; uploadUrl: string | null;
}): Promise<string | null> {
  if (attested) return planFileId ? attestedTakeoffPlanHref(jobId, planFileId) : null;
  if (!planFileId) return uploadUrl;
  if (!planSetId) return null;
  const response = await fetch(`/api/takeoff/plan-sets/${encodeURIComponent(planSetId)}/files/${encodeURIComponent(planFileId)}?include_download_url=true`,
    { cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  const body = await response.json() as { data?: { plan_file?: { download_url?: string | null } } };
  return body.data?.plan_file?.download_url ?? null;
}
