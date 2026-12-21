"use client";

import { DecisionGuidance } from "./BriefDecisions";
import { DirectChoices, type DirectSelection } from "@/components/takeoff/direct-choices";
import { DirectHubNavigation } from "./DirectNavigation";
import { deadlineForInput } from "@/lib/affaires/submission-deadline";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useActionFeedback, useFeedbackRouter as useRouter } from "@/components/navigation/NavigationFeedback";
import { Activity, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EstimateApprovalActions } from "@/components/estimates/EstimateApprovalActions";
import { PlanDossierSyncNotice } from "@/components/takeoff/PlanDossierSyncNotice";
import { TakeoffZoneShown } from "@/components/takeoff/takeoff-zone-shown";
import { EstimateApprovalDecisionJournalCard } from "@/components/estimates/EstimateApprovalDecisionJournalCard";
import { EstimateApprovalSummaryCard } from "@/components/estimates/EstimateApprovalSummaryCard";
import {
  createEstimateVariant,
  duplicateEstimateVersion,
} from "@/lib/estimates/version-variant-client";
import type { VersionZeroDraftSummary } from "@/lib/estimates/editor-read-contracts";
import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";
import { useUiMode } from "@/hooks/useUiMode";
import type {
  AffaireHubDpgfSourceResult,
  AffaireHubFinishLineSummaryResult,
  AffaireHubMarginCardData,
  AffaireHubSummaryResult,
  AffaireHubTimelineResult,
} from "@/lib/affaires/server";
import type { EstimateApprovalDecisionJournal } from "@/lib/estimates/approval-decision-journal";
import type { EstimateApprovalSummary } from "@/lib/estimates/approval-types";
import type { ConfirmUnifiedImportFlowResult } from "@/lib/affaires/import-flow-results";

