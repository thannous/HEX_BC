import { Suspense } from "react";
import { notFound } from "next/navigation";

import { AffaireHub } from "@/components/affaires/AffaireHub";
import { AffaireDocumentPage } from "@/components/affaires/AffaireDocumentPage";
import { getUserContext } from "@/lib/auth/server";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { fetchAffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import { fetchDirectionProjectSignals } from "@/lib/direction/server";
import {
  parseAffaireRegisterCursorSearchParam,
  parseAffaireRegisterFocusSearchParam,
  parseAffaireRegisterKindSearchParam,
  parseAffaireRegisterRevalidationSearchParam,
  parseAffaireRegisterSeveritySearchParam,
  parseAffaireRegisterStatusSearchParam,
} from "@/lib/affaires/register";
import { fetchAffaireRegisterPage } from "@/lib/affaires/register-read-server";
import { fetchAffaireRegisterScopeOptions } from "@/lib/affaires/register-scope-server";
import {
  applyAffaireHubDevScenario,
  buildAffaireHubDevScenarioRegisterPage,
  parseAffaireHubDevScenario,
} from "@/lib/affaires/hub-dev-scenarios";
import {
  fetchAffaireHubFinishLineSummary,
  fetchAffaireHubCurrentVersion,
  fetchAffaireHubCurrentVersionAfterApproval,
  fetchAffaireHubCoreData,
  fetchAffaireHubMarginCardData,
  fetchAffaireHubPlansSummary,
  fetchProjectVersionList,
} from "@/lib/affaires/server";
import {
  APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM,
  APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM,
  parseApprovalDecisionJournalAuthorSearchParam,
  parseApprovalDecisionJournalStatusSearchParam,
} from "@/lib/estimates/approval-decision-journal";
import { listEstimateApprovalDecisionJournal } from "@/lib/estimates/approval-decision-journal-server";
import { readApprovalSummaryForPage } from "@/lib/estimates/approval-summary-page";
import { fetchVersionZeroDraftSummary } from "@/lib/estimates/version-zero-drafts";
import { isEstimateAiDraftEnabled } from "@/lib/estimates/ai-draft-availability";
import { fetchCockpitCommandPreferences } from "@/lib/cockpit/preferences";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { isTakeoffLaunchActive } from "@/lib/takeoff/launch-request-server";
import { readAffaireTakeoffZone } from "@/lib/takeoff/affaire-takeoff-zone-server";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { computeCockpitSuggestions } from "@/lib/cockpit/suggestions";
import { AffaireTakeoffContent } from "./_components/AffaireTakeoffContent";
import { notFoundOrRethrow } from "./_lib/not-found";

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
    const [workspace, access, takeoffEnabled, takeoffLaunchActive] = await Promise.all([
      fetchAffaireIntakeWorkspace(projectId), requireAffaireAccess(projectId, "read"), isTakeoffEnabled(tenantId).catch(() => false),
      // The import's plans step launches on its own draft only before the automatic start is active (null: unknown).
      isTakeoffLaunchActive().catch(() => null),
    ]).catch(notFoundOrRethrow);
    if (workspace.documents.length > 0) return <AffaireDocumentPage projectId={projectId} projectName={access.project.name} workspace={workspace}
      canManage={Boolean(workspace.canManageDocuments && profile?.tenant_role !== "director")} takeoffEnabled={takeoffEnabled}
      takeoffLaunchActive={takeoffLaunchActive} />;
  }

  const timelinePageRaw =
    typeof search.timelinePage === "string"
      ? Number.parseInt(search.timelinePage, 10)
      : undefined;
  const timelinePage =
    typeof timelinePageRaw === "number" &&
    Number.isInteger(timelinePageRaw) &&
    timelinePageRaw > 0
      ? timelinePageRaw
      : undefined;
  const approvalJournalAuthor = parseApprovalDecisionJournalAuthorSearchParam(
    search[APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM]
  );
  const approvalJournalDecision = parseApprovalDecisionJournalStatusSearchParam(
    search[APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM]
  );
  const registerStatus = parseAffaireRegisterStatusSearchParam(search.registerStatus);
  const registerSeverity = parseAffaireRegisterSeveritySearchParam(
    search.registerSeverity
  );
  const registerKind = parseAffaireRegisterKindSearchParam(search.registerKind);
  const registerRevalidationRequired = parseAffaireRegisterRevalidationSearchParam(
    search.registerRevalidation
  );
  const registerCursor = parseAffaireRegisterCursorSearchParam(search.registerCursor);
  const registerBlockingOnly = search.registerBlocking === "1";
  const registerFocusEntryId = parseAffaireRegisterFocusSearchParam(
    search.registerFocus
  );

  const initialDataPromise = fetchAffaireHubCoreData(projectId, timelinePage);
  const marginAnalysisPromise = fetchAffaireHubMarginCardData(projectId);
  const takeoffEnabledPromise = isTakeoffEnabled(tenantId);
  const takeoffDataPromise = takeoffEnabledPromise.then(
    (enabled) =>
      enabled
        ? Promise.allSettled([
            fetchAffaireHubPlansSummary(projectId),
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
  const supportingDataPromise = fetchAffaireHubCurrentVersion(projectId).then((currentVersion) => {
    const versionId = currentVersion?.id ?? null;
    return Promise.allSettled([
      versionId
        ? fetchDirectionProjectSignals(projectId, versionId)
        : Promise.resolve({ latestJobId: null, alerts: [] }),
      fetchAffaireRegisterPage({
        projectId, versionId, status: registerStatus, severity: registerSeverity,
        kind: registerKind, revalidationRequired: registerRevalidationRequired, blockingOnly: registerBlockingOnly,
        cursor: registerCursor, focusEntryId: registerFocusEntryId,
      }),
      fetchAffaireRegisterScopeOptions({ projectId, versionId }),
      versionId && currentVersion?.status === "draft" && isEstimateAiDraftEnabled()
        ? fetchVersionZeroDraftSummary({ versionId })
        : Promise.resolve(null),
    ]);
  });
  // Approval reads can persist a projection: keep them after the successful core
  // load. Independent margin analysis must not extend this write dependency.
  const approvalDataPromise = initialDataPromise.then(({ summary }) => {
    const versionId = summary.currentVersion?.id ?? null;
    return Promise.allSettled([
      versionId ? readApprovalSummaryForPage(versionId) : Promise.resolve(null),
      versionId
        ? listEstimateApprovalDecisionJournal({
            versionId, actorUserId: approvalJournalAuthor, decision: approvalJournalDecision,
          })
        : Promise.resolve(null),
    ]);
  });

  const currentVersionAfterApprovalPromise = approvalDataPromise.then(async () => {
    const { summary } = await initialDataPromise;
    return fetchAffaireHubCurrentVersionAfterApproval(projectId, summary.currentVersion?.id ?? null);
  });
  // Finish-line readiness only needs approvalDataPromise to have settled its projection; run
  // it concurrently with currentVersionAfterApprovalPromise instead of chaining after it.
  const finishLineDataPromise = approvalDataPromise.then(async () => {
    const { summary } = await initialDataPromise;
    return summary.currentVersion ? fetchAffaireHubFinishLineSummary(summary.currentVersion.id) : null;
  });

  const [initialDataResult, takeoffEnabledResult, intakeWorkspaceResult,
    cockpitPreferencesResult, supportingDataResult, approvalDataResult,
    currentVersionAfterApprovalResult, finishLineSummaryResult, marginResult] =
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
    ]);

  if (initialDataResult.status === "rejected") notFoundOrRethrow(initialDataResult.reason);

  const {
    summary: initialSummary,
    timelineResult,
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
  const isReadOnlyReview = viewerRole === "director";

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
  } = {};

  if (timelineResult.status === "rejected") {
    sectionErrors.timeline =
      "Impossible de charger la timeline des versions pour le moment.";
  }

  if (dpgfSourceResult.status === "rejected") {
    sectionErrors.dpgfSource =
      "Impossible de charger la section Source DPGF pour le moment.";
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

  const intakeWorkspace: AffaireIntakeWorkspace | null =
    intakeWorkspaceResult.status === "fulfilled"
      ? intakeWorkspaceResult.value
      : null;
  const hasIntakeWorkspaceError = intakeWorkspaceResult.status === "rejected";

  if (takeoffEnabled) {
    const takeoffData = await takeoffDataPromise;
    const [plansSummaryResult, projectVersionsResult] = takeoffData ?? [];

    if (plansSummaryResult?.status === "fulfilled") {
      plansSummary = plansSummaryResult.value;
    } else {
      sectionErrors.plansSummary =
        "Impossible de charger le résumé plans & métrés pour le moment.";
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
        status: registerStatus,
        severity: registerSeverity,
        kind: registerKind,
        revalidationRequired: registerRevalidationRequired,
        blockingOnly: registerBlockingOnly,
        focusEntryId: registerFocusEntryId,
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
    intakeWorkspace: effectiveIntakeWorkspace,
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
  // Former launch links (`/takeoff?launch=1`, an old bookmark) open the options of the takeoff's zone: opening launches nothing.
  const takeoffOptionsPlanSetId = typeof search.launchPlanSet === "string" && /^[0-9a-f-]{36}$/i.test(search.launchPlanSet)
    ? search.launchPlanSet.toLowerCase() : null;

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
      cockpitSuggestions={cockpitSuggestions}
      cockpitPreferences={effectiveCockpitPreferences}
      liveDossier={devHubScenario === null}
      viewerProfileId={profile?.id ?? null}
      takeoffZone={takeoffZone}
      takeoffDetails={search.metreDetails === "1"}
      takeoffContent={search.view === "takeoff" && takeoffEnabled ? (
        <Suspense fallback={<p className="text-sm text-muted-foreground" role="status">Chargement des métrés…</p>}>
          <AffaireTakeoffContent projectId={projectId} tenantId={tenantId} profileId={profile?.id ?? null}
            viewerRole={viewerRole} query={search} embedded />
        </Suspense>
      ) : null}
      takeoffOptionsRequested={search.metreOptions === "1"}
      takeoffOptionsPlanSetId={takeoffOptionsPlanSetId}
    />
  );
}
