import { SlidersHorizontal } from "lucide-react";
import { Suspense } from "react";

import { JourneyPageHeader } from "@/components/journey/JourneyPage";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import TakeoffActivityCenter from "@/components/takeoff/TakeoffActivityCenter";
import { TakeoffEarlierAnalysesPanel } from "@/components/takeoff/TakeoffEarlierAnalysis";
import { TakeoffFlowHierarchyPanel } from "@/components/takeoff/TakeoffFlowHierarchyPanel";
import { TakeoffItemListPanel } from "@/components/takeoff/TakeoffItemListPanel";
import { TakeoffLinkNotice } from "@/components/takeoff/TakeoffLinkNotice";
import { buttonVariants } from "@/components/ui/button";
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
import { fetchPlanSetsForProject } from "@/lib/takeoff/plans";
import { notFoundOrRethrow } from "../_lib/not-found";

type Props = {
  projectId: string;
  tenantId: string;
  profileId: string | null;
  viewerRole: TenantRole | null;
  query: Record<string, string | string[] | undefined>;
  launchRequestsActive?: boolean;
  embedded?: boolean;
};

export async function AffaireTakeoffContent({ projectId, tenantId, profileId, viewerRole, query,
  launchRequestsActive: knownLaunchActivation, embedded = false }: Props) {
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
    fetchProjectVersionList(projectId),
    fetchPlanSetsForProject(projectId),
    // Lot 3.2 : le métré n'affiche pas la marge, il ne recalcule pas un brouillon v3 pour elle.
    launchRequestsActive ? null : fetchAffaireHubSummary(projectId, { liveV3Margin: false }),
    fetchAffaireHubPlansSummary(projectId),
    launchRequestsActive && isTakeoffPlanDispatchActive(),
  ]);

  if (projectResult.status === "rejected") notFoundOrRethrow(projectResult.reason);

  const project = projectResult.value;
  const planDispatch = planDispatchResult.status === "fulfilled" && planDispatchResult.value;
  const versions =
    versionsResult.status === "fulfilled" ? versionsResult.value : [];
  const planSets =
    planSetsResult.status === "fulfilled" ? planSetsResult.value : [];
  const hubSummary =
    hubSummaryResult.status === "fulfilled" ? hubSummaryResult.value : null;
  const plansSummary =
    plansSummaryResult.status === "fulfilled" ? plansSummaryResult.value : null;
  const launchContext = launchRequestsActive ? null : buildTakeoffLaunchContext({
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

  const description = "Comparez les lectures et traitez les postes qui restent à vérifier.";
  const affairePath = `/dashboard/affaires/${projectId}`;
  const pathname = embedded ? affairePath : undefined;
  const takeoffZoneHref = `${affairePath}?view=overview`;
  const actions = launchRequestsActive ? (
    <Link href={`${takeoffZoneHref}${viewerRole === "director" ? "" : "&metreOptions=1"}#metre`}
      className={buttonVariants({ variant: "outline", size: "sm" })}>
      {viewerRole === "director" ? "État du métré" : <><SlidersHorizontal aria-hidden="true" /> Paramètres du métré</>}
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
            <header className="journey-page-heading items-end! gap-3!">
              <div>
                <h2 className="text-[clamp(1.75rem,3vw,2.1rem)] leading-tight font-bold tracking-tight text-foreground">Métrés</h2>
                <p className="journey-page-context">{description}</p>
              </div>
              {actions}
            </header>
          ) : (
            <JourneyPageHeader
              breadcrumbs={[
                { label: "Affaires", href: "/dashboard/affaires" },
                { label: project.name, href: `/dashboard/affaires/${projectId}` },
                { label: "Métrés" },
              ]}
              title="Métrés"
              stage="Étude"
              context={description}
              actions={actions}
            />
          )}
          <Suspense>
            {/* Why the table opened as it did, after a link to the review of an analysis read against the list. */}
            <TakeoffLinkNotice projectId={projectId} query={search} pathname={pathname} />
          </Suspense>
        </>
      }
      analysisOverview={{
        canManageTemplate: viewerRole === "admin",
        itemList: versionsResult.status === "fulfilled" ? (
          <Suspense>
            <TakeoffItemListPanel projectId={projectId} query={query} compact={versions.length > 0} pathname={pathname} />
          </Suspense>
        ) : null,
      }}
      help={<TakeoffFlowHierarchyPanel />}
      earlier={(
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
