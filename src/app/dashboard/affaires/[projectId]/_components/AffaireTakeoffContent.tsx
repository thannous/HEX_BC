import { SlidersHorizontal } from "lucide-react";
import { Suspense } from "react";
import { Disclosure } from "@/components/ui/disclosure";

import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { JourneyPanel, JourneySectionHeader } from "@/components/journey/JourneyPage";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { AffaireAddManualPosteButton } from "@/components/takeoff/AddManualPosteDialog";
import { PlanSheetItemsLink, TakeoffActivityCenter, TakeoffItemTable, TakeoffMoreActions, TakeoffPlanSheet } from "./TakeoffScreens";
import { TakeoffEarlierAnalysesPanel } from "@/components/takeoff/TakeoffEarlierAnalysis";
import { TakeoffItemListPanel } from "@/components/takeoff/TakeoffItemListPanel";
import { TakeoffLinkNotice } from "@/components/takeoff/TakeoffLinkNotice";
import { EmptyState } from "@/components/layout/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import {
  fetchAffaireHubPlansSummary,
  fetchAffaireHubSummary,
  fetchAffaireProjectBasic,
  fetchProjectVersionList,
} from "@/lib/affaires/server";
import type { TenantRole } from "@/lib/auth/tenant-context";
import { buildTakeoffLaunchContext } from "@/lib/takeoff/launch-context";
import { isTakeoffLaunchActive } from "@/lib/takeoff/launch-request-server";
import { isTakeoffPlanDispatchActive } from "@/lib/takeoff/local-dispatcher";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { fetchPlanSetsForProject } from "@/lib/takeoff/plans";
import { readPlanSheet } from "@/lib/takeoff/plan-sheet-server";
import { ItemDetailOpenerFocus } from "@/components/takeoff/item-detail/ItemDetailOpenerFocus";
import { PLAN_REVIEW_RETURN_JOB, TAKEOFF_ACTIVITY_FILTER_KEYS } from "@/lib/takeoff/plan-review-navigation";
import { notFoundOrRethrow } from "../_lib/not-found";
import { loadTakeoffComparisonAreasAction } from "../../_actions/takeoff-preparation";

type Props = {
  projectId: string;
  tenantId: string;
  profileId: string | null;
  viewerRole: TenantRole | null;
  query: Record<string, string | string[] | undefined>;
  launchRequestsActive?: boolean;
  embedded?: boolean;
  canPrepareTakeoff?: boolean;
  canAddPoste?: boolean;
};

