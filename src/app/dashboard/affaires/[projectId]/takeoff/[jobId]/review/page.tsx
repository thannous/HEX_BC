import { notFound, redirect } from "next/navigation";

import { TakeoffItemDetailScreen } from "@/components/takeoff/item-detail/TakeoffItemDetailScreen";
import { openAnalysisReview } from "@/lib/takeoff/analysis-review-server";
import { TAKEOFF_ITEM_DETAIL_PARAMS } from "@/lib/takeoff/review-href";
import { readPlanReviewContext } from "@/lib/takeoff/plan-review-navigation";
import { takeoffJobIdSchema } from "@/lib/takeoff/schemas";
import { getUserContext } from "@/lib/auth/server";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { readTakeoffReviewLink, resolveTakeoffReviewLink } from "@/lib/takeoff/review-link";
import { readTakeoffReviewLinkFacts } from "@/lib/takeoff/review-link-server";
import { resolveTakeoffReviewScope } from "@/lib/takeoff/version-access-server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { fetchAffaireProjectBasic } from "@/lib/affaires/server";
import TakeoffReviewPage from "@/components/takeoff/TakeoffReviewPage";
import { TakeoffPlanLocationsPanel } from "@/components/takeoff/TakeoffPlanLocationsPanel";
import { TakeoffRequestPlansNav } from "@/components/takeoff/TakeoffRequestPlansNav";

type Props = {
  params: Promise<{ projectId: string; jobId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function AffaireTakeoffReviewPage({ params, searchParams }: Props) {
  const [{ projectId, jobId }, query] = await Promise.all([params, searchParams]);
  // A version given twice names none: not found, as the access check below answers it.
  if (Array.isArray(query.versionId)) notFound();
  const versionId = query.versionId;
  const { tenantId, profile } = await getUserContext();

  if (!tenantId) notFound();

  const enabled = await isTakeoffEnabled(tenantId);
  if (!enabled) notFound();

  const scope = await resolveTakeoffReviewScope({ projectId, jobId, versionId });
  if (!scope) notFound();

  // The job's normal review opens its own plan. Specialised links retain their resolved destinations.
  const context = await getAuthenticatedTakeoffContext();
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) search.append(name, entry);
  }
  const link = readTakeoffReviewLink({ projectId: projectId.toLowerCase(), jobId: jobId.toLowerCase() }, search);
  const facts = await readTakeoffReviewLinkFacts({ supabase: context.supabase, tenantId: context.tenantId,
    projectId: link.projectId, jobId: link.jobId, versionId: scope.versionId, line: link.line ?? null });
  const viewerKey = `${tenantId}:${profile?.id ?? ""}`;
  const specialised = ["reviewMode", "view", "dpgfView", "compareWith", "threshold", "line"].some((name) => search.has(name));
  if (facts.readsList && facts.planKey && !specialised) {
    const requested = search.getAll(TAKEOFF_ITEM_DETAIL_PARAMS.itemId);
    if (requested.length > 1 || (requested.length === 1 && !takeoffJobIdSchema.safeParse(requested[0]).success)) notFound();
    const navigation = readPlanReviewContext(link.projectId, link.jobId, search);
    const explicit = requested[0]?.toLowerCase() ?? null;
    const restored = explicit ? null : navigation?.resumedItemId ?? null;
    let analysis = await openAnalysisReview(link.projectId, link.jobId, facts.planKey, scope.versionId, explicit ?? restored);
    if (explicit && !analysis.initial.page.focusFound) notFound();
    const ownNavigation = navigation && (navigation.selectionKey === `request:${analysis.requestId}`
      || navigation.selectionKey === `job:${analysis.jobId}`) ? navigation : null;
    if (restored && (!ownNavigation || !analysis.initial.page.focusFound) && analysis.initial.page.offset !== 0) {
      analysis = await openAnalysisReview(link.projectId, link.jobId, facts.planKey, scope.versionId, null);
    }
    return <TakeoffItemDetailScreen key={`${viewerKey}:${link.jobId}`} projectId={link.projectId} viewerKey={viewerKey}
      analysis={analysis} reviewNavigation={ownNavigation && { selectionKey: ownNavigation.selectionKey, returnHref: ownNavigation.returnHref,
        resumeItemId: analysis.initial.page.focusFound ? restored : null }} />;
  }

  // What the review would render is decided with the version it opens in (the link's, else the job's own).
  const destination = resolveTakeoffReviewLink(link, facts, { versionId: scope.versionId });
  if (destination.kind !== "historical") redirect(destination.href);

  // The affaire's name only labels the header: the scope above already proved access, so a failed read leaves it out.
  const projectName = await fetchAffaireProjectBasic(projectId).then((project) => project.name, () => null);
  return (
    <div className="min-w-0">
      <TakeoffReviewPage
        jobId={jobId}
        versionId={scope.versionId} canEdit={scope.canEdit}
        projectId={projectId}
        projectName={projectName}
        readsItemList={facts.readsList}
        viewerKey={viewerKey}
        // The other plans of the same launch request: which are missing, and the way to the next one read.
        plansNav={<TakeoffRequestPlansNav projectId={projectId} jobId={jobId} viewerKey={viewerKey} />}
      />
      <TakeoffPlanLocationsPanel jobId={jobId} />
    </div>
  );
}
