import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";

import { AffaireQuantityReview, ObjectReadingScreen, TakeoffItemDetailScreen } from "../_components/TakeoffScreens";
import { TakeoffEarlierAnalysisScreen } from "@/components/takeoff/TakeoffEarlierAnalysis";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { getUserContext } from "@/lib/auth/server";
import { canWriteAffaireItemList } from "@/lib/affaires/access-server";
import { atelierPilotMode } from "@/lib/takeoff/atelier-sdk-pilot";
import { fetchAffaireQuantityReviewHeader, fetchAffaireProjectBasic } from "@/lib/affaires/server";
import { readTakeoffAnalysisPointProof } from "@/lib/takeoff/analysis-point-proof-server";
import { readAtelierAnalysisPoint, TAKEOFF_ANALYSIS_POINT_PARAM } from "@/lib/takeoff/atelier-proof";
import { readEarlierAnalysisParam } from "@/lib/takeoff/earlier-analysis";
import { readEarlierTakeoffAnalysis } from "@/lib/takeoff/earlier-analysis-server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { ITEM_DETAIL_ANALYSIS_PARAM, itemTableReturnHref, readItemDetailAddress, readItemDetailPerimeter } from "@/lib/takeoff/item-detail-address";
import { openAnalysisPerimeter } from "@/lib/takeoff/analysis-perimeter-server";
import { isTakeoffLaunchActive } from "@/lib/takeoff/launch-request-server";
import { OBJECT_SHEET_PARAM } from "@/lib/takeoff/object-reading/href";
import { objectReadingOffered } from "@/lib/takeoff/object-reading/offered-server";
import { readObjectSheet } from "@/lib/takeoff/object-reading/screen-server";
import { TAKEOFF_ITEM_DETAIL_PARAMS } from "@/lib/takeoff/review-href";
import { resolveTakeoffReviewLink } from "@/lib/takeoff/review-link";
import { readSentCountProofKey } from "@/lib/takeoff/sent-count-proof-server";
import { AffaireTakeoffContent } from "../_components/AffaireTakeoffContent";
import { notFoundOrRethrow } from "../_lib/not-found";
import { isAffaireId } from "@/lib/affaires/affaire-route";

type Props = {
  params: Promise<{ projectId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

export default async function AffaireTakeoffPage({ params, searchParams }: Props) {
  const [{ projectId }, { tenantId, profile }] = await Promise.all([
    params,
    getUserContext(),
  ]);
  // A malformed id names no affaire: answered before any read, which the database would refuse (22P02).
  if (!isAffaireId(projectId)) notFound();

  if (!tenantId) {
    notFound();
  }

  const takeoffEnabled = await isTakeoffEnabled(tenantId);
  if (!takeoffEnabled) {
    notFound();
  }

  // Once the automatic start is on, this page's former launch links (`launch=1`, old bookmarks) lead to the affaire's options.
  // A failed read of the activation is taken as « on »: the zone decides from its own read. Read only where it is used:
  // for such a link, and for the zone below.
  const query = (await searchParams) ?? {};
  let launchActivation: Promise<boolean> | undefined;
  const readLaunchActive = () => launchActivation ??= isTakeoffLaunchActive().catch(() => true);
  if (query.launch === "1" && await readLaunchActive()) {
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

  // « Compter les objets » on a sheet (`?objets=…&page=…`): not found while the company does not have it.
  if (query[OBJECT_SHEET_PARAM] !== undefined) {
    const planFileId = query[OBJECT_SHEET_PARAM], page = Number(query.page ?? 1);
    if (typeof planFileId !== "string" || !isAffaireId(planFileId) || !Number.isInteger(page) || page < 1) notFound();
    const sheet = await readObjectSheet(projectId, planFileId).catch((error: unknown) => {
      if ((error as { status?: number }).status === 404) return null;
      throw error;
    });
    if (!sheet || (sheet.pageCount !== null && page > sheet.pageCount)) notFound();
    return <ObjectReadingScreen projectId={projectId} sheet={sheet} page={page} />;
  }

  // The detail of an item opened from the table of items (`?poste=…`): the same page, its address and its reads
  // (the table's routes, which check the member's access to the affaire), the table one step back. In the analysis
  // perimeter (`posteAnalyse=…`, the poste then optional) the postes one analysis read on its plan, opened with the
  // checks the review's page applied (analysis-perimeter-server.ts): any refusal is « not found », as it was there.
  if (query[TAKEOFF_ITEM_DETAIL_PARAMS.itemId] !== undefined || search.has(ITEM_DETAIL_ANALYSIS_PARAM)) {
    const perimeter = readItemDetailPerimeter(search);
    if (perimeter.kind === "invalid") notFound();
    // A version given twice names none: not found, as the review's access check answered it.
    if (perimeter.kind === "analysis" && Array.isArray(query.versionId)) notFound();
    // The affaire's name and the sent count's proof are read alongside the perimeter's opening, and answered after it:
    // a refused perimeter is « not found » whatever they answer, as when they were read after it.
    const detail = readItemDetailAddress(search);
    const header = Promise.all([
      fetchAffaireProjectBasic(projectId),
      detail.kind === "detail" ? readSentCountProofKey(projectId, detail.address) : null,
      objectReadingOffered(tenantId),
    ]);
    header.catch(() => undefined);
    const opening = perimeter.kind === "analysis" ? await openAnalysisPerimeter({ projectId, jobId: perimeter.jobId,
      planKey: perimeter.planKey, versionId: query.versionId as string | undefined, search }) : null;
    if (perimeter.kind === "analysis" && !opening) notFound();
    const [project, sentCountProofKey, objectsOffered] = await header.catch(notFoundOrRethrow);
    return (
      // The detail takes the whole height: a tool screen, its trail in the shell's status bar (at the start of its top
      // row under 64rem), no line of its own over the plan, which would move it.
      <div className="flex h-full min-h-0 flex-col">
        <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Chargement du poste…</p>}>
          <TakeoffItemDetailScreen projectId={projectId} viewerKey={`${tenantId}:${profile?.id ?? ""}`} sentCountProofKey={sentCountProofKey} objectsOffered={objectsOffered}
            analysis={opening?.analysis} reviewNavigation={opening?.navigation}
            trail={[
              { label: "Affaires", href: "/dashboard/affaires" },
              { label: project.name, href: `/dashboard/affaires/${projectId}` },
              { label: "Métrés", href: itemTableReturnHref(projectId, search, null) },
              { label: "Détail du poste" },
            ]} />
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

  const [canAddPoste, launchRequestsActive] = await Promise.all([canWriteAffaireItemList(projectId), readLaunchActive()]);
  return <AffaireTakeoffContent projectId={projectId} tenantId={tenantId} profileId={profile?.id ?? null}
    viewerRole={profile?.tenant_role ?? null} query={query} launchRequestsActive={launchRequestsActive}
    canAddPoste={canAddPoste} />;
}
