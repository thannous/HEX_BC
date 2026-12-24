import { Suspense } from "react";
import { notFound } from "next/navigation";

import { AffaireHub, AffaireDocumentPage } from "./_components/AffaireScreens";
import { AffaireDocumentsNavigation } from "@/components/affaires/affaire-page-navigation";
import { getUserContext } from "@/lib/auth/server";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { fetchAffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import { fetchDirectionProjectSignals } from "@/lib/direction/server";
import { AFFAIRE_HUB_PANELS, affaireOverviewTabFromParam, affaireSectionFromLocation, affaireSectionShowsPanel, type AffaireHubPanel } from "@/lib/affaires/hub-panels";
import { parseAffaireHubPanelQuery, readAffaireHubJournal, readAffaireHubRegisterPage } from "@/lib/affaires/hub-panels-server";
import { fetchAffaireRegisterScopeOptions } from "@/lib/affaires/register-scope-server";
import {
  applyAffaireHubDevScenario,
  buildAffaireHubDevScenarioRegisterPage,
  parseAffaireHubDevScenario,
} from "@/lib/affaires/hub-dev-scenarios";
import {
  affaireConsultations,
  fetchAffaireHubFinishLineSummary,
  fetchAffaireHubCurrentVersion,
  fetchAffaireHubCurrentVersionAfterApproval,
  fetchAffaireHubCoreData,
  fetchAffaireHubMarginCardData,
  fetchAffaireHubPlansSummary,
  fetchAffaireHubPlansSummaryWithItemDecisions,
  fetchAffaireHubTimeline,
  fetchProjectVersionList,
} from "@/lib/affaires/server";
import { readApprovalSummaryForPage } from "@/lib/estimates/approval-summary-page";
import { fetchVersionZeroDraftSummary } from "@/lib/estimates/version-zero-drafts";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import { isEstimateAiDraftEnabled } from "@/lib/estimates/ai-draft-availability";
import { fetchCockpitCommandPreferences } from "@/lib/cockpit/preferences";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { isTakeoffLaunchActive } from "@/lib/takeoff/launch-request-server";
import { readAffaireTakeoffZone } from "@/lib/takeoff/affaire-takeoff-zone-server";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { logRecipientReadFailure, readIssuedOfferContactEmail } from "@/lib/customers/repository";
import { computeCockpitSuggestions } from "@/lib/cockpit/suggestions";
import { AffaireTakeoffContent } from "./_components/AffaireTakeoffContent";
import { notFoundOrRethrow } from "./_lib/not-found";
import { isAffaireId } from "@/lib/affaires/affaire-route";

// A document retry may download and parse a large PDF before proposing its category.
export const maxDuration = 300;

type Props = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function AffaireHubPage({ params, searchParams }: Props) {
  const [{ projectId }, search, { tenantId, profile }] = await Promise.all([
    params,
    searchParams,
    getUserContext(),
  ]);
  // A malformed id names no affaire: answered before any read, which the database would refuse (22P02).
  if (!isAffaireId(projectId)) notFound();

  if (!tenantId) {
    notFound();
  }

  const justCreated =
    typeof search.created === "string" && search.created === "1";
  const devHubScenario =
    process.env.NODE_ENV !== "production"
      ? parseAffaireHubDevScenario(search.devHubScenario)
      : null;

  const hasOverviewQuery = search.view !== "documents" || devHubScenario !== null;
  if (!hasOverviewQuery) {
    // Document triage does not need approval projections, estimate calculations or the register.
    const [workspace, access, takeoffEnabled, takeoffLaunchActive, consultations, version] = await Promise.all([
      fetchAffaireIntakeWorkspace(projectId), requireAffaireAccess(projectId, "read"), isTakeoffEnabled(tenantId).catch(() => false),
      // The import's plans step launches on its own draft only before the automatic start is active (null: unknown).
      isTakeoffLaunchActive().catch(() => null),
      // What the affaire's column says beside its sections: a failed read leaves it out, never the page.
      affaireConsultations(projectId).catch(() => null), fetchAffaireHubCurrentVersion(projectId).catch(() => null),
    ]).catch(notFoundOrRethrow);
    if (workspace.documents.length > 0) return <><AffaireDocumentsNavigation projectId={projectId}
      documentCount={workspace.documents.filter((document) => !document.isBeingDeleted).length}
      versionNumber={version?.version_number ?? null} estimating={consultations?.estimating ?? false} />
    <AffaireDocumentPage projectId={projectId} projectName={access.project.name} workspace={workspace}
      canManage={Boolean(workspace.canManageDocuments && profile?.tenant_role !== "director")} takeoffEnabled={takeoffEnabled}
      takeoffLaunchActive={takeoffLaunchActive} /></>;
  }

  const query = parseAffaireHubPanelQuery(search);
  const address = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) for (const item of [value ?? []].flat()) address.append(key, item);
  const initialSection = affaireSectionFromLocation(address, "");
  // The versions timeline behind a closed « Chiffrage » is read when the member opens it
  // (/api/affaires/[projectId]/hub/[panel]). The made-up data of a development scenario cannot be read there: its page
  // reads every panel.
  const readsPanel = (panel: AffaireHubPanel) => devHubScenario !== null || affaireSectionShowsPanel(panel, initialSection, affaireOverviewTabFromParam(search.tab));
  // The margin card shows to an expert only (in « Chiffrage »), and costs two reads inside this response.
  const readsMargin = devHubScenario !== null || profile?.ui_mode === "expert";

  const currentVersionPromise = fetchAffaireHubCurrentVersion(projectId);
  // Approval reads can persist a projection. They start from the current version, read behind the same check of the
  // affaire as the core load (fetchAffaireHubProjectOrThrow): a member the page refuses writes nothing. Only the reads
  // chained below depend on that write; the current version is read again after it, never from a memo.
  const approvalDataPromise = currentVersionPromise.then((currentVersion) => {
    const versionId = currentVersion?.id ?? null;
    return Promise.allSettled([
      versionId ? readApprovalSummaryForPage(versionId) : Promise.resolve(null),
      versionId ? readAffaireHubJournal(versionId, query) : Promise.resolve(null),
    ]);
  });

  const afterApproval = approvalDataPromise.then(async () => {
    const currentVersion = await currentVersionPromise;
    return fetchAffaireHubCurrentVersionAfterApproval(projectId, currentVersion?.id ?? null);
  });
  const currentVersionAfterApprovalPromise = afterApproval.then(result => result?.summary ?? null);
  const initialDataPromise = fetchAffaireHubCoreData(projectId, afterApproval);
  const timelinePromise = readsPanel("timeline") ? fetchAffaireHubTimeline(projectId, query.timelinePage) : null;
  const marginAnalysisPromise = readsMargin ? fetchAffaireHubMarginCardData(projectId) : null;
  const takeoffEnabledPromise = isTakeoffEnabled(tenantId);
  const takeoffDataPromise = takeoffEnabledPromise.then(
    (enabled) =>
      enabled
        ? Promise.allSettled([
            // The overview's review step says the list's decisions: read here only when the page opens on the overview;
            // another section leaves them to the overview's own reload, once it is shown.
            initialSection === "overview"
              ? fetchAffaireHubPlansSummaryWithItemDecisions(projectId) : fetchAffaireHubPlansSummary(projectId),
            fetchProjectVersionList(projectId),
          ])
        : null,
    () => null
  );
  // The takeoff's zone for this member (lot 2): read in parallel; its failure leaves the zone saying so, never the page.
  const takeoffZonePromise = devHubScenario ? Promise.resolve(null) : takeoffEnabledPromise.then((enabled) => enabled
    ? getAuthenticatedContext().then((context) => readAffaireTakeoffZone(context, projectId)) : null).catch(() => null);
  const intakeWorkspacePromise = fetchAffaireIntakeWorkspace(projectId);
  const cockpitPreferencesPromise = fetchCockpitCommandPreferences(projectId);
  const supportingDataPromise = currentVersionPromise.then((currentVersion) => {
    const versionId = currentVersion?.id ?? null;
    return Promise.allSettled([
      versionId
        ? fetchDirectionProjectSignals(projectId, versionId)
        : Promise.resolve({ latestJobId: null, alerts: [] }),
      readAffaireHubRegisterPage(projectId, versionId, query),
      fetchAffaireRegisterScopeOptions({ projectId, versionId, check: { before: currentVersion, after: afterApproval } }),
      versionId && currentVersion?.status === "draft" && isEstimateAiDraftEnabled()
        ? fetchVersionZeroDraftSummary({ versionId })
        : Promise.resolve(null),
    ]);
  });
  // TI-768: a resend proposes the interlocutor frozen in the issued copy (its failure, logged, proposes nothing); a
  // draft, the affaire's own, which the hub already holds (undefined: no read).
  const sendRecipientPromise: Promise<string | null | undefined> = devHubScenario ? Promise.resolve(undefined)
    : currentVersionAfterApprovalPromise.then((version) => version && version.status !== "draft"
      ? getAuthenticatedContext().then((context) => readIssuedOfferContactEmail(
        { supabase: context.supabase, tenantId: context.tenantId }, version.id))
      : undefined).catch((error: unknown) => {
        logRecipientReadFailure("affaire_hub_send_recipient", error);
        return null;
      });
  // Readiness needs the authorized version and the completed projection, not the register or the line count.
  const finishLineDataPromise = approvalDataPromise.then(async () => {
    const version = await currentVersionPromise;
    return version ? fetchAffaireHubFinishLineSummary(version.id) : null;
  });

  const [initialDataResult, takeoffEnabledResult, intakeWorkspaceResult,
    cockpitPreferencesResult, supportingDataResult, approvalDataResult,
    currentVersionAfterApprovalResult, finishLineSummaryResult, marginResult, timelineResult] =
    await Promise.allSettled([
      initialDataPromise,
      takeoffEnabledPromise,
      intakeWorkspacePromise,
      cockpitPreferencesPromise,
      supportingDataPromise,
      approvalDataPromise,
      currentVersionAfterApprovalPromise,
      finishLineDataPromise,
      marginAnalysisPromise,
      timelinePromise,
    ]);

  if (initialDataResult.status === "rejected") notFoundOrRethrow(initialDataResult.reason);

  const {
    summary: initialSummary,
    dpgfSourceResult,
  } = initialDataResult.value;
  if (currentVersionAfterApprovalResult.status === "rejected") {
    throw currentVersionAfterApprovalResult.reason;
  }
  const summary = { ...initialSummary, currentVersion: currentVersionAfterApprovalResult.value };
  const currentVersionId = summary.currentVersion?.id ?? null;
  if (supportingDataResult.status === "rejected") {
    throw supportingDataResult.reason;
  }
  if (approvalDataResult.status === "rejected") {
    throw approvalDataResult.reason;
  }
  const [approvalSummaryResult, approvalJournalResult] = approvalDataResult.value;
  // Only the redirect to the login page, when Auth refused the session at the projection.
  if (approvalSummaryResult.status === "rejected") throw approvalSummaryResult.reason;
  const [
    directionSignalsResult,
    registerPageResult,
    registerScopeOptionsResult,
    versionZeroSummaryResult,
  ] = supportingDataResult.value;
  const approvalSummary =
    approvalSummaryResult.status === "fulfilled" ? approvalSummaryResult.value : null;
  const approvalJournal =
    approvalJournalResult.status === "fulfilled" ? approvalJournalResult.value : null;
  const directionSignals =
    directionSignalsResult.status === "fulfilled"
      ? directionSignalsResult.value
      : { latestJobId: null, alerts: [] };
  const viewerRole = profile?.tenant_role ?? null;
  const isReadOnlyReview = viewerRole === "director" || viewerRole === "viewer" ||
    (viewerRole !== "admin" && summary.project.isOwner === false);

  const timeline =
    timelineResult.status === "fulfilled" ? timelineResult.value : null;
  const dpgfSource =
    dpgfSourceResult.status === "fulfilled" ? dpgfSourceResult.value : null;
  const marginAnalysis =
    marginResult.status === "fulfilled" ? marginResult.value : null;
  const takeoffEnabled =
    takeoffEnabledResult.status === "fulfilled" && takeoffEnabledResult.value;

  let plansSummary: Awaited<ReturnType<typeof fetchAffaireHubPlansSummary>> | null =
    null;
  let projectVersions: Awaited<ReturnType<typeof fetchProjectVersionList>> = [];
  const registerPage =
    registerPageResult.status === "fulfilled" ? registerPageResult.value : null;
  const registerScopeOptions =
    registerScopeOptionsResult.status === "fulfilled"
      ? registerScopeOptionsResult.value
      : { lots: [], lines: [] };
  const versionZeroSummary =
    versionZeroSummaryResult.status === "fulfilled"
      ? versionZeroSummaryResult.value
      : null;
  const cockpitPreferences =
    cockpitPreferencesResult.status === "fulfilled"
      ? cockpitPreferencesResult.value
      : [];
  const finishLineSummary =
    currentVersionId && finishLineSummaryResult.status === "fulfilled"
      ? finishLineSummaryResult.value
      : null;
  const registerSummary = registerPage?.summary ?? null;
  const registerTimeline = registerPage?.timeline ?? [];

  const sectionErrors: {
    timeline?: string;
    dpgfSource?: string;
    marginAnalysis?: string;
    plansSummary?: string;
    register?: string;
    dossier?: string;
  } = {};

  if (timelineResult.status === "rejected") {
    sectionErrors.timeline =
      "Historique des versions non chargé. Rechargez la page.";
  }

  if (dpgfSourceResult.status === "rejected") {
    sectionErrors.dpgfSource =
      "DPGF source non chargée. Rechargez la page.";
  }

  if (marginResult.status === "rejected") {
    sectionErrors.marginAnalysis =
      "Impossible de charger l'analyse de marge pour le moment.";
  }
  if (
    registerPageResult.status === "rejected" ||
    registerScopeOptionsResult.status === "rejected"
  ) {
    sectionErrors.register =
      "Impossible de charger le registre affaire pour le moment.";
  }

  const intakeWorkspace: AffaireIntakeWorkspace | null | undefined =
    intakeWorkspaceResult.status === "fulfilled"
      ? intakeWorkspaceResult.value
      : undefined;
  const hasIntakeWorkspaceError = intakeWorkspaceResult.status === "rejected";
  if (intakeWorkspaceResult.status === "rejected") {
    // Said on the page: a dossier that could not be read must never look like an empty one (#1653).
    console.error("Impossible de lire le dossier de l’affaire.", { projectId, cause: intakeWorkspaceResult.reason });
    sectionErrors.dossier = "Vos pièces et votre brief n’ont pas pu être affichés. Rien n’a été modifié.";
  }

  if (takeoffEnabled) {
    const takeoffData = await takeoffDataPromise;
    const [plansSummaryResult, projectVersionsResult] = takeoffData ?? [];

    if (plansSummaryResult?.status === "fulfilled") {
      plansSummary = plansSummaryResult.value;
    } else {
      sectionErrors.plansSummary =
        "Plans et métrés non chargés. Rechargez la page.";
    }

    if (projectVersionsResult?.status === "fulfilled") {
      projectVersions = projectVersionsResult.value;
    }
  }

  let effectiveSummary = summary;
  let effectiveIntakeWorkspace = intakeWorkspace;
  let effectivePlansSummary = plansSummary;
  let effectiveVersionZeroSummary = versionZeroSummary;
  let effectiveRegisterPage = registerPage;
  let effectiveRegisterSummary = registerSummary;
  let effectiveRegisterTimeline = registerTimeline;
  let effectiveRegisterScopeOptions = registerScopeOptions;
  let effectiveApprovalSummary = approvalSummary;
  let effectiveFinishLineSummary = finishLineSummary;
  let effectiveCockpitPreferences = cockpitPreferences;

  if (devHubScenario) {
    const overrides = applyAffaireHubDevScenario({
      scenario: devHubScenario,
      projectId,
      summary,
    });

    effectiveSummary = overrides.summary;
    effectiveIntakeWorkspace = overrides.intakeWorkspace;
    effectivePlansSummary = overrides.plansSummary;
    effectiveVersionZeroSummary = overrides.versionZeroSummary;
    effectiveRegisterSummary = overrides.registerSummary;
    effectiveRegisterPage = buildAffaireHubDevScenarioRegisterPage({
      scenario: devHubScenario,
      versionId: currentVersionId,
      summary: overrides.registerSummary,
      filters: {
        status: query.register.status,
        severity: query.register.severity,
        kind: query.register.kind,
        revalidationRequired: query.register.revalidationRequired,
        blockingOnly: query.register.blockingOnly,
        focusEntryId: query.register.focusEntryId,
      },
    });
    effectiveRegisterTimeline = effectiveRegisterPage.timeline;
    effectiveRegisterScopeOptions = { lots: [], lines: [] };
    effectiveApprovalSummary = overrides.approvalSummary;
    effectiveFinishLineSummary = overrides.finishLineSummary;
    effectiveCockpitPreferences = [];
  }

  const cockpitSuggestions = computeCockpitSuggestions({
    projectId,
    takeoffEnabled,
    isReadOnlyReview,
    plansSummary: effectivePlansSummary,
    registerSummary: effectiveRegisterSummary,
    approvalSummary: effectiveApprovalSummary,
    hasIntakeWorkspaceError,
    intakeWorkspace: effectiveIntakeWorkspace ?? null,
    versionZeroSummary: effectiveVersionZeroSummary,
    currentVersion: effectiveSummary.currentVersion
      ? {
          id: effectiveSummary.currentVersion.id,
          status: effectiveSummary.currentVersion.status,
        }
      : null,
    structureMode: effectiveSummary.structureMode ?? null,
    lineCount: effectiveSummary.lineCount,
    preferences: effectiveCockpitPreferences,
  });

  const takeoffZone = await takeoffZonePromise;

  return (
    <AffaireHub
      summary={effectiveSummary}
      timeline={timeline}
      dpgfSource={dpgfSource}
      marginAnalysis={marginAnalysis}
      approvalSummary={effectiveApprovalSummary}
      approvalJournal={approvalJournal}
      directionSignals={directionSignals}
      isReadOnlyReview={isReadOnlyReview}
      canCreateEstimate={!isReadOnlyReview && canWriteEstimateWorkflows(viewerRole)}
      plansSummary={effectivePlansSummary}
      takeoffEnabled={takeoffEnabled}
      projectVersions={projectVersions.map((version) => ({
        id: version.id,
        versionNumber: version.version_number,
      }))}
      sectionErrors={sectionErrors}
      justCreated={justCreated}
      intakeWorkspace={effectiveIntakeWorkspace}
      registerPage={effectiveRegisterPage}
      registerScopeOptions={effectiveRegisterScopeOptions}
      registerSummary={effectiveRegisterSummary}
      registerTimeline={effectiveRegisterTimeline}
      versionZeroSummary={effectiveVersionZeroSummary}
      finishLineSummary={effectiveFinishLineSummary}
      sendRecipientEmail={await sendRecipientPromise}
      cockpitSuggestions={cockpitSuggestions}
      cockpitPreferences={effectiveCockpitPreferences}
      deferredPanels={AFFAIRE_HUB_PANELS.filter((panel) => !readsPanel(panel))}
      liveDossier={devHubScenario === null}
      viewerProfileId={profile?.id ?? null}
      takeoffZone={takeoffZone}
      takeoffDetails={search.metreDetails === "1"}
      takeoffContent={search.view === "takeoff" && takeoffEnabled ? (
        <Suspense fallback={<p className="text-sm text-muted-foreground" role="status">Chargement des métrés…</p>}>
          <AffaireTakeoffContent projectId={projectId} tenantId={tenantId} profileId={profile?.id ?? null}
            viewerRole={viewerRole} query={search} embedded canPrepareTakeoff={takeoffZone?.canOperate === true} />
        </Suspense>
      ) : null}
    />
  );
}