export async function AffaireTakeoffContent({ projectId, tenantId, profileId, viewerRole, query,
  launchRequestsActive: knownLaunchActivation, embedded = false, canPrepareTakeoff = false, canAddPoste }: Props) {
  const linkedReading = Boolean(query.request || query.job || (query.lectureAnalyse && !query[PLAN_REVIEW_RETURN_JOB]));
  const overviewOnly = embedded && query.postes !== "liste" && query.metreDetails !== "1";
  const launchRequestsActive = knownLaunchActivation ?? await isTakeoffLaunchActive().catch(() => true);
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) search.append(name, entry);
  }
  const [
    projectResult,
    versionsResult,
    planSetsResult,
    hubSummaryResult,
    plansSummaryResult,
    planDispatchResult,
  ] = await Promise.allSettled([
    fetchAffaireProjectBasic(projectId),
    overviewOnly ? [] : fetchProjectVersionList(projectId),
    overviewOnly ? [] : fetchPlanSetsForProject(projectId),
    // Lot 3.2 : le métré n'affiche pas la marge, il ne recalcule pas un brouillon v3 pour elle.
    launchRequestsActive || overviewOnly ? null : fetchAffaireHubSummary(projectId, { liveV3Margin: false }),
    fetchAffaireHubPlansSummary(projectId),
    launchRequestsActive && isTakeoffPlanDispatchActive(),
  ]);

  if (projectResult.status === "rejected") notFoundOrRethrow(projectResult.reason);

  const project = projectResult.value;
  const planDispatch = planDispatchResult.status === "fulfilled" && planDispatchResult.value;
  const dossierOrder = planDispatch && (await createServiceRoleClient().rpc("takeoff_item_list_order_is_active")).data === true;
  const versions =
    versionsResult.status === "fulfilled" ? versionsResult.value : [];
  const planSets =
    planSetsResult.status === "fulfilled" ? planSetsResult.value : [];
  const hubSummary =
    hubSummaryResult.status === "fulfilled" ? hubSummaryResult.value : null;
  const plansSummary =
    plansSummaryResult.status === "fulfilled" ? plansSummaryResult.value : null;
  const launchContext = launchRequestsActive || overviewOnly ? null : buildTakeoffLaunchContext({
    currentVersion: hubSummary?.currentVersion
      ? {
          id: hubSummary.currentVersion.id,
          status: hubSummary.currentVersion.status,
          versionNumber: hubSummary.currentVersion.versionNumber,
        }
      : null,
    versions,
    plansSummary,
  });

  const affairePath = `/dashboard/affaires/${projectId}`;
  const pathname = embedded ? affairePath : undefined;
  const takeoffOptionsHref = affaireTakeoffZoneHref(projectId, { openOptions: true });
  const canOpenOptions = embedded ? canPrepareTakeoff : viewerRole !== "director";
  const canAddManualPoste = canAddPoste ?? (embedded ? canPrepareTakeoff : viewerRole === "admin");
  const hasPlans = (plansSummary?.planFileCount ?? 0) > 0;
  const emptyAction = overviewOnly && canPrepareTakeoff && plansSummary ? (
    <Link href={hasPlans ? takeoffOptionsHref : `${affairePath}/plans`}
      className={buttonVariants({ variant: "primary" })}>
      {hasPlans ? "Préparer le métré" : "Ajouter des plans"}
    </Link>
  ) : null;

  // Once the affaire has an estimate, the whole list shows only when asked for: the way to it stays on the section
  // whatever the table of items says (loading, failed, refused).
  const listAsked = query.postes === "liste";
  const listAddress = new URLSearchParams(search);
  listAddress.set("postes", "liste");
  const listHref = (overviewOnly || (versionsResult.status === "fulfilled" && versions.length > 0)) && !listAsked
    ? `${pathname ?? `/dashboard/affaires/${projectId}/takeoff`}?${listAddress}#postes-a-mesurer` : null;
  const nextStep = buttonVariants({ variant: emptyAction && !plansSummary?.latestJob ? "outline" : "primary" });
  const parameters = launchRequestsActive ? (
    <Link href={canOpenOptions ? takeoffOptionsHref : affaireTakeoffZoneHref(projectId)}
      className={buttonVariants({ variant: "outline" })}>
      {canOpenOptions ? <><SlidersHorizontal aria-hidden="true" /> Paramètres du métré</> : "État du métré"}
    </Link>
  ) : null;

  const reviewHref = `/dashboard/affaires/${projectId}/takeoff?revue=affaire`;
  /** `accepted`: the affaire's list is accepted and its table shows here, so what comes next is deciding its items. */
  const actions = (accepted: boolean) => (
    <>
      {canAddManualPoste ? <AffaireAddManualPosteButton projectId={projectId} /> : null}
      {parameters}
      {/* After measuring: the BIM model's quantities, read in the browser only, beside what the list retains. */}
      <TakeoffMoreActions projectId={projectId} loadComparisonAreas={loadTakeoffComparisonAreasAction} itemsHref={accepted ? listHref : null} links={[
        ...(accepted ? [] : [{ label: "Revue de l’affaire", href: reviewHref }]),
        { label: "Liaisons verticales", href: `/dashboard/affaires/${projectId}/takeoff/liaisons-verticales` },
      ]} />
      {accepted ? <Link href={reviewHref} className={nextStep}>Revue de l’affaire</Link>
        : listHref ? <PlanSheetItemsLink href={listHref} className={nextStep}>Liste des postes</PlanSheetItemsLink> : null}
    </>
  );

  const viewerKey = `${tenantId}:${profileId ?? ""}`;
  const head = (accepted: boolean) => (<>
          {embedded ? (
            // In the hub, whose title is already « Métrés »: that title is read out here, not shown again.
            <JourneySectionHeader title="Métrés" titleHidden
              context={<div className="flex flex-wrap items-center gap-2">{actions(accepted)}</div>} />
          ) : (
            <AffairePageHead projectId={projectId} projectName={project.name} title="Métrés" actions={actions(accepted)} />
          )}
          {overviewOnly ? null : (
            <Suspense>
              <TakeoffLinkNotice projectId={projectId} query={search} pathname={pathname} />
            </Suspense>
          )}
        </>);
  const header = head(false);
  const itemList = !overviewOnly && versionsResult.status === "fulfilled" && (versions.length === 0 || listAsked) ? (
        <Suspense>
          <TakeoffItemListPanel projectId={projectId} query={query} pathname={pathname}
            dossierOrder={dossierOrder} planSets={planSets.filter(({ file_count }) => file_count > 0).sort((a, b) =>
              Number(b.id === plansSummary?.defaultPlanSetId) - Number(a.id === plansSummary?.defaultPlanSetId))
              .map(({ id, name }) => ({ id, name }))} />
        </Suspense>
      ) : null;
  const trackingRequested = TAKEOFF_ACTIVITY_FILTER_KEYS.some(key => query[key]);
  if (!linkedReading && !query.tab && !query.launch && !trackingRequested) {
    return <AffairePlanOverview projectId={projectId} viewerKey={viewerKey} header={header} acceptedHeader={head(true)} itemList={itemList}
      query={search.toString()} embedded={embedded} listAsked={listAsked} defaultSet={plansSummary?.defaultPlanSetId ?? null}
      dossierOrder={dossierOrder} canLaunch={Boolean(planDispatch)}
      emptyAction={emptyAction} />;
  }

  return (
    <TakeoffActivityCenter projectId={projectId} planDispatch={planDispatch} viewerKey={viewerKey}
      header={header} analysisOverview={{ canManageTemplate: viewerRole === "admin", only: overviewOnly, emptyAction,
        optionsHref: launchRequestsActive && canOpenOptions ? takeoffOptionsHref : undefined }}
      itemList={itemList}
      earlier={overviewOnly ? null : (
        <Suspense>
          {/* Beside the table, once the affaire has a list: its analyses that were not read against it. */}
          <TakeoffEarlierAnalysesPanel projectId={projectId} query={search} />
        </Suspense>
      )}
      versions={versions}
      launchContext={launchContext}
      latestJobContext={
        plansSummary?.latestJob
          ? {
              jobId: plansSummary.latestJob.jobId,
              reviewVersionId: plansSummary.latestJob.reviewVersionId,
              failureReasonLabel: plansSummary.failureReasonLabel,
            }
          : null
      }
      initialHasAnalyses={Boolean(plansSummary?.latestJob)}
      planSets={planSets.map((ps) => ({
        id: ps.id,
        name: ps.name,
        metadata: ps.metadata,
        fileCount: ps.file_count,
      }))}
    />
  );
}

