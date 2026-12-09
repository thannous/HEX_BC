import { SlidersHorizontal } from "lucide-react";
import { Suspense } from "react";

import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { JourneySectionHeader } from "@/components/journey/JourneyPage";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { AffaireAddManualPosteButton } from "@/components/takeoff/AddManualPosteDialog";
import { ModelCheckButton } from "@/components/takeoff/model-check/ModelCheckButton";
import TakeoffActivityCenter from "@/components/takeoff/TakeoffActivityCenter";
import { TakeoffEarlierAnalysesPanel } from "@/components/takeoff/TakeoffEarlierAnalysis";
import { TakeoffFlowHierarchyPanel } from "@/components/takeoff/TakeoffFlowHierarchyPanel";
import { TakeoffItemListPanel } from "@/components/takeoff/TakeoffItemListPanel";
import { TakeoffLinkNotice } from "@/components/takeoff/TakeoffLinkNotice";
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
import { withoutTakeoffLinkNotice } from "@/lib/takeoff/review-link";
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
  const details = embedded && query.metreDetails === "1";
  const overviewOnly = embedded && !details;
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
    !overviewOnly && launchRequestsActive && isTakeoffPlanDispatchActive(),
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

  const description = "Préparez vos métrés et vérifiez les quantités relevées.";
  const affairePath = `/dashboard/affaires/${projectId}`;
  const pathname = embedded ? affairePath : undefined;
  const takeoffOptionsHref = affaireTakeoffZoneHref(projectId, { openOptions: true });
  const overviewAddress = withoutTakeoffLinkNotice(search);
  for (const key of ["metreDetails", "request", "job", "offset", "ends", "tab", PLAN_REVIEW_RETURN_JOB, ...TAKEOFF_ACTIVITY_FILTER_KEYS]) {
    overviewAddress.delete(key);
  }
  const detailsAddress = new URLSearchParams(search);
  detailsAddress.set("metreDetails", "1");
  const canOpenOptions = embedded ? canPrepareTakeoff : viewerRole !== "director";
  const canAddManualPoste = canAddPoste ?? (embedded ? canPrepareTakeoff : viewerRole === "admin");
  // Once the affaire has an estimate, the whole list shows only when asked for: the way to it stays on the section
  // whatever the table of items says (loading, failed, refused).
  const listAsked = query.postes === "liste";
  const listAddress = new URLSearchParams(search);
  listAddress.set("postes", "liste");
  const listLink = !overviewOnly && versionsResult.status === "fulfilled" && versions.length > 0 && !listAsked ? (
    <Link href={`${pathname ?? `/dashboard/affaires/${projectId}/takeoff`}?${listAddress}#postes-a-mesurer`}
      className={buttonVariants({ variant: "link", size: "sm" })}>
      Liste des postes
    </Link>
  ) : null;
  const parameters = launchRequestsActive ? (
    <Link href={canOpenOptions ? takeoffOptionsHref : affaireTakeoffZoneHref(projectId)}
      className={buttonVariants({ variant: "outline", size: "sm" })}>
      {canOpenOptions ? <><SlidersHorizontal aria-hidden="true" /> Paramètres du métré</> : "État du métré"}
    </Link>
  ) : null;

  // The header lays its actions out itself (a row that wraps, under the title on a narrow page): no row of our own.
  const actions = (
    <>
      {canAddManualPoste ? <AffaireAddManualPosteButton projectId={projectId} size="sm" /> : null}
      <Link href={`/dashboard/affaires/${projectId}/takeoff?revue=affaire`} className={buttonVariants({ variant: "outline", size: "sm" })}>Revue de l’affaire</Link>
      {/* After measuring: the BIM model's quantities, read in the browser only, beside what the list retains. */}
      <ModelCheckButton projectId={projectId} loadComparisonAreas={loadTakeoffComparisonAreasAction} />
      <Link href={`/dashboard/affaires/${projectId}/takeoff/liaisons-verticales`} className={buttonVariants({ variant: "outline", size: "sm" })}>Liaisons verticales</Link>
      {embedded && <Link href={`${affairePath}?${details ? overviewAddress : detailsAddress}`}
        className={buttonVariants({ variant: "link", size: "sm" })}>
        {details ? "Retour aux métrés" : "Suivi par plan"}
      </Link>}
      {listLink}
      {parameters}
    </>
  );

  const hasPlans = (plansSummary?.planFileCount ?? 0) > 0;
  const emptyAction = overviewOnly && canPrepareTakeoff && plansSummary ? (
    <Link href={hasPlans ? takeoffOptionsHref : `${affairePath}/plans`}
      className={buttonVariants({ variant: "primary" })}>
      {hasPlans ? "Préparer le métré" : "Ajouter des plans"}
    </Link>
  ) : null;

  return (
    <TakeoffActivityCenter
      projectId={projectId}
      planDispatch={planDispatch}
      viewerKey={`${tenantId}:${profileId ?? ""}`}
      header={
        <>
          {embedded ? (
            // In the hub, whose title is already « Métrés »: that title is read out here, not shown again.
            <JourneySectionHeader title={details ? "Suivi par plan" : "Métrés"} titleHidden={!details}
              context={details ? null : description} actions={actions} />
          ) : (
            <AffairePageHead projectId={projectId} projectName={project.name} title="Métrés" stage="Étude"
              facts="Préparez vos métrés et vérifiez les quantités relevées." actions={actions} />
          )}
          {overviewOnly ? null : (
            <Suspense>
              <TakeoffLinkNotice projectId={projectId} query={search} pathname={pathname} />
            </Suspense>
          )}
        </>
      }
      analysisOverview={details ? undefined : { canManageTemplate: viewerRole === "admin", only: overviewOnly, emptyAction }}
      // Once the affaire has an estimate, the whole list shows only when asked for: « Liste des postes » on the section,
      // « Voir la liste des postes » in the table of items once it has read the list.
      itemList={!overviewOnly && versionsResult.status === "fulfilled" && (versions.length === 0 || listAsked) ? (
        <Suspense>
          <TakeoffItemListPanel projectId={projectId} query={query} pathname={pathname}
            dossierOrder={dossierOrder} planSets={planSets.filter(({ file_count }) => file_count > 0).sort((a, b) =>
              Number(b.id === plansSummary?.defaultPlanSetId) - Number(a.id === plansSummary?.defaultPlanSetId))
              .map(({ id, name }) => ({ id, name }))} />
        </Suspense>
      ) : null}
      help={overviewOnly ? null : <TakeoffFlowHierarchyPanel />}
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
