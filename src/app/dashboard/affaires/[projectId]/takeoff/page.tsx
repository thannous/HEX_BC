import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";

import { AffaireQuantityReview } from "@/components/takeoff/AffaireQuantityReview";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { TakeoffItemDetailScreen } from "@/components/takeoff/item-detail/TakeoffItemDetailScreen";
import { TakeoffEarlierAnalysisScreen } from "@/components/takeoff/TakeoffEarlierAnalysis";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { getUserContext } from "@/lib/auth/server";
import { atelierPilotMode } from "@/lib/takeoff/atelier-sdk-pilot";
import { fetchAffaireQuantityReviewHeader, fetchAffaireProjectBasic } from "@/lib/affaires/server";
import { readTakeoffAnalysisPointProof } from "@/lib/takeoff/analysis-point-proof-server";
import { readAtelierAnalysisPoint, TAKEOFF_ANALYSIS_POINT_PARAM } from "@/lib/takeoff/atelier-proof";
import { readEarlierAnalysisParam } from "@/lib/takeoff/earlier-analysis";
import { readEarlierTakeoffAnalysis } from "@/lib/takeoff/earlier-analysis-server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { itemTableReturnHref, readItemDetailAddress } from "@/lib/takeoff/item-detail-address";
import { isTakeoffLaunchActive } from "@/lib/takeoff/launch-request-server";
import { TAKEOFF_ITEM_DETAIL_PARAMS } from "@/lib/takeoff/review-href";
import { resolveTakeoffReviewLink } from "@/lib/takeoff/review-link";
import { readSentCountProofKey } from "@/lib/takeoff/sent-count-proof-server";
import { AffaireTakeoffContent } from "../_components/AffaireTakeoffContent";
import { notFoundOrRethrow } from "../_lib/not-found";

type Props = {
  params: Promise<{ projectId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

export default async function AffaireTakeoffPage({ params, searchParams }: Props) {
  const [{ projectId }, { tenantId, profile }] = await Promise.all([
    params,
    getUserContext(),
  ]);

  if (!tenantId) {
    notFound();
  }

  const takeoffEnabled = await isTakeoffEnabled(tenantId);
  if (!takeoffEnabled) {
    notFound();
  }

  // Once the automatic start is on, this page's former launch links (`launch=1`, old bookmarks) lead to the affaire's options.
  // A failed read of the activation is taken as « on »: the zone decides from its own read.
  const query = (await searchParams) ?? {};
  const launchRequestsActive = await isTakeoffLaunchActive().catch(() => true);
  if (launchRequestsActive && query.launch === "1") {
    const planSetId = typeof query.launchPlanSet === "string" ? query.launchPlanSet : undefined;
    redirect(affaireTakeoffZoneHref(projectId, { openOptions: true, planSetId }));
  }

  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) search.append(name, entry);
  }

  if (query.revue === "affaire") {
    const target = readAtelierAnalysisPoint(search);
    if (search.has(TAKEOFF_ANALYSIS_POINT_PARAM) && !target) notFound();
    const [header, proof] = await Promise.all([
      fetchAffaireQuantityReviewHeader(projectId),
      target ? readTakeoffAnalysisPointProof(projectId, target.analysis, target.pointId) : undefined,
    ]).catch(notFoundOrRethrow);
    const viewerKey = `${tenantId}:${profile?.id ?? ""}`;
    const accessKey = `${viewerKey}:${profile?.tenant_role ?? ""}`;
    const sdkPilot = atelierPilotMode() === "sdk";
    return <AffaireQuantityReview key={`${projectId}:${accessKey}`} projectId={projectId} name={header.name}
      analysisProof={proof} acceptedAmount={header.acceptedAmount} viewerKey={accessKey} openerViewerKey={viewerKey}
      sdkPilot={sdkPilot} sdkTestTransport={sdkPilot && !process.env.VERCEL && process.env.MERGEONE_ATELIER_UI_SDK_TEST_TRANSPORT === "1"} />;
  }

  // The detail of an item opened from the table of items (`?poste=…`): the same page, its address and its reads
  // (the table's routes, which check the member's access to the affaire), the table one step back.
  if (query[TAKEOFF_ITEM_DETAIL_PARAMS.itemId] !== undefined) {
    const detail = readItemDetailAddress(search);
    const [project, sentCountProofKey] = await Promise.all([
      fetchAffaireProjectBasic(projectId),
      detail.kind === "detail" ? readSentCountProofKey(projectId, detail.address) : null,
    ]).catch(notFoundOrRethrow);
    return (
      // The detail takes the height left under the trail (hidden from 64rem, where the shell's header names the page).
      <div className="flex h-full min-h-0 flex-col gap-4">
        <Breadcrumbs items={[
          { label: "Affaires", href: "/dashboard/affaires" },
          { label: project.name, href: `/dashboard/affaires/${projectId}` },
          { label: "Métrés", href: itemTableReturnHref(projectId, search, null) },
          { label: "Détail du poste" },
        ]} />
        <Suspense>
          <TakeoffItemDetailScreen projectId={projectId} viewerKey={`${tenantId}:${profile?.id ?? ""}`} sentCountProofKey={sentCountProofKey} />
        </Suspense>
      </div>
    );
  }

  // An analysis of the affaire not read against its list, read only as it was kept (`?anterieure=…`), the table one
  // step back. A job read against the list is not one: the table shows it, as its review's link does.
  const earlierJob = readEarlierAnalysisParam(search);
  if (earlierJob !== null) {
    const project = await fetchAffaireProjectBasic(projectId).catch(notFoundOrRethrow);
    const earlier = earlierJob === "invalid" ? null : await readEarlierTakeoffAnalysis(project.id, earlierJob).catch((err: unknown) => {
      if (err !== null && typeof err === "object" && "status" in err && [403, 404].includes((err as { status: number }).status)) return null;
      throw err;
    });
    if (!earlier) notFound();
    if (earlier.kind === "list") redirect(resolveTakeoffReviewLink({ projectId: earlier.projectId, jobId: earlierJob }, earlier.facts).href);
    return <TakeoffEarlierAnalysisScreen projectId={project.id} projectName={project.name} view={earlier.view} query={search} />;
  }

  return <AffaireTakeoffContent projectId={projectId} tenantId={tenantId} profileId={profile?.id ?? null}
    viewerRole={profile?.tenant_role ?? null} query={query} launchRequestsActive={launchRequestsActive} />;
}