async function AffairePlanOverview({projectId,viewerKey,header,acceptedHeader,itemList,embedded,listAsked,defaultSet,dossierOrder,canLaunch,emptyAction,query}: {
  projectId:string;viewerKey:string;header:React.ReactNode;acceptedHeader:React.ReactNode;itemList:React.ReactNode;embedded:boolean;listAsked:boolean;
  query:string;defaultSet:string|null;dossierOrder:boolean;canLaunch:boolean;emptyAction:React.ReactNode;
}) {
  const sheet = await readPlanSheet(projectId,defaultSet,dossierOrder);
  if (!sheet) return <div className="journey-page">{header}<EmptyState headingLevel={2} title="Métré désactivé pour votre entreprise" /></div>;
  const search = new URLSearchParams(query);
  // Before any reading, the editable register is in Préparation. Keep the location tools within reach.
  const beforeFirstReading = embedded && !!emptyAction && !listAsked && !sheet.predecessor && !sheet.outlineRequestId
    && !sheet.held && !sheet.automaticChecks?.length && sheet.rows.length > 0
    && sheet.rows.every(row => !row.confirmed && !row.attempts.length && !row.proposals.length && !row.hand && !row.uncertainCoverage && !row.pending)
    && !["relirePlan", "relire", "reprendre", "structureDevis"].some(key => search.has(key));
  const history = <TakeoffPlanSheet key={viewerKey + (search.get("relirePlan") ?? "")} projectId={projectId}
    viewerKey={viewerKey} sheet={sheet} canLaunch={canLaunch && sheet.canPrepare} emptyAction={beforeFirstReading ? false : emptyAction}/>;
  const itemsShown = !embedded || listAsked;
  const accepted = itemsShown && Boolean(sheet.reviewList ?? sheet.listRevisionId);
  return <div className="journey-page">{accepted ? acceptedHeader : header}
    {beforeFirstReading ? <>
      <JourneyPanel headingId="metre-non-lance" title="Aucun métré lancé sur ces plans" actions={emptyAction}>{null}</JourneyPanel>
      <Disclosure label="Localisation et historique des plans" count={sheet.rows.length}>{history}</Disclosure>
    </> : history}
    {itemsShown && <>
      <TakeoffItemTable projectId={projectId} viewerKey={viewerKey} signature={sheet.marker ?? sheet.predecessor ?? ""}/>
      <ItemDetailOpenerFocus projectId={projectId} viewerKey={viewerKey}/>
    </>}
    {itemList}
    {itemsShown && <Suspense><TakeoffEarlierAnalysesPanel projectId={projectId} query={new URLSearchParams(query)}/></Suspense>}
  </div>;
}
