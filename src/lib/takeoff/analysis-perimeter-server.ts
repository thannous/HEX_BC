import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { openAnalysisReview } from "@/lib/takeoff/analysis-review-server";
import type { AnalysisReview } from "@/lib/takeoff/analysis-review";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { readPlanReviewContext } from "@/lib/takeoff/plan-review-navigation";
import { TAKEOFF_ITEM_DETAIL_PARAMS, TAKEOFF_REVIEW_VIEW_PARAMS } from "@/lib/takeoff/review-href";
import { readTakeoffReviewLink } from "@/lib/takeoff/review-link";
import { readTakeoffReviewLinkFacts } from "@/lib/takeoff/review-link-server";
import { takeoffJobIdSchema } from "@/lib/takeoff/schemas";
import { resolveTakeoffReviewScope } from "@/lib/takeoff/version-access-server";

/**
 * The opening of a job's postes on its plan (the analysis perimeter of the poste's detail), moved as it was from the
 * review's page, which rendered this screen: the same checks, in the same order, for the takeoff page that now renders
 * it, the review's page that redirects to it, and the screen that changes perimeter in place. Nothing here is a new
 * right: the review's scope (the member's access to the job, and to the version or carry-over a link names), the facts
 * of the job's link (read against the affaire's list, its plan), then the analysis's own opening, which reads the
 * affaire with the member's session.
 */

/** The review's scope and its link's facts, as the review's page read them before choosing what to render. */
export async function readTakeoffReviewAccess(input: { projectId: string; jobId: string; versionId: string | undefined;
  search: URLSearchParams }) {
  const scope = await resolveTakeoffReviewScope({ projectId: input.projectId, jobId: input.jobId, versionId: input.versionId });
  if (!scope) return null;
  const context = await getAuthenticatedTakeoffContext();
  const link = readTakeoffReviewLink({ projectId: input.projectId.toLowerCase(), jobId: input.jobId.toLowerCase() }, input.search);
  const facts = await readTakeoffReviewLinkFacts({ supabase: context.supabase, tenantId: context.tenantId,
    projectId: link.projectId, jobId: link.jobId, versionId: scope.versionId, line: link.line ?? null });
  return { scope, link, facts };
}

/** The plan whose postes this screen lists for the job: one read against the list, that published its answers on a plan. */
function listedPlan(access: NonNullable<Awaited<ReturnType<typeof readTakeoffReviewAccess>>>) {
  const { facts } = access;
  return facts.readsList && facts.planKey ? facts.planKey : null;
}

/**
 * The plan whose postes a review's address opens on this screen, the review's page's choice: a job whose postes it lists,
 * on an address that names none of the review's specialised views (those keep their own screens). Null otherwise.
 */
export function analysisPerimeterPlan(access: NonNullable<Awaited<ReturnType<typeof readTakeoffReviewAccess>>>,
  search: URLSearchParams) {
  return TAKEOFF_REVIEW_VIEW_PARAMS.some((name) => search.has(name)) ? null : listedPlan(access);
}

/** The analysis perimeter opened: the analysis's list, and the way back to the suivi when the address came from it. */
export type AnalysisPerimeterOpening = {
  analysis: AnalysisReview;
  navigation: { selectionKey: string; returnHref: string; resumeItemId: string | null } | null;
};

/**
 * The analysis perimeter an address names (`job` on `planKey`), opened as the review's page opened it: null (« not
 * found ») when the review's scope refuses it, when the job is not one whose postes this screen lists (read against the
 * list, its answers published on a plan), when the plan named is not the one it read, for a poste named twice or that
 * is not an identifier, and for a poste named that the analysis does not hold. The poste resumed from the suivi (`posteRepris`) is honoured only for the suivi's own
 * selection, else the analysis opens at its start, as before.
 */
export async function openAnalysisPerimeter(input: { projectId: string; jobId: string; planKey: string;
  versionId: string | undefined; search: URLSearchParams }): Promise<AnalysisPerimeterOpening | null> {
  // The affaire's access check the analysis's opening makes (once per request), started with the review's own checks
  // instead of after them; its answer counts only once they pass.
  if (takeoffJobIdSchema.safeParse(input.projectId).success) {
    requireAffaireAccess(input.projectId.toLowerCase(), "read").catch(() => undefined);
  }
  const access = await readTakeoffReviewAccess(input);
  if (!access) return null;
  // The takeoff page's own parameters (`view=takeoff` of the affaire's hub) name no view of the review here.
  const planKey = listedPlan(access);
  if (!planKey || planKey !== input.planKey) return null;
  const { link, scope } = access;
  const requested = input.search.getAll(TAKEOFF_ITEM_DETAIL_PARAMS.itemId);
  if (requested.length > 1 || (requested.length === 1 && !takeoffJobIdSchema.safeParse(requested[0]).success)) return null;
  const navigation = readPlanReviewContext(link.projectId, link.jobId, input.search);
  const explicit = requested[0]?.toLowerCase() ?? null;
  const restored = explicit ? null : navigation?.resumedItemId ?? null;
  const own = (opened: AnalysisReview) => navigation && (navigation.selectionKey === `request:${opened.requestId}`
    || navigation.selectionKey === `job:${opened.jobId}`) ? navigation : null;
  // The resumed poste keeps its page for the suivi's own selection, when the analysis holds it; else the analysis opens
  // at its start (its first page read again, not the whole analysis).
  const analysis = await openAnalysisReview(link.projectId, link.jobId, planKey, scope.versionId, explicit ?? restored,
    restored ? (opened) => (Boolean(own(opened)) && opened.initial.page.focusFound) || opened.initial.page.offset === 0 : undefined);
  if (explicit && !analysis.initial.page.focusFound) return null;
  const ownNavigation = own(analysis);
  return { analysis, navigation: ownNavigation && { selectionKey: ownNavigation.selectionKey, returnHref: ownNavigation.returnHref,
    resumeItemId: analysis.initial.page.focusFound ? restored : null } };
}