import { useToast } from "@/components/feedback/toast-provider";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import type { IntakeDpgfCandidate } from "./unified-import-flow/types";
import type {
  AffaireRegisterPageResult,
  AffaireRegisterScopeOptions,
  AffaireRegisterSummary,
  AffaireRegisterTimelineEvent,
} from "@/lib/affaires/register";
import { AffaireRegisterCard } from "./AffaireRegisterCard";
import { AffaireSubmissionSummary } from "./AffaireSubmissionSummary";
import { AffaireFlowHierarchyPanel } from "./AffaireFlowHierarchyPanel";
import { AffaireEmptyDossierStep } from "./AffaireEmptyDossierStep";
import { FolderInput } from "./useAffairePieceSources";
import { offerDraft } from "@/lib/affaires/dce-offer-references";
import { DceWorkspace, type DceInput } from "./DceWorkspace";
import { affaireManualEstimateHref } from "./useAffairePieceSources";
import { BriefDraftCard } from "./BriefDraftCard";
import { useBriefSectionReview } from "./useBriefSectionReview";
import { DRIVE_OAUTH_OUTCOMES } from "@/lib/affaires/google-drive/contracts";
import { IntakeWorkspace } from "./IntakeWorkspace";
import { AffaireTakeoffZone } from "./AffaireTakeoffZone";
import { MarginAnalysisWidget } from "./MarginAnalysisWidget";
import { AffaireHubHeader } from "./AffaireHubHeader";
import { customerContactName } from "@/lib/customers/contracts";
import { dossierDeadline, overviewEstimateAction, overviewStatus } from "./AffaireOverview.model";
import { AffaireDirectionAlertsLine } from "./AffaireDirectionAlerts";
import { toSiteContactDrafts } from "./AffaireProjectDetailsCard";
import { PlansMetresCard } from "./PlansMetresCard";
import {
  shouldRenderPlansSection,
} from "./affaire-workflow";
import { AffaireCreatedOnboardingBanner } from "./AffaireCreatedOnboardingBanner";
import { AffaireHubActionBar, AffaireHubFirstVersionActionBar } from "./AffaireHubActionBar";
import { DpgfSourceCard, FinancialSummaryCard, VersionTimelineCard } from "./AffaireHubSections";
import { affaireEstimateSectionHasInk } from "./affaire-hub-ink";
import { getAffaireDossierState, isAffaireIntakeDocumentAwaitingLaunch } from "@/lib/affaires/intake";
import { AFFAIRE_TAKEOFF_ZONE_ID, affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import type { AffaireTakeoffZoneData } from "@/lib/takeoff/affaire-takeoff-zone";
import type { CockpitCommandPreference, CockpitIntent, CockpitSuggestion } from "@/lib/cockpit/suggestions";
import { sortCockpitSuggestions } from "@/lib/cockpit/suggestions";
import type { CockpitSurfaceId } from "@/lib/cockpit/suggestions";
import { CockpitDecisionSuggestionCard } from "@/components/cockpit/CockpitDecisionSuggestionCard";
import { CockpitCommandBar } from "@/components/cockpit/CockpitCommandBar";
import { CockpitCommandPreview } from "@/components/cockpit/CockpitCommandPreview";
import {
  setCockpitSuggestions,
  clearCockpitSuggestions,
} from "@/lib/stores/cockpit-suggestions-store";
import {
  recordCockpitCommandAction,
  updateCockpitCommandPreferenceAction,
} from "@/app/dashboard/affaires/_actions/cockpit";
import {
  COCKPIT_EXECUTE_ACTION_EVENT,
  dispatchCockpitOpenSurface,
  type CockpitExecuteActionEventDetail,
} from "@/lib/cockpit/events";
import { XIcon } from "lucide-react";

import { IntakeAnalysisLaunch } from "./IntakeAnalysisLaunch";
import { AffaireDossierOverview, EmbeddedDocumentDesk, canShowSharedDesk } from "./AffaireDossierOverview";
import { AffaireWorkbench, affaireSectionFromLocation, type AffaireWorkbenchSection } from "./AffaireWorkbench";
import { buildAffaireJourney } from "./AffaireJourneyPanel.model";
import { IntakeUploadFeedback, useIntakeUploadFeedback } from "./IntakeUploadFeedback";
import { useAffaireDossier } from "./useAffaireDossier";
import { addressOpensDocuments, useAffaireDocumentsDrawer } from "./useAffaireDocumentsDrawer";
import { useHubCockpitSuggestions, type HubCockpitInput } from "./useHubCockpitSuggestions";
import "./AffaireWorkbench.css";
import {
  affairePageNavigation, rememberAffaireCriticalCount, throughPreparationExit, useRememberedAffaireCriticalCount,
} from "./affaire-page-navigation";
import { usePageNavigation } from "@/components/shell/page-navigation";
import { usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import { affairePurchasingHref, affaireShowsTakeoff } from "@/lib/affaires/sections";
import { type AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";
import {
  AFFAIRE_WORKBENCH_SECTION_IDS, affaireOverviewTabFromParam, affaireSectionShowsPanel, type AffaireHubPanel, type AffaireOverviewTab,
} from "@/lib/affaires/hub-panels";
import { markRouterEntry, writeRouterHistory } from "@/lib/navigation/router-history";
import { AffaireHubPanelPending, useAffaireHubPanel } from "./AffaireHubPanelRead";

export { DpgfSourceCard, getEstimateMarginSettingsHref } from "./AffaireHubSections";


const AffaireDocumentsDrawer = dynamic(
  () => import("./AffaireDocumentsDrawer").then((module) => module.AffaireDocumentsDrawer),
  { ssr: false },
);

const AffaireOverview = dynamic(() => import("./AffaireOverview").then((module) => module.AffaireOverview));

const UnifiedImportFlow = dynamic(
  () => import("./UnifiedImportFlow").then((module) => module.UnifiedImportFlow),
  {
    ssr: false,
    loading: () => (
      <Card role="status" className="p-8 text-sm text-muted-foreground">
        Chargement de l’import…
      </Card>
    ),
  }
);

type AffaireHubProps = {
  summary: AffaireHubSummaryResult;
  timeline: AffaireHubTimelineResult | null;
  dpgfSource: AffaireHubDpgfSourceResult;
  marginAnalysis?: AffaireHubMarginCardData;
  approvalSummary?: EstimateApprovalSummary | null;
  approvalJournal?: EstimateApprovalDecisionJournal | null;
  directionSignals?: {
    latestJobId: string | null;
    alerts: DirectionSyntheticAlert[];
  };
  isReadOnlyReview?: boolean;
  /** The member may create an estimate (admins and estimators, canWriteEstimateWorkflows). */
  canCreateEstimate?: boolean;
  plansSummary?: AffaireHubPlansSummaryData | null;
  takeoffEnabled?: boolean;
  projectVersions?: Array<{
    id: string;
    versionNumber: number;
  }>;
  sectionErrors?: {
    timeline?: string;
    dpgfSource?: string;
    marginAnalysis?: string;
    plansSummary?: string;
    register?: string;
  };
  justCreated?: boolean;
  intakeWorkspace?: AffaireIntakeWorkspace | null;
  registerPage?: AffaireRegisterPageResult | null;
  registerScopeOptions?: AffaireRegisterScopeOptions;
  registerSummary?: AffaireRegisterSummary | null;
  registerTimeline?: AffaireRegisterTimelineEvent[];
  versionZeroSummary?: VersionZeroDraftSummary | null;
  finishLineSummary?: AffaireHubFinishLineSummaryResult | null;
  /**
   * TI-768: for a resend, the recipient « Préparer l'envoi » proposes, as the page read it: the interlocutor frozen in the
   * issued copy, or none. Left out, a draft proposes the affaire's interlocutor and a resend none.
   */
  sendRecipientEmail?: string | null;
  cockpitSuggestions?: CockpitSuggestion[];
  // What the server computed the suggestions with, so that the hub computes them again over a read of
  // the dossier (TI-722).
  cockpitPreferences?: CockpitCommandPreference[];
  // False for a page of made-up data (development scenarios): the dossier is not read.
  liveDossier?: boolean;
  /** Kept for the page's callers; the hub no longer keys anything per member in the browser. */
  viewerProfileId?: string | null;
  /** The takeoff's zone as the server read it for this member; null when that read failed. */
  takeoffZone?: AffaireTakeoffZoneData | null;
  takeoffContent?: ReactNode;
  takeoffDetails?: boolean;
  /** Panels the first response left out: each is read when a section shows it (`useAffaireHubPanel`). */
  deferredPanels?: readonly AffaireHubPanel[];
};

export function shouldShowAffaireCreatedOnboardingBanner(input: {
  showOnboardingBanner: boolean;
  intakeWorkspace: Pick<AffaireIntakeWorkspace, "documents"> | null | undefined;
  dpgfSource: AffaireHubDpgfSourceResult;
}) {
  return (
    input.showOnboardingBanner &&
    (input.intakeWorkspace?.documents?.length ?? 0) === 0 &&
    !input.dpgfSource
  );
}

/**
 * Démarrage du hub : ni document, ni brief, ni DPGF lié, ni ligne dans l'affaire.
 * Une V2 vierge après une V1 chiffrée garde le hub complet, V1 comprise.
 */
export function isAffaireFreshStartState(input: {
  intakeWorkspace: Pick<AffaireIntakeWorkspace, "documents" | "briefDraft"> | null | undefined;
  dpgfSource: AffaireHubDpgfSourceResult;
  affaireHasLines: boolean;
}) {
  return (
    (input.intakeWorkspace?.documents?.length ?? 0) === 0 &&
    !input.intakeWorkspace?.briefDraft &&
    !input.dpgfSource &&
    !input.affaireHasLines
  );
}

// Prevent duplicate "created" toast when React remounts in development Strict Mode.
const shownCreatedToastProjectIds = new Set<string>();

function applyCockpitPreferenceUpdate(
  suggestions: CockpitSuggestion[],
  input: {
    actionId: string;
    isHidden?: boolean;
    isPinned?: boolean;
  },
) {
  return sortCockpitSuggestions(
    suggestions.map((suggestion) =>
      suggestion.actionId === input.actionId
        ? {
            ...suggestion,
            ...(typeof input.isHidden === "boolean"
              ? { isHidden: input.isHidden }
              : {}),
            ...(typeof input.isPinned === "boolean"
              ? { isPinned: input.isPinned }
              : {}),
          }
        : suggestion,
    ),
  );
}

function getCockpitPreferenceSnapshot(
  suggestions: CockpitSuggestion[],
  actionId: string,
): { isHidden: boolean; isPinned: boolean } | null {
  const suggestion = suggestions.find((candidate) => candidate.actionId === actionId);
  if (!suggestion) {
    return null;
  }

  return {
    isHidden: suggestion.isHidden,
    isPinned: suggestion.isPinned,
  };
}

function isSameCockpitPreference(
  left: { isHidden: boolean; isPinned: boolean } | null,
  right: { isHidden: boolean; isPinned: boolean } | null,
) {
  if (!left || !right) {
    return left === right;
  }

  return left.isHidden === right.isHidden && left.isPinned === right.isPinned;
}

function findCockpitIntent(
  suggestions: CockpitSuggestion[],
  intent: CockpitIntent,
) {
  return suggestions.find((suggestion) => !suggestion.isHidden && suggestion.intent === intent) ?? null;
}

function findCockpitAction(
  suggestions: CockpitSuggestion[],
  actionId: string,
) {
  return suggestions.find(
    (suggestion) => !suggestion.isHidden && suggestion.actionId === actionId,
  ) ?? null;
}

export function getAffaireHubDominantIntent(suggestions: CockpitSuggestion[]) {
  if (findCockpitIntent(suggestions, "review_intake")) {
    return "review_intake" as const;
  }

  if (findCockpitAction(suggestions, "review-revalidation")) {
    return "list_hypotheses" as const;
  }

  if (findCockpitIntent(suggestions, "add_missing_pieces")) {
    return "add_missing_pieces" as const;
  }

  if (findCockpitIntent(suggestions, "confirm_brief")) {
    return "confirm_brief" as const;
  }

  if (findCockpitIntent(suggestions, "continue_hybrid")) {
    return "continue_hybrid" as const;
  }

  if (findCockpitIntent(suggestions, "analyze_plans")) {
    return "analyze_plans" as const;
  }

  if (findCockpitIntent(suggestions, "generate_structure")) {
    return "generate_structure" as const;
  }

  if (findCockpitAction(suggestions, "list-clarifications")) {
    return "list_hypotheses" as const;
  }

  return null;
}

export function filterAffaireHubCommandBarSuggestions(
  suggestions: CockpitSuggestion[],
  dominantIntent: CockpitIntent | null,
) {
  if (!dominantIntent) {
    return suggestions;
  }

  const suppressedIntentsByDominant: Partial<Record<CockpitIntent, CockpitIntent[]>> = {
    review_intake: [
      "add_missing_pieces",
      "confirm_brief",
      "continue_hybrid",
      "generate_structure",
      "analyze_plans",
    ],
    add_missing_pieces: ["confirm_brief", "continue_hybrid", "generate_structure", "analyze_plans"],
    confirm_brief: ["continue_hybrid", "generate_structure", "analyze_plans"],
    continue_hybrid: ["generate_structure", "analyze_plans"],
    generate_structure: ["continue_hybrid", "analyze_plans"],
    analyze_plans: ["continue_hybrid", "generate_structure"],
    list_hypotheses: [
      "add_missing_pieces",
      "confirm_brief",
      "continue_hybrid",
      "generate_structure",
      "analyze_plans",
      "prepare_validation",
    ],
  };
  const suppressedIntents = new Set(suppressedIntentsByDominant[dominantIntent] ?? []);
  const hasRegisterDominantAction =
    dominantIntent === "list_hypotheses" &&
    (findCockpitAction(suggestions, "review-revalidation") ||
      findCockpitAction(suggestions, "list-clarifications"));

  return suggestions.filter((suggestion) => {
    if (suggestion.intent === dominantIntent) {
      return false;
    }

    if (suggestion.intent === "add_files") {
      return false;
    }

    if (suppressedIntents.has(suggestion.intent)) {
      return false;
    }

    if (hasRegisterDominantAction && suggestion.intent === "list_hypotheses") {
      return false;
    }

    return true;
  });
}

export function getAffaireHubIntakeWorkspacePresentation(input: {
  dominantIntent: CockpitIntent | null;
}) {
  return {
    hideAddFilesAction: input.dominantIntent === "add_missing_pieces",
    hideMissingPiecesAction: input.dominantIntent === "add_missing_pieces",
  };
}

function isReadyLinkedDpgfSource(
  dpgfSource: AffaireHubDpgfSourceResult,
) {
  return Boolean(
    dpgfSource &&
      dpgfSource.importStatus === "completed" &&
      (dpgfSource.mappingStatus === null ||
        dpgfSource.mappingStatus === "validated" ||
        dpgfSource.mappingStatus === "applied") &&
      dpgfSource.mappedRowCount > 0,
  );
}

export function shouldPreferLinkedDpgfImportAction(input: {
  summary: AffaireHubSummaryResult;
  dpgfSource: AffaireHubDpgfSourceResult;
}) {
  return Boolean(
    input.summary.currentVersion?.status === "draft" &&
      input.summary.lineCount === 0 &&
      (input.summary.structureMode?.mode === "not_started" ||
        input.summary.structureMode == null) &&
      isReadyLinkedDpgfSource(input.dpgfSource),
  );
}

export function filterAffaireHubCommandBarSuggestionsForLinkedDpgf(
  suggestions: CockpitSuggestion[],
  preferLinkedDpgfImportAction: boolean,
) {
  if (!preferLinkedDpgfImportAction) {
    return suggestions;
  }

  return suggestions.filter(
    (suggestion) =>
      suggestion.intent !== "generate_structure" &&
      suggestion.intent !== "continue_hybrid" &&
      suggestion.intent !== "analyze_plans",
  );
}

export function getAffaireHubHiddenPilotageExceptionIds(input: {
  dominantIntent: CockpitIntent | null;
  hasDominantClarificationSuggestion: boolean;
  hasDominantRevalidationSuggestion: boolean;
}) {
  if (input.dominantIntent === "review_intake") {
    return ["intake-review"];
  }
  if (input.dominantIntent === "add_missing_pieces") {
    return ["missing-pieces"];
  }
  if (input.dominantIntent === "confirm_brief") {
    return ["brief-confirm"];
  }
  if (
    input.dominantIntent === "continue_hybrid" ||
    input.dominantIntent === "analyze_plans"
  ) {
    return ["takeoff-launch"];
  }
  if (input.dominantIntent === "list_hypotheses") {
    if (input.hasDominantClarificationSuggestion) {
      return ["register-clarify", "register-open", "takeoff-launch"];
    }
    if (input.hasDominantRevalidationSuggestion) {
      return ["register-revalidation", "register-open", "takeoff-launch"];
    }
  }

  return [];
}

export function shouldHideAffaireHubTakeoffLaunchAction(input: {
  dominantIntent: CockpitIntent | null;
  hasDominantClarificationSuggestion: boolean;
  hasDominantRevalidationSuggestion: boolean;
}) {
  return (
    input.dominantIntent === "continue_hybrid" ||
    input.dominantIntent === "analyze_plans" ||
    input.hasDominantClarificationSuggestion ||
    input.hasDominantRevalidationSuggestion
  );
}

export function AffaireHub({
  viewerProfileId,
  summary,
  timeline,
  dpgfSource,
  marginAnalysis,
  approvalSummary,
  approvalJournal,
  directionSignals,
  isReadOnlyReview = false,
  canCreateEstimate = false,
  plansSummary: serverPlansSummary,
  takeoffEnabled = false,
  projectVersions = [],
  sectionErrors,
  justCreated,
  intakeWorkspace: serverIntakeWorkspace,
  registerPage,
  registerScopeOptions,
  registerSummary,
  registerTimeline,
  versionZeroSummary,
  finishLineSummary,
  sendRecipientEmail,
  cockpitSuggestions: serverCockpitSuggestions,
  cockpitPreferences,
  liveDossier = true,
  takeoffZone = null,
  takeoffContent,
  takeoffDetails = false,
  deferredPanels = [],
}: AffaireHubProps) {
  const router = useRouter();
  const documentSearchParams = useSearchParams();
  // The dossier and its plans change on their own while documents are added or analysed: reads keep
  // them current without refreshing the router, which would hold back what saves bring (TI-722).
  // The rest of the page, such as the suggestions computed on the server, follows the next save or
  // navigation.
  const dossier = useAffaireDossier(summary.project.id, { workspace: serverIntakeWorkspace, plansSummary: serverPlansSummary }, { plans: takeoffEnabled, live: liveDossier });
  const intakeWorkspace = dossier.workspace;
  const briefDraft = intakeWorkspace?.briefDraft ?? null;
  const briefReview = useBriefSectionReview(viewerProfileId, summary.project.id, briefDraft, intakeWorkspace?.documents, summary.project.lotName);
  const dceInput = useRef<DceInput>(null);
  const plansSummary = dossier.plansSummary;
  const plansError = dossier.plansFromRead ? undefined : sectionErrors?.plansSummary;
  // Over a read, the suggestions follow the dossier on screen, computed as the server does.
  // The fiche's values as the server answered them: a new object only when they change, so that a render of the hub
  // while the fiche is edited does not throw away what is being typed (its contacts included).
  const projectDetailsValues = useMemo(() => ({
    projectName: summary.project.name,
    clientName: summary.project.clientName ?? "",
    projectType: summary.project.projectType,
    lotName: summary.project.lotName ?? "",
    deadline: deadlineForInput(summary.project.submissionDeadlineAt),
    siteAddress: summary.project.siteAddress ?? "",
    siteContacts: toSiteContactDrafts(summary.project.siteContacts),
    reference: summary.project.reference ?? "",
    estimateReference: summary.project.estimateReference,
    // TI-768: the fiche client and the interlocutor of the offers.
    customerId: summary.project.customerId ?? null,
    customerContactId: summary.project.customerContactId ?? null,
    customerContact: summary.project.customerContact ?? null,
  }), [summary.project]);

  const cockpitInput = useMemo<HubCockpitInput>(() => ({
    projectId: summary.project.id, takeoffEnabled, isReadOnlyReview, plansSummary, registerSummary: registerSummary ?? null,
    approvalSummary: approvalSummary ?? null, hasIntakeWorkspaceError: false, intakeWorkspace: intakeWorkspace ?? null,
    versionZeroSummary: versionZeroSummary ?? null,
    currentVersion: summary.currentVersion ? { id: summary.currentVersion.id, status: summary.currentVersion.status } : null,
    structureMode: summary.structureMode ?? null, lineCount: summary.lineCount,
  }), [approvalSummary, intakeWorkspace, isReadOnlyReview, plansSummary, registerSummary, summary.currentVersion,
    summary.lineCount, summary.project.id, summary.structureMode, takeoffEnabled, versionZeroSummary]);
  const cockpit = useHubCockpitSuggestions({
    serverSuggestions: serverCockpitSuggestions, fromRead: dossier.fromRead, input: cockpitInput, preferences: cockpitPreferences,
  });
  const cockpitSuggestions = cockpit.suggestions;
  const noteCockpitPreference = cockpit.notePreference;
  const uploadFeedback = useIntakeUploadFeedback(summary.project.id, intakeWorkspace?.documents, dossier.reload,
    (intakeWorkspace?.pendingUploadIds?.length ?? 0) > 0);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [showImportFlow, setShowImportFlow] = useState(false);
  // Buttons inside the hub can switch panels without a link or a page unload.
  const notesExit = useRef<((navigate: () => void) => Promise<void>) | null>(null);
  const registerNotesExit = useCallback((exit: typeof notesExit.current) => {
    notesExit.current = exit;
  }, []);
  const openImportFlow = () => throughPreparationExit(notesExit.current, () => setShowImportFlow(true));
  const [activeSection, setActiveSection] = useState<AffaireWorkbenchSection>(() => affaireSectionFromLocation(new URLSearchParams(documentSearchParams.toString()), ""));
  const documents = useAffaireDocumentsDrawer({ scope: `${documentSearchParams.get("intakeDocument") ?? ""}:${documentSearchParams.get("intakeFilter") ?? ""}`,
    onBriefReturn: () => { setDetailsOpen(true); setActiveSection("dossier"); } });
  const { openDocuments, addDocuments } = documents;
  const [takeoffZoneFocusRequest, setTakeoffZoneFocusRequest] = useState(0);
  const [tracking, setTracking] = useState(false);
  const [selection, rememberSelection] = useState<DirectSelection>();
  const directChoices = useMemo(() => ({ selection, rememberSelection }), [selection]);
  // The overview's tab, in the address (`tab`) so that it can be shared and survives a reload.
  const [overviewTab, setOverviewTab] = useState(() => affaireOverviewTabFromParam(documentSearchParams.get("tab")));
  const selectOverviewTab = useCallback((tab: AffaireOverviewTab) => throughPreparationExit(notesExit.current, () => {
    setOverviewTab(tab);
    const url = new URL(window.location.href);
    if (tab === "avancement") url.searchParams.delete("tab"); else url.searchParams.set("tab", tab);
    if (url.href !== window.location.href) writeRouterHistory("replace", url);
  }), []);
  const [journeyRequested, setJourneyRequested] = useState(activeSection === "overview" || activeSection === "submission");
  useEffect(() => {
    if (activeSection === "overview" || activeSection === "submission") setJourneyRequested(true);
  }, [activeSection]);
  // The route tree the router wrote for the hub, for the entries it has not written (router-history.ts).
  useEffect(() => { markRouterEntry(); }, [documentSearchParams]);
  const selectSection = useCallback((section: AffaireWorkbenchSection) => throughPreparationExit(notesExit.current, () => {
    setActiveSection(section);
    setDetailsOpen(false);
    setTakeoffZoneFocusRequest(0);
    const url = new URL(window.location.href);
    url.searchParams.set("view", section);
    for (const key of ["intakeDocument", "intakeFilter", "briefBlock", "briefEntry", "metreOptions", "metreEtape", "launchPlanSet", "metreDetails", "tab"]) {
      url.searchParams.delete(key);
    }
    url.hash = "";
    setShowImportFlow(false);
    writeRouterHistory("push", url);
  }), []);
  const takeoffTabRequested = documentSearchParams.get("view") === "takeoff";
  const preparationExit = useRef<((navigate: () => void) => Promise<void>) | null>(null);
  const importExit = useRef<typeof preparationExit.current>(null);
  const registerImportExit = useCallback((exit: typeof importExit.current) => {
    importExit.current = exit;
  }, []);
  const registerPreparationExit = useCallback((exit: typeof preparationExit.current) => {
    preparationExit.current = exit;
  }, []);
  // The affaire's sections, in the shell's sidebar where it shows and in the page's own rail elsewhere: one list, and
  // the unsaved takeoff preparation may hold back any switch, a section's or the purchasing page's.
  const selectGuardedSection = useCallback((section: AffaireWorkbenchSection) => {
    throughPreparationExit(importExit.current ?? preparationExit.current, () => selectSection(section));
  }, [selectSection]);
  // The alerts line of the other sections opens the overview on its alerts; each opening is a new request.
  const [alertsFocusRequest, setAlertsFocusRequest] = useState(0);
  const openDirectionAlerts = useCallback(() => throughPreparationExit(importExit.current ?? preparationExit.current, () => {
    selectSection("overview");
    setAlertsFocusRequest((request) => request + 1);
  }), [selectSection]);
  const projectId = summary.project.id;
  const estimating = canCreateEstimate && !summary.acceptedVersion && summary.currentVersion?.status === "draft" &&
    summary.currentVersion.calcEngineVersion != null && usesSaleCoefficients(summary.currentVersion.calcEngineVersion);
  const openPurchasing = useCallback(() => {
    const leave = importExit.current ?? preparationExit.current ?? notesExit.current;
    if (!leave) return false;
    void leave(() => router.push(affairePurchasingHref(projectId, estimating)));
  }, [router, projectId, estimating]);
  // The affaire's other pages show the count the hub last read; while the hub has not read it, it shows that one too.
  const rememberedCriticalCount = useRememberedAffaireCriticalCount(projectId);
  const knownCriticalCount = registerSummary ? registerSummary.criticalOpenCount : undefined;
  const criticalOpenCount = knownCriticalCount ?? rememberedCriticalCount;
  useEffect(() => {
    if (knownCriticalCount !== undefined) rememberAffaireCriticalCount(projectId, knownCriticalCount);
  }, [knownCriticalCount, projectId]);
  // The dossier's pieces, as the hub already holds them: the affaire's column counts them beside « Dossier ».
  const affaireDocumentCount = intakeWorkspace?.documents.filter((document) => !document.isBeingDeleted).length;
  // The pieces the brief's confirmation waits for, named in the takeoff's preparation before the gesture it refuses: the
  // database's own rule, which still counts a piece whose deletion has not finished.
  const waitingPieceNames = useMemo(() => (intakeWorkspace?.documents ?? [])
    .filter(isAffaireIntakeDocumentAwaitingLaunch)
    .map((document) => document.fileName ?? "Pièce sans nom"), [intakeWorkspace?.documents]);
  const showTakeoffSection = affaireShowsTakeoff({ takeoffEnabled, readOnlyReview: isReadOnlyReview, active: activeSection });
  const affaireNavigation = useMemo(() => affairePageNavigation({
    estimating,
    route: { projectId, onHub: true, current: activeSection, currentIsPage: true }, showTakeoff: showTakeoffSection,
    criticalCount: criticalOpenCount, documentCount: affaireDocumentCount, versionNumber: summary.currentVersion?.versionNumber ?? null,
    onSelect: selectGuardedSection, onPurchasing: openPurchasing,
  }), [activeSection, affaireDocumentCount, criticalOpenCount, openPurchasing, projectId, selectGuardedSection, showTakeoffSection,
    estimating, summary.currentVersion]);
  usePageNavigation(affaireNavigation);
  const takeoffDetailsRequested = documentSearchParams.get("metreDetails") === "1";
  const takeoffOptionsRequested = takeoffEnabled && liveDossier && !isReadOnlyReview && documentSearchParams.get("metreOptions") === "1";
  const requestedPlanSet = documentSearchParams.get("launchPlanSet");
  const takeoffOptionsPlanSetId = requestedPlanSet && /^[0-9a-f-]{36}$/i.test(requestedPlanSet) ? requestedPlanSet.toLowerCase() : null;
  const showTakeoffZone = activeSection === "estimate" || (activeSection === "takeoff" && (takeoffZoneFocusRequest > 0 || takeoffOptionsRequested));
  // One condition for the zone and for what the section's content knows of it: the gesture of a request that waits is
  // the zone's when it is on the page, the reading card's otherwise.
  const takeoffZoneOnPage = takeoffEnabled && liveDossier && showTakeoffZone && !showImportFlow;
  const needsTakeoffContent = !takeoffContent || takeoffDetailsRequested !== takeoffDetails;
  // A refresh streams the requested Métrés content into the workbench after its local tab change.
  useEffect(() => {
    if (takeoffTabRequested && takeoffEnabled && !takeoffOptionsRequested && needsTakeoffContent) router.refresh();
  }, [router, takeoffTabRequested, takeoffEnabled, takeoffOptionsRequested, needsTakeoffContent]);
  const openTakeoffPreparation = useCallback(() => {
    router.push(affaireTakeoffZoneHref(summary.project.id, { openOptions: true }));
  }, [router, summary.project.id]);
  const toast = useToast();
  const { isExpert } = useUiMode();
  const currentVersionId = summary.currentVersion?.id ?? null;
  const acceptedVersionId = summary.acceptedVersion?.id ?? null;
  // Every former « Préparer le métré » of the affaire (the « Plus » menu, the cockpit and its hierarchy, the plans card)
  // leads to the takeoff's zone and focuses it once its section is shown; none of them launches anything.
  const revealTakeoffZone = useCallback(() => throughPreparationExit(notesExit.current, () => {
    const url = new URL(window.location.href);
    const section = affaireSectionFromLocation(url.searchParams, url.hash) === "estimate" ? "estimate" : "takeoff";
    url.searchParams.set("view", section);
    url.hash = AFFAIRE_TAKEOFF_ZONE_ID;
    if (url.href !== window.location.href) writeRouterHistory("push", url);
    setShowImportFlow(false);
    setDetailsOpen(false);
    setActiveSection(section);
    setTakeoffZoneFocusRequest((request) => request + 1);
  }), []);
  useEffect(() => {
    if (!showTakeoffZone || takeoffZoneFocusRequest === 0 || takeoffOptionsRequested) return;
    const zone = document.getElementById(AFFAIRE_TAKEOFF_ZONE_ID);
    zone?.scrollIntoView({ block: "start", behavior: "smooth" });
    zone?.focus({ preventScroll: true });
  }, [showTakeoffZone, takeoffZoneFocusRequest, takeoffOptionsRequested]);

  const [showOnboardingBanner, setShowOnboardingBanner] = useState(false);

  const [clientRequest, setClientRequest] = useState<{ suggestion: string }>();
  const [editingProject, setEditingProject] = useState(false);
  const [projectEditorTarget, setProjectEditorTarget] = useState<HTMLDivElement | null>(null);

  const [pendingAction, setPendingAction] = useState<"duplicate" | "variant" | null>(null);
  const runWithFeedback = useActionFeedback();
  const [actionError, setActionError] = useState<string | null>(null);

  const handleDuplicate = useCallback(async () => {
    if (!summary.currentVersion || pendingAction) return;
    setActionError(null);
    setPendingAction("duplicate");

    try {
      const duplicatedVersionId = await duplicateEstimateVersion(summary.currentVersion.id);
      router.push(`/dashboard/estimates/${duplicatedVersionId}/edit`);
      router.refresh();
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Impossible de dupliquer la version."
      );
    } finally {
      setPendingAction(null);
    }
  }, [summary.currentVersion, pendingAction, router]);

  const handleCreateVariant = useCallback(async () => {
    if (!summary.currentVersion || pendingAction) return;
    setActionError(null);
    setPendingAction("variant");

    try {
      const variantVersionId = await createEstimateVariant(summary.currentVersion.id);
      router.push(`/dashboard/estimates/${variantVersionId}/edit`);
      router.refresh();
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Impossible de créer la variante."
      );
    } finally {
      setPendingAction(null);
    }
  }, [summary.currentVersion, pendingAction, router]);

  useEffect(() => {
    if (!justCreated) return;

    const currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.has("created")) {
      currentUrl.searchParams.delete("created");
      const nextQuery = currentUrl.searchParams.toString();
      router.replace(nextQuery ? `${currentUrl.pathname}?${nextQuery}` : currentUrl.pathname, {
        scroll: false,
      });
    }

    const projectId = summary.project.id;
    if (shownCreatedToastProjectIds.has(projectId)) return;

    shownCreatedToastProjectIds.add(projectId);
    if (
      shouldShowAffaireCreatedOnboardingBanner({
        showOnboardingBanner: true,
        intakeWorkspace,
        dpgfSource,
      })
    ) {
      setShowOnboardingBanner(true);
    }
    toast.success({
      title: "Affaire créée !",
      description: dpgfSource
        ? "DPGF liée — importez-la depuis l'éditeur pour pré-remplir le devis."
        : undefined,
    });
  }, [justCreated, router, summary.project.id, toast, dpgfSource, intakeWorkspace]);

  const [cockpitState, setCockpitState] = useState<CockpitSuggestion[]>(
    cockpitSuggestions ?? [],
  );
  const cockpitStateRef = useRef(cockpitSuggestions ?? []);
  const cockpitPreferenceQueueRef = useRef<Promise<void>>(Promise.resolve());
  const cockpitProjectIdRef = useRef(summary.project.id);
  const [previewSuggestion, setPreviewSuggestion] = useState<CockpitSuggestion | null>(null);
  const visibleCockpitSuggestions = useMemo(
    () => cockpitState.filter((suggestion) => !suggestion.isHidden),
    [cockpitState],
  );
  const hasDominantClarificationSuggestion = useMemo(
    () => visibleCockpitSuggestions.some((suggestion) => suggestion.actionId === "list-clarifications"),
    [visibleCockpitSuggestions],
  );
  const hasDominantRevalidationSuggestion = useMemo(
    () => visibleCockpitSuggestions.some((suggestion) => suggestion.actionId === "review-revalidation"),
    [visibleCockpitSuggestions],
  );
  const dominantFlowIntent = useMemo(
    () => getAffaireHubDominantIntent(visibleCockpitSuggestions),
    [visibleCockpitSuggestions],
  );
  const preferLinkedDpgfImportAction = useMemo(
    () =>
      shouldPreferLinkedDpgfImportAction({
        summary,
        dpgfSource,
      }),
    [summary, dpgfSource],
  );
  const commandBarSuggestions = useMemo(
    () =>
      filterAffaireHubCommandBarSuggestionsForLinkedDpgf(
        filterAffaireHubCommandBarSuggestions(cockpitState, dominantFlowIntent),
        preferLinkedDpgfImportAction,
      ),
    [cockpitState, dominantFlowIntent, preferLinkedDpgfImportAction],
  );
  const intakeWorkspacePresentation = useMemo(
    () =>
      getAffaireHubIntakeWorkspacePresentation({
        dominantIntent: dominantFlowIntent,
      }),
    [dominantFlowIntent],
  );
  const hiddenPilotageExceptionIds = useMemo(() => {
    return getAffaireHubHiddenPilotageExceptionIds({
      dominantIntent: dominantFlowIntent,
      hasDominantClarificationSuggestion,
      hasDominantRevalidationSuggestion,
    });
  }, [dominantFlowIntent, hasDominantClarificationSuggestion, hasDominantRevalidationSuggestion]);
  const isFreshStartState = isAffaireFreshStartState({
    intakeWorkspace,
    dpgfSource,
    affaireHasLines: summary.affaireHasLines,
  }) && (plansSummary?.planFileCount ?? 0) === 0;
  // Panels behind a closed section, read when it shows them (the page's rule); a new server render (its summary) reads
  // them anew.
  const panelRead = <Panel extends AffaireHubPanel,>(panel: Panel) => ({
    projectId: summary.project.id, panel, versionId: currentVersionId, deferred: deferredPanels.includes(panel),
    open: (!isFreshStartState || activeSection === "overview") && affaireSectionShowsPanel(panel, activeSection, overviewTab), render: summary,
  });
  const timelinePanel = useAffaireHubPanel(panelRead("timeline"));

  const focusedIntakeDocument = documentSearchParams.get("intakeDocument");
  const focusedIntakeFilter = documentSearchParams.get("intakeFilter");
  const focusedHubQuery = documentSearchParams.toString();
  // The first render cannot see the hash; until this effect reads it, a section it names is still to open (#finish-line-orders
  // opens the remise over the overview's purchases).
  const [addressRead, setAddressRead] = useState(false);
  useEffect(() => {
    const revealLinkedSurface = () => {
      markRouterEntry();
      const url = new URL(window.location.href);
      const { hash, searchParams: params } = url;
      const section = affaireSectionFromLocation(params, hash);
      setActiveSection(section);
      setAddressRead(true);
      setOverviewTab(affaireOverviewTabFromParam(params.get("tab")));
      if (hash === `#${AFFAIRE_TAKEOFF_ZONE_ID}` || (section === "takeoff" && params.get("metreOptions") === "1")) {
        if (section === "takeoff" && params.get("view") !== "takeoff") {
          params.set("view", "takeoff");
          writeRouterHistory("replace", url);
        }
        setShowImportFlow(false);
        setDetailsOpen(false);
        setTakeoffZoneFocusRequest((request) => request + 1);
        return;
      }
      setTakeoffZoneFocusRequest(0);
      const isDetailsLink = ["#brief", "#register", "#approval", "#timeline", "#plans", "#financial", "#finish-line-output", "#finish-line-orders"].includes(hash);
      const driveReturn = Object.hasOwn(DRIVE_OAUTH_OUTCOMES, params.get("drive") ?? "");
      const isDocumentLink = !isFreshStartState && !isDetailsLink && (driveReturn || addressOpensDocuments(url));
      if (isDocumentLink) {
        openDocuments();
      } else {
        setDetailsOpen(hash === "#brief");
      }
      if (isDetailsLink) {
        requestAnimationFrame(() => document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" }));
      }
    };
    revealLinkedSurface();
    window.addEventListener("hashchange", revealLinkedSurface);
    window.addEventListener("popstate", revealLinkedSurface);
    return () => {
      window.removeEventListener("hashchange", revealLinkedSurface);
      window.removeEventListener("popstate", revealLinkedSurface);
    };
  }, [focusedIntakeDocument, focusedIntakeFilter, focusedHubQuery, isFreshStartState, openDocuments]);

  useEffect(() => {
    cockpitStateRef.current = cockpitState;
  }, [cockpitState]);

  useEffect(() => {
    cockpitStateRef.current = cockpitSuggestions ?? [];
    setCockpitState(cockpitSuggestions ?? []);
  }, [cockpitSuggestions]);

  useEffect(() => {
    cockpitPreferenceQueueRef.current = Promise.resolve();
    cockpitProjectIdRef.current = summary.project.id;
  }, [summary.project.id]);

  const openHubSurface = useCallback(
    (surfaceId: CockpitSurfaceId, actionId = "pilotage-panel") => {
      const sectionBySurface = {
        "intake-upload": "intake",
        "brief-confirm": "brief",
        "launch-metre": AFFAIRE_TAKEOFF_ZONE_ID,
        "approval-submit": "approval",
      } as const;

      if (surfaceId === "intake-upload") {
        openDocuments();
        return;
      }
      if (surfaceId === "launch-metre") {
        revealTakeoffZone();
        return;
      }
      throughPreparationExit(notesExit.current, () => {
        setDetailsOpen(true);
        setActiveSection(surfaceId === "approval-submit" ? "submission" : "dossier");
        const sectionId = sectionBySurface[surfaceId];
        requestAnimationFrame(() => document.getElementById(sectionId)?.scrollIntoView({
          block: "start",
          behavior: "smooth",
        }));

        dispatchCockpitOpenSurface({
          projectId: summary.project.id,
          actionId,
          surfaceId,
        });
      });
    },
    [summary.project.id, openDocuments, revealTakeoffZone],
  );

  const handleOpenCockpitSurface = useCallback(
    (suggestion: CockpitSuggestion) => {
      if (suggestion.target.kind === "navigate") {
        const href = suggestion.target.href;
        throughPreparationExit(notesExit.current, () => router.push(href));
        return;
      }

      openHubSurface(suggestion.target.surfaceId, suggestion.actionId);
    },
    [openHubSurface, router],
  );

  const commitCockpitExecution = useCallback(
    (suggestion: CockpitSuggestion) => {
      handleOpenCockpitSurface(suggestion);
      void Promise.resolve(
        recordCockpitCommandAction({
          projectId: summary.project.id,
          actionId: suggestion.actionId,
          intent: suggestion.intent,
        }),
      ).catch(() => {
        // Ignore tracking failures: the user action already ran.
      });
    },
    [handleOpenCockpitSurface, summary.project.id],
  );

  const handleExecuteCockpitSuggestion = useCallback(
    (suggestion: CockpitSuggestion) => {
      if (suggestion.requiresConfirmation) {
        setPreviewSuggestion(suggestion);
        return;
      }
      commitCockpitExecution(suggestion);
    },
    [commitCockpitExecution],
  );

  const handleToggleCockpitPreference = useCallback(
    (input: { actionId: string; isHidden?: boolean; isPinned?: boolean }) => {
      const projectId = summary.project.id;
      const previousState = cockpitStateRef.current;
      const previousPreference = getCockpitPreferenceSnapshot(
        previousState,
        input.actionId,
      );
      if (!previousPreference) {
        return;
      }

      const nextState = applyCockpitPreferenceUpdate(previousState, input);
      const nextPreference = getCockpitPreferenceSnapshot(nextState, input.actionId);
      if (!nextPreference || isSameCockpitPreference(previousPreference, nextPreference)) {
        return;
      }

      cockpitStateRef.current = nextState;
      setCockpitState(nextState);
      // Kept over the suggestions a read computes again until a render brings it as saved.
      noteCockpitPreference({ actionId: input.actionId, ...nextPreference });

      cockpitPreferenceQueueRef.current = cockpitPreferenceQueueRef.current.then(async () => {
        try {
          await updateCockpitCommandPreferenceAction({
            projectId,
            actionId: input.actionId,
            isHidden: nextPreference.isHidden,
            isPinned: nextPreference.isPinned,
          });
        } catch (error) {
          if (cockpitProjectIdRef.current !== projectId) {
            return;
          }

          const currentPreference = getCockpitPreferenceSnapshot(
            cockpitStateRef.current,
            input.actionId,
          );
          if (!isSameCockpitPreference(currentPreference, nextPreference)) {
            return;
          }

          const rolledBackState = applyCockpitPreferenceUpdate(cockpitStateRef.current, {
            actionId: input.actionId,
            isHidden: previousPreference.isHidden,
            isPinned: previousPreference.isPinned,
          });
          cockpitStateRef.current = rolledBackState;
          setCockpitState(rolledBackState);
          noteCockpitPreference({ actionId: input.actionId, ...previousPreference });
          toast.error({
            title: "Préférence cockpit non enregistrée",
            description:
              error instanceof Error
                ? error.message
                : "Impossible de sauvegarder la préférence.",
          });
        }
      });
    },
    [noteCockpitPreference, summary.project.id, toast],
  );

  // Push cockpit suggestions to store for Ctrl+K bridge
  useEffect(() => {
    if (visibleCockpitSuggestions.length > 0) {
      setCockpitSuggestions({
        projectId: summary.project.id,
        suggestions: visibleCockpitSuggestions,
      });
      return () => clearCockpitSuggestions();
    }
    clearCockpitSuggestions();
    return () => clearCockpitSuggestions();
  }, [visibleCockpitSuggestions, summary.project.id]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<CockpitExecuteActionEventDetail>).detail;
      if (!detail || detail.projectId !== summary.project.id) {
        return;
      }
      handleExecuteCockpitSuggestion(detail.suggestion);
    };

    document.addEventListener(COCKPIT_EXECUTE_ACTION_EVENT, handler);
    return () => document.removeEventListener(COCKPIT_EXECUTE_ACTION_EVENT, handler);
  }, [handleExecuteCockpitSuggestion, summary.project.id]);
  // The dossier as its title reads it: the takeoff's zone says what its confirmation will start.
  const receivedPlanCount = intakeWorkspace?.documents.filter(doc =>
    doc.uploadStatus === "uploaded" && doc.detectedCategory === "plans").length ?? 0;
  const takeoffDossierState = intakeWorkspace ? getAffaireDossierState({
    documents: intakeWorkspace.documents.filter((document) => !document.isBeingDeleted),
    briefStatus: intakeWorkspace.briefOutdated ? null : intakeWorkspace.briefDraft?.status ?? null,
  }) : null;
  // One ink per page: the Chiffrage section's own step (the métré zone's, or « Démarrer ») quiets the version bar.
  const sectionInk = affaireEstimateSectionHasInk({ zone: takeoffEnabled && liveDossier && showTakeoffZone ? { projectId: summary.project.id, data: takeoffZone ?? null, dossier: takeoffDossierState, receivedPlanCount, planFileCount: plansSummary?.planFileCount ?? 0, canOperate: !isReadOnlyReview } : null, versionsCount: summary.versionsCount, timelineShown: !isFreshStartState && (timelinePanel.state.status === "server" || timelinePanel.state.status === "loaded") });

  const [directDpgf, setDirectDpgf] = useState(false);
  const [intakeDpgfCandidates, setIntakeDpgfCandidates] = useState<IntakeDpgfCandidate[]>([]);
  const [importResult, setImportResult] =
    useState<ConfirmUnifiedImportFlowResult | null>(null);

  const handleImportComplete = useCallback(
    (result: ConfirmUnifiedImportFlowResult) => {
      setShowImportFlow(false);
      setImportResult(result);
      const params = new URLSearchParams(window.location.search);
      params.set("view", "overview");
      router.push(`/dashboard/affaires/${summary.project.id}?${params}#dpgf`);
      router.refresh();
    },
    [router, summary.project.id],
  );
  // TI-670 : l'import structuré s'ouvre sur les DPGF classées du dossier, depuis la carte DPGF du panneau Étude.
  // L'ancien pont de l'espace de dépôt n'était rendu qu'au départ à zéro, donc sans aucune pièce à importer.
  const importDpgfPiece = (documentId: string) => {
    const document = intakeWorkspace?.documents.find((item) => item.documentId === documentId && !item.isBeingDeleted && item.driveSource?.connectionAvailable !== false &&
      item.uploadStatus === "uploaded" && item.classificationStatus === "classified" && item.detectedCategory === "dpgf");
    if (!document || isReadOnlyReview || !intakeWorkspace?.canManageDocuments) return;
    setDirectDpgf(true);
    setIntakeDpgfCandidates([{ documentId, fileName: document.fileName, label: document.fileName }]);
    documents.closeDocuments();
    setImportResult(null);
    openImportFlow();
  };
  const startIntakeDpgfImport = () => {
    setDirectDpgf(false);
    setImportResult(null);
    setIntakeDpgfCandidates((intakeWorkspace?.documents ?? [])
      .filter((document) => !document.isBeingDeleted && document.detectedCategory === "dpgf" &&
        document.classificationStatus === "classified" && document.uploadStatus === "uploaded")
      .map((document) => ({
        documentId: document.documentId,
        fileName: document.fileName,
        label: `${document.fileName}${document.documentPriority === "primary" ? " · principale" : ""}${document.driveSource ? ` · ${document.driveSource.folderName ?? "Drive"} · version ${document.driveSource.revision}` : ""} · copie ${document.documentId.slice(-8)}`,
      })));
    openImportFlow();
  };

  const journey = buildAffaireJourney({ totalHtCents: summary.currentVersion?.totalHtCents, intakeWorkspace: intakeWorkspace ?? null, dpgfSource, plansSummary: plansSummary ?? null, approvalSummary: approvalSummary ?? null, currentVersion: summary.currentVersion ?? null, lineCount: summary.lineCount, structureMode: summary.structureMode, finishLineSummary, takeoffEnabled, plansError });
  // What the overview and the remise share: the affaire's stage, its dossier, its version, and the study's tools.
  const journeyProps = {
    projectId: summary.project.id, projectName: summary.project.name, intakeWorkspace: intakeWorkspace ?? null, dpgfSource,
    submissionDeadlineAt: summary.project.submissionDeadlineAt,
    onImportDpgfPiece: !isReadOnlyReview && intakeWorkspace?.canManageDocuments ? importDpgfPiece : undefined,
    // TI-768: « Préparer l'envoi » proposes the interlocutor's e-mail: the affaire's for a draft, the issued copy's for a resend.
    recipientEmail: sendRecipientEmail !== undefined ? sendRecipientEmail
      : summary.currentVersion?.status === "draft" ? summary.project.customerContact?.email ?? null : null,
    plansSummary: plansSummary ?? null, approvalSummary: approvalSummary ?? null, lineCount: summary.lineCount,
    currentVersion: summary.currentVersion ? { id: summary.currentVersion.id, status: summary.currentVersion.status,
      versionNumber: summary.currentVersion.versionNumber, updatedAt: summary.currentVersion.updatedAt,
      preliminary: summary.currentVersion.preliminary } : null,
    structureMode: summary.structureMode ?? null, finishLineSummary: finishLineSummary ?? null, takeoffEnabled, plansError,
    addressPending: !addressRead,
    onOpenDocuments: openDocuments, onOpenSurface: isReadOnlyReview ? undefined : (surfaceId: CockpitSurfaceId) => openHubSurface(surfaceId),
    // The study's tools choose the estimate's base among the dossier's pieces: none to choose from without any.
    studyContent: isFreshStartState ? undefined : <AffaireFlowHierarchyPanel projectId={summary.project.id} hubReadiness={summary.hubReadiness ?? null}
      currentVersion={summary.currentVersion ?? null} versionZeroSummary={versionZeroSummary} takeoffEnabled={takeoffEnabled}
      plansSummary={plansSummary ?? null} intakeWorkspace={intakeWorkspace ?? null} dpgfSource={dpgfSource} registerSummary={registerSummary ?? null}
      finishLineSummary={finishLineSummary ?? null} structureMode={summary.structureMode ?? null} cockpitSuggestions={visibleCockpitSuggestions}
      preparationIsNextStep={dominantFlowIntent === "analyze_plans"} onExecuteSuggestion={handleExecuteCockpitSuggestion}
      onImportDpgf={isReadOnlyReview || !intakeWorkspace?.canManageDocuments ? undefined : startIntakeDpgfImport} />,
  };
  const workbenchToolbar = (
              !showImportFlow ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {summary.versionsCount === 0 ? (
                      <AffaireHubFirstVersionActionBar projectId={summary.project.id} quiet={sectionInk} />
                    ) : summary.versionsCount > 0 ? (
                      <AffaireHubActionBar
                        summary={summary}
                        versionZeroSummary={versionZeroSummary}
                        takeoffEnabled={takeoffEnabled}
                        plansSummary={plansSummary}
                        freshStart={isFreshStartState}
                        pendingAction={pendingAction}
                        onDuplicate={() => runWithFeedback(handleDuplicate)}
                        onCreateVariant={() => runWithFeedback(handleCreateVariant)}
                        onOpenTakeoffZone={revealTakeoffZone} quiet={sectionInk}
                      />
                    ) : null}
                    {commandBarSuggestions.length > 0 && (
                      <>
                        <div aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
                        <CockpitDecisionSuggestionCard projectId={summary.project.id} suggestions={visibleCockpitSuggestions} />
                        <CockpitCommandBar
                          suggestions={commandBarSuggestions}
                          onExecute={handleExecuteCockpitSuggestion}
                          onToggleHidden={(actionId, isHidden) => {
                            handleToggleCockpitPreference({ actionId, isHidden });
                          }}
                          onTogglePinned={(actionId, isPinned) => {
                            handleToggleCockpitPreference({ actionId, isPinned });
                          }}
                        />
                      </>
                    )}
                  </div>
                  {actionError && (
                    <Alert variant="danger">
                      <AlertDescription className="text-danger">{actionError}</AlertDescription>
                    </Alert>
                  )}
                  {previewSuggestion ? (
                    <CockpitCommandPreview
                      suggestion={previewSuggestion}
                      onConfirm={() => {
                        const suggestion = previewSuggestion;
                        setPreviewSuggestion(null);
                        if (suggestion) {
                          commitCockpitExecution(suggestion);
                        }
                      }}
                      onCancel={() => setPreviewSuggestion(null)}
                    />
                  ) : null}
                </div>
              ) : undefined

  );
  const reviewBrief = () => {
    selectSection("dossier");
    setDetailsOpen(true);
    const url = new URL(window.location.href);
    url.hash = "brief";
    writeRouterHistory("replace", url);
    requestAnimationFrame(() => document.getElementById("brief")?.scrollIntoView({ block: "start" }));
  };
  const sharedDossier = liveDossier && intakeWorkspace && canShowSharedDesk(intakeWorkspace.documents)
    ? intakeWorkspace : null;
  const intakeAnalysis = !showImportFlow && !documents.open && intakeWorkspace && activeSection === "dossier"
    ? <IntakeAnalysisLaunch workspace={intakeWorkspace} canManage={Boolean(intakeWorkspace.canManageDocuments && !isReadOnlyReview)} onReload={dossier.reload} />
    : null;
  const canUseDeposits = summary.project.canManageDeposits !== false && !isReadOnlyReview && intakeWorkspace?.canManageDocuments;
  const emptyStep = isFreshStartState ? (
    <div hidden={activeSection !== "dossier"}>
      <AffaireEmptyDossierStep projectId={summary.project.id} manualEstimateHref={affaireManualEstimateHref(summary.project.id, summary.currentVersion ?? null)} />
    </div>
  ) : null;
  const openDocument = (documentId: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("intakeDocument", documentId);
    url.hash = "intake";
    writeRouterHistory("push", url);
    openDocuments();
  };

  return (
    <div className="affaire-workbench" onClickCapture={(event) => {
      const link = (event.target as HTMLElement).closest("a[href]");
      if (!link || link.hasAttribute("data-affaire-alert") || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const url = new URL(link.getAttribute("href")!, window.location.href);
      if (url.origin !== window.location.origin || url.pathname !== window.location.pathname) return;
      // A section's own address (`?view=…`, as the overview's steps link them) switches the section in place.
      const view = url.searchParams.get("view");
      if (!url.hash && [...url.searchParams.keys()].every((key) => key === "view") && AFFAIRE_WORKBENCH_SECTION_IDS.some((id) => id === view)) {
        event.preventDefault();
        selectGuardedSection(view as AffaireWorkbenchSection);
        return;
      }
      if (url.hash === "#intake" && !isFreshStartState) {
        event.preventDefault();
        // The drawer opens over the section it was opened from, which its dismissal keeps (named first, as the
        // section's own links do).
        if (!url.searchParams.has("view")) url.search = new URLSearchParams([["view", activeSection], ...url.searchParams]).toString();
        if (url.href !== window.location.href) writeRouterHistory("push", url);
        openDocuments();
        return;
      }
      if (url.search !== window.location.search) return;
      if (url.hash === `#${AFFAIRE_TAKEOFF_ZONE_ID}`) {
        event.preventDefault();
        revealTakeoffZone();
        return;
      }
      if (["#brief", "#register", "#approval", "#timeline", "#plans", "#financial", "#finish-line-output", "#finish-line-orders"].includes(url.hash)) {
        const exit = notesExit.current;
        if (exit) event.preventDefault();
        throughPreparationExit(exit, () => {
          setDetailsOpen(true);
          setActiveSection(affaireSectionFromLocation(url.searchParams, url.hash));
          if (exit && url.href !== window.location.href) writeRouterHistory("push", url);
          requestAnimationFrame(() => document.getElementById(url.hash.slice(1))?.scrollIntoView({ block: "start" }));
        });
      }
    }}>
      {intakeWorkspace?.canManageDocuments && intakeWorkspace.uploadId && !isReadOnlyReview ? (
        <PlanDossierSyncNotice projectId={summary.project.id} automatic onSynchronized={(changed) => { if (changed) void dossier.reload(); }} />
      ) : null}

      <AffaireHubHeader
        documents={intakeWorkspace?.documents}
        projectId={summary.project.id}
        section={activeSection}
        navigation={affaireNavigation}
        values={projectDetailsValues}
        stage={journey.stages.find((stage) => stage.key === journey.current)?.label}
        currentVersion={summary.currentVersion ?? null}
        readOnlyReview={isReadOnlyReview}
        canEditFiche={summary.project.canEditFiche}
        clientRequest={clientRequest}
        editing={editingProject}
        onEditingChange={editing => {
          setEditingProject(editing);
          if (!editing && clientRequest) {
            setClientRequest(undefined);
            requestAnimationFrame(() => document.getElementById("register")?.scrollIntoView?.({ block: "start" }));
          }
        }}
        editPortalTarget={projectEditorTarget}
        interlocutor={summary.project.customerContact ? customerContactName(summary.project.customerContact) : null}
        overview={activeSection === "overview" ? {
          status: overviewStatus(journey, summary.currentVersion ?? null), scope: briefDraft?.lots.join(", ") || null,
          deadline: dossierDeadline(intakeWorkspace?.documents ?? null),
          estimate: showImportFlow || (isFreshStartState && intakeWorkspace?.canManageDocuments) ? null : overviewEstimateAction(summary.project.id, summary.currentVersion ?? null, canCreateEstimate),
          // An empty dossier's step carries the add action itself.
          onAddDocuments: !showImportFlow && intakeWorkspace?.canManageDocuments && !isFreshStartState ? addDocuments : undefined,
        } : undefined}
      />
      {/* The sections that show no alert say them in one line; the overview (and the remise, once the affaire has one) list them. */}
      {activeSection !== "overview" && (isFreshStartState || activeSection !== "submission")
        ? <AffaireDirectionAlertsLine alerts={directionSignals?.alerts ?? []} href={`/dashboard/affaires/${summary.project.id}?view=overview`}
          onOpen={openDirectionAlerts} /> : null}

      {shouldShowAffaireCreatedOnboardingBanner({
        showOnboardingBanner,
        intakeWorkspace,
        dpgfSource,
      }) && (
        <AffaireCreatedOnboardingBanner
          manualEstimateHref={
            summary.currentVersion?.status === "draft"
              ? `/dashboard/estimates/${summary.currentVersion.id}/edit?entry=manual`
              : `/dashboard/estimates/new?projectId=${summary.project.id}`
          }
          onDismiss={() => setShowOnboardingBanner(false)}
          onScrollToIntake={() => {
            setShowOnboardingBanner(false);
            document.getElementById("intake")?.scrollIntoView({ behavior: "smooth" });
          }}
          onOpenImportFlow={() => {
            setShowOnboardingBanner(false);
            setIntakeDpgfCandidates([]);
            openImportFlow();
          }}
        />
      )}

      {importResult && (
        <Alert variant="success" className="mb-4 animate-fade-in">
          <div className="flex items-start justify-between gap-4">
            <div>
              <AlertTitle className="text-foreground">Import terminé</AlertTitle>
              <AlertDescription className="mt-1 text-xs">
                {importResult.stats.insertedRows} ligne
                {importResult.stats.insertedRows > 1 ? "s" : ""} insérée
                {importResult.stats.insertedRows > 1 ? "s" : ""}
                {importResult.stats.skippedRows > 0 && (
                  <>
                    {" — "}
                    {importResult.stats.skippedRows} ignorée
                    {importResult.stats.skippedRows > 1 ? "s" : ""}
                  </>
                )}
              </AlertDescription>
            </div>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Fermer le résumé d’import"
              onClick={() => setImportResult(null)}
            >
              <XIcon aria-hidden="true" />
            </Button>
          </div>
        </Alert>
      )}

      <IntakeUploadFeedback feedback={uploadFeedback} />
      <FolderInput.Provider value={canUseDeposits && isFreshStartState
        ? { open: () => dceInput.current?.open(), drop: (data) => dceInput.current?.drop(data) } : null}>
      <AffaireWorkbench>
        {takeoffEnabled && liveDossier && !isReadOnlyReview && !showImportFlow &&
          (activeSection === "dossier" || activeSection === "takeoff") && (
          <DirectHubNavigation projectId={projectId} initialData={takeoffZone ?? null}
            current={activeSection === "dossier" ? "dossier" : takeoffOptionsRequested && !tracking ? "preparation" : "suivi"}
            onDossier={activeSection !== "dossier" || detailsOpen ? () => selectGuardedSection("dossier") : undefined}
            onPreparation={takeoffOptionsRequested ? undefined : openTakeoffPreparation}
            onSuivi={activeSection !== "takeoff" || takeoffOptionsRequested ? () => selectGuardedSection("takeoff") : undefined}
            hint={activeSection !== "dossier" ? undefined
              : intakeWorkspace?.briefOutdated ? "Brief à actualiser"
              : waitingPieceNames.length ? "Classement à terminer"
              : (plansSummary?.planFileCount ?? 0) > 0 ? "Choisissez les plans à lire dans Préparation."
              : "Ajoutez des plans au dossier ou à un jeu de plans."}
          />
        )}
        {canUseDeposits && !showImportFlow &&
          (activeSection === "overview" || activeSection === "dossier") &&
          <DceWorkspace version={isReadOnlyReview ? undefined : offerDraft(documentSearchParams, summary.currentVersion)}
            projectName={summary.project.name}
            inputRef={dceInput} integrated={isFreshStartState} key={summary.project.id} projectId={summary.project.id} onReload={dossier.reload}
            view={activeSection} navigate={selectGuardedSection} emptyStep={emptyStep} deferPreview={!addressRead} />}
        {(summary.project.canEditFiche ?? !isReadOnlyReview) && <div ref={setProjectEditorTarget} className="mb-6" hidden={!editingProject} />}
        {!showImportFlow && briefDraft?.status === "confirme" && !intakeWorkspace?.briefOutdated && briefDraft.decisionReview &&
          <DecisionGuidance review={briefDraft.decisionReview} section={activeSection} />}
        {!showImportFlow && activeSection === "submission" && <AffaireSubmissionSummary projectId={summary.project.id}
          pendingChecks={!journey.canShowOutput ? journey.draftChecks : undefined}
          deadline={summary.project.submissionDeadlineAt} documents={intakeWorkspace?.documents} onOpenDossier={() => selectSection("dossier")} />}
        {activeSection === "takeoff" && !takeoffOptionsRequested ? (
          // The zone, when this section shows it too, holds the gesture of a request that waits: said once on the page.
          !needsTakeoffContent ? <TakeoffZoneShown.Provider value={takeoffZoneOnPage}>
            {takeoffContent}
          </TakeoffZoneShown.Provider> : <p className="text-sm text-muted-foreground" role="status">
            {takeoffEnabled ? "Chargement des métrés…" : "Les métrés sont indisponibles pour cette affaire."}
          </p>
        ) : null}
        {!showImportFlow && ((isFreshStartState && activeSection === "register") || ((isFreshStartState || !summary.currentVersion) && activeSection === "submission")) ? <section className="affaire-workbench-intro" aria-label={activeSection === "register" ? "Suivi du dossier" : "Préparation de la remise"}>
          {/* « Points à traiter » is the page's title already: read out here, not shown twice. */}
          <h2 className={activeSection === "register" ? "sr-only" : undefined}>{activeSection === "register" ? "Points à traiter" : "Préparer la remise"}</h2>
          <p>{activeSection === "register" ? "Ajoutez les pièces et précisez le périmètre du dossier pour organiser les points à suivre." : "Le devis n’est pas encore chiffré. Préparez le dossier et ses lignes avant la validation et l’envoi."}</p>
          <Button className="mt-6" variant="outline" onClick={() => selectSection("dossier")}>Ouvrir le dossier</Button>
        </section> : null}
        {((briefDraft && !sharedDossier) || isFreshStartState || detailsOpen) && intakeAnalysis}
        {!showImportFlow && !isFreshStartState ? <div hidden={activeSection !== "dossier" || detailsOpen}>
          <AffaireDossierOverview
            workspace={intakeWorkspace}
            onOpenConsultations={estimating ? () => throughPreparationExit(
              importExit.current ?? preparationExit.current ?? notesExit.current,
              () => router.push(affairePurchasingHref(projectId, true) + "&suivi=1"),
            ) : undefined}
            clientName={summary.project.clientName}
            customerLinked={Boolean(summary.project.customerId)}
            customerContact={summary.project.customerContact ?? null}
            registerSummary={registerSummary}
            registerEntries={registerPage?.items ?? []}
            isReadOnly={isReadOnlyReview}
            briefPreparation={detailsOpen || sharedDossier ? null : intakeAnalysis}
            sharedDesk={sharedDossier && (
              <Activity mode={activeSection === "dossier" && !detailsOpen && !documents.open ? "visible" : "hidden"}>
                <EmbeddedDocumentDesk key={summary.project.id} embedded
                  projectId={summary.project.id} projectName={summary.project.name}
                  workspace={sharedDossier} canManage={Boolean(sharedDossier.canManageDocuments && !isReadOnlyReview)}
                  onOverview={reviewBrief} uploadFeedback={uploadFeedback}
                  onReload={dossier.reloadDocuments} onImportDpgf={importDpgfPiece}
                  plansHref={takeoffEnabled ? `/dashboard/affaires/${summary.project.id}/plans` : undefined} />
              </Activity>
            )}
            plansHref={takeoffEnabled ? `/dashboard/affaires/${summary.project.id}/plans` : undefined}
            onOpenDocuments={openDocuments}
            onAddDocuments={addDocuments}
            onOpenDocument={openDocument}
            onReviewBrief={reviewBrief}
            onOpenRegister={() => selectSection("register")}
          />
        </div> : null}
      {/* Unified Import Flow (full-width, replaces grid when active) */}
      {showImportFlow ? (
        <UnifiedImportFlow
          registerExit={registerImportExit}
          autoStartDossierFile={directDpgf && intakeDpgfCandidates.length === 1}
          existingPlanCount={Math.max(receivedPlanCount, plansSummary?.planFileCount ?? 0)}
          projectId={summary.project.id}
          intakeDpgfCandidates={intakeDpgfCandidates}
          takeoffEnabled={takeoffEnabled}
          takeoffLaunchActive={takeoffZone ? takeoffZone.active : null}
          onCancel={() => setShowImportFlow(false)}
          onComplete={handleImportComplete}
        />
      ) : (
        <>
          {takeoffZoneOnPage ? (
            <div className="mb-4">
              <DirectChoices.Provider value={directChoices}>
                <AffaireTakeoffZone
                  onTrackingChange={setTracking}
                  key={takeoffOptionsRequested ? takeoffOptionsPlanSetId ?? "options" : "status"}
                  projectId={summary.project.id}
                  initialData={takeoffZone}
                  dossier={takeoffDossierState}
                  receivedPlanCount={receivedPlanCount}
                  planFileCount={plansSummary?.planFileCount ?? 0}
                  canOperate={!isReadOnlyReview}
                  currentVersion={summary.currentVersion
                    ? { id: summary.currentVersion.id, status: summary.currentVersion.status, versionNumber: summary.currentVersion.versionNumber }
                    : null}
                  availableVersions={projectVersions}
                  plansContext={plansSummary ?? null}
                  initialOptionsOpen={takeoffOptionsRequested}
                  initialPlanSetId={takeoffOptionsPlanSetId}
                  briefDraft={briefDraft}
                  briefOutdated={intakeWorkspace?.briefOutdated}
                  viewerProfileId={viewerProfileId}
                  reviewedBriefSections={briefReview.reviewedSections}
                  onOpenOptions={openTakeoffPreparation}
                  onOptionsClose={() => selectSection("takeoff")}
                  onFollowLaunch={() => router.replace(affaireTakeoffZoneHref(summary.project.id))}
                  onRegisterPreparationExit={registerPreparationExit}
                  onReviewBrief={reviewBrief}
                  onOpenDocuments={openDocuments}
                  waitingPieces={waitingPieceNames}
                  onAddDocuments={addDocuments}
                  onChanged={() => { router.refresh(); void dossier.reload(); }}
                />
              </DirectChoices.Provider>
            </div>
          ) : null}
          <div hidden={isFreshStartState ? activeSection !== "overview" && activeSection !== "dossier" : activeSection !== "overview" && activeSection !== "submission"}>
          {!canUseDeposits && emptyStep}
          {journeyRequested ? <div hidden={isFreshStartState && activeSection !== "overview"}>
            <AffaireOverview {...journeyProps} section={!isFreshStartState && activeSection === "submission" ? "submission" : "overview"} tab={overviewTab} onTabChange={selectOverviewTab} onSelectSection={selectGuardedSection}
              notesViewer={viewerProfileId ? { id: viewerProfileId, canEdit: summary.project.canEditFiche === true, registerExit: registerNotesExit, onPricingSaved: () => void dossier.reload() } : undefined}
              readOnlyReview={isReadOnlyReview} canCreateEstimate={canCreateEstimate} canAddPieces={intakeWorkspace?.canManageDocuments === true} freshStart={isFreshStartState} takeoffOnView={takeoffEnabled && liveDossier ? activeSection === "overview" : undefined} reloadPlansSummary={() => dossier.reload({ itemDecisions: true })}
              registerSummary={registerSummary ?? null} registerEntries={registerPage?.items ?? []} registerTimeline={registerTimeline ?? []}
              approvalJournal={approvalJournal ?? null} takeoffZone={takeoffZone} versionsCount={summary.versionsCount} acceptedVersionId={acceptedVersionId}
              totalHtCents={summary.currentVersion?.totalHtCents ?? null} marginPercent={isExpert ? summary.currentVersion?.marginPercent ?? null : null}
              marginAnalysis={isExpert ? marginAnalysis : null} directionAlerts={directionSignals?.alerts} focusAlertsRequest={alertsFocusRequest}
              hiddenExceptionIds={hiddenPilotageExceptionIds}
              versions={timelinePanel.state.status === "loaded" ? timelinePanel.state.data : timelinePanel.state.status === "server" ? timeline : null}
              versionsPending={timelinePanel.state.status === "loading" || timelinePanel.state.status === "failed"
                || (timelinePanel.state.status === "loaded" && timelinePanel.state.failure) ? <AffaireHubPanelPending state={timelinePanel.state}
                  onRetry={timelinePanel.retry} loading="Chargement de l’historique des versions…" failure="Impossible de charger l’historique des versions" /> : undefined} />
          </div> : null}

          </div>

          <div className="space-y-6">
            <div className="contents">
              {/* An empty dossier's upload (its messages, its missing pieces) shows wherever its step does. */}
              {isFreshStartState && intakeWorkspace !== undefined && (
                <div id="intake" className="scroll-mt-24" hidden={activeSection !== "overview" && activeSection !== "dossier"}>
                  <IntakeWorkspace
                    onViewDocuments={() => selectGuardedSection("dossier")}
                    projectId={summary.project.id}
                    workspace={intakeWorkspace}
                    entryMode={isFreshStartState}
                    onUploadEvent={uploadFeedback.onUploadEvent}
                    onReload={dossier.reload}
                    hideAddFilesAction={intakeWorkspacePresentation.hideAddFilesAction}
                    hideMissingPiecesAction={intakeWorkspacePresentation.hideMissingPiecesAction}
                    dpgfAlreadyImported={dpgfSource?.importStatus === "completed" || (summary.structureMode?.importedLineCount ?? 0) > 0}
                    plansSynced={(plansSummary?.planSetCount ?? 0) > 0}
                  />
                </div>
              )}
              {!isFreshStartState && intakeWorkspace !== undefined && (
                <div id="brief" hidden={activeSection !== "dossier" || !detailsOpen} className="scroll-mt-24">
                  <BriefDraftCard
                    briefPoints={registerSummary?.briefPoints}
                    documents={intakeWorkspace?.documents}
                    projectLot={summary.project.lotName}
                    briefOutdated={intakeWorkspace?.briefOutdated}
                    review={briefReview}
                    key={summary.project.id}
                    projectId={summary.project.id}
                    briefDraft={briefDraft}
                    hasPlans={Boolean(intakeWorkspace && !intakeWorkspace.missingPieces.some((piece) => piece.code === "missing_plans"))}
                    isReadOnly={isReadOnlyReview}
                    onPrepareTakeoff={takeoffEnabled && liveDossier ? openTakeoffPreparation : undefined}
                    onOpenDocuments={openDocuments}
                    onBackToDossier={() => {
                      selectSection("dossier");
                      requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".affaire-review-brief")?.focus());
                    }}
                  />
                </div>
              )}
              <div hidden={activeSection !== "estimate"} className="space-y-6">
              {!isReadOnlyReview ? workbenchToolbar : null}
              {!isFreshStartState ? (
                <FinancialSummaryCard
                  summary={summary}
                  canEditMargin={
                    !isReadOnlyReview && summary.currentVersion?.status === "draft"
                  }
                />
              ) : null}
              {!isFreshStartState && isExpert && (
                <MarginAnalysisWidget
                  data={marginAnalysis ?? null}
                  errorMessage={sectionErrors?.marginAnalysis}
                />
              )}
              {(dpgfSource !== null || sectionErrors?.dpgfSource) && (
                <DpgfSourceCard
                  dpgfSource={dpgfSource}
                  errorMessage={sectionErrors?.dpgfSource}
                  onStartImport={
                    isReadOnlyReview
                      ? undefined
                      : () => {
                          setImportResult(null);
                          setIntakeDpgfCandidates([]);
                          openImportFlow();
                        }
                  }
                />
              )}
              {!isFreshStartState ? (timelinePanel.state.status === "server" || timelinePanel.state.status === "loaded" ? (<>
                <AffaireHubPanelPending state={timelinePanel.state} onRetry={timelinePanel.retry}
                  loading="Chargement de l’historique des versions…" failure="Impossible de charger l’historique des versions" />
                <VersionTimelineCard
                  timeline={timelinePanel.state.status === "loaded" ? timelinePanel.state.data : timeline}
                  projectId={summary.project.id}
                  currentVersionId={currentVersionId}
                  acceptedVersionId={acceptedVersionId}
                  errorMessage={timelinePanel.state.status === "loaded" ? undefined : sectionErrors?.timeline}
                />
              </>) : (
                <AffaireHubPanelPending state={timelinePanel.state} onRetry={timelinePanel.retry}
                  loading="Chargement de l’historique des versions…" failure="Impossible de charger l’historique des versions" />
              )) : null}
            </div>

            </div>
            {!isFreshStartState ? <div className="contents">
              {/* Register: moved to sidebar (Recommendation #3) */}
              <div id="register" className="scroll-mt-24" hidden={activeSection !== "register"}>
                {journey.draftChecks.length > 0 && <p className="mb-2 text-sm text-muted-foreground">
                  Les blocages du registre concernent les décisions du dossier.{" "}
                  <Button variant="link" size="sm" onClick={() => selectSection("submission")}>
                    Voir les contrôles du devis
                  </Button>
                </p>}
                <AffaireRegisterCard
                  onAddDocuments={canUseDeposits ? addDocuments : undefined}
                  onOpenDocuments={openDocuments}
                  briefContext={{ documents: intakeWorkspace?.documents, assumptions: briefDraft?.assumptions,
                    clientName: projectDetailsValues.clientName, takeoffEnabled,
                    onEditClient: (summary.project.canEditFiche ?? !isReadOnlyReview)
                      ? suggestion => setClientRequest({ suggestion }) : undefined,
                  }}
                  projectId={summary.project.id}
                  versionId={summary.currentVersion?.id ?? null}
                  registerPage={registerPage ?? null}
                  scopeOptions={registerScopeOptions ?? { lots: [], lines: [] }}
                  summary={registerSummary ?? null}
                  timelineEvents={registerTimeline ?? []}
                  isReadOnly={isReadOnlyReview}
                  errorMessage={sectionErrors?.register}
                />
              </div>
              {approvalSummary ? (
                <div id="approval" className="scroll-mt-24" hidden={activeSection !== "submission"}>
                  <EstimateApprovalSummaryCard summary={approvalSummary}>
                  {summary.currentVersion ? (
                    <EstimateApprovalActions
                      versionId={summary.currentVersion.id}
                      projectId={summary.project.id}
                      summary={approvalSummary}
                      isEmpty={summary.lineCount === 0}
                      submissionOverview={{
                        coveragePercent: plansSummary?.coveragePercent ?? null,
                        exceptionCount: plansSummary?.exceptionCount ?? null,
                        openQuestionsCount: plansSummary?.openQuestionsCount ?? null,
                        openAssumptionCount: registerSummary?.openAssumptionCount ?? null,
                        openMissingPieceCount: registerSummary?.openMissingPieceCount ?? null,
                        clarifyWithClientCount: registerSummary?.clarifyWithClientCount ?? null,
                        marginPercent: summary.currentVersion.marginPercent ?? null,
                      }}
                    />
                  ) : null}
                  </EstimateApprovalSummaryCard>
                </div>
              ) : null}
              {summary.currentVersion && approvalJournal ? (
                <div hidden={activeSection !== "submission"} className="mt-6"><EstimateApprovalDecisionJournalCard
                  versionId={summary.currentVersion.id}
                  initialJournal={approvalJournal}
                /></div>
              ) : null}
              {/* Plans: moved up in sidebar (Recommendation #23) */}
              {shouldRenderPlansSection({
                takeoffEnabled,
                planSetCount: plansSummary?.planSetCount,
                plansErrorMessage: plansError,
              }) ? (
                <div id="plans" className="scroll-mt-24" hidden={activeSection !== "estimate"}>
                  <PlansMetresCard
                    onView={activeSection === "estimate"}
                    plans={plansSummary ?? null}
                    projectId={summary.project.id}
                    errorMessage={plansError}
                    hideLaunchAction={
                      shouldHideAffaireHubTakeoffLaunchAction({
                        dominantIntent: dominantFlowIntent,
                        hasDominantClarificationSuggestion,
                        hasDominantRevalidationSuggestion,
                      })
                    }
                    onOpenTakeoffZone={revealTakeoffZone}
                  />
                </div>
              ) : null}
            </div> : null}
          </div>
        </>
      )}
      </AffaireWorkbench>
      </FolderInput.Provider>

      {documents.requested && intakeWorkspace ? (
        <AffaireDocumentsDrawer
          documentScope={documents.scope}
          uploadRequestId={documents.uploadRequest}
          initialAddFiles={documents.adding}
          uploadFeedback={uploadFeedback}
          onReload={dossier.reloadDocuments}
          returnFocus={documents.returnFocus}
          open={documents.open}
          onOpenChange={documents.onOpenChange}
          projectId={summary.project.id}
          projectName={summary.project.name}
          workspace={intakeWorkspace}
          canManage={Boolean(intakeWorkspace.canManageDocuments && !isReadOnlyReview)}
          onOverview={(anchor) => throughPreparationExit(notesExit.current, () => {
            documents.closeDocuments(anchor);
            if (anchor) {
              setActiveSection(affaireSectionFromLocation(new URLSearchParams(), `#${anchor}`));
              setDetailsOpen(true);
              requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({ block: "start" }));
            }
          })}
          onImportDpgf={importDpgfPiece}
        />
      ) : null}

    </div>
  );
}
