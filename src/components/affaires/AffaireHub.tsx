"use client";

import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useActionFeedback, useFeedbackRouter as useRouter } from "@/components/navigation/NavigationFeedback";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EstimateApprovalActions } from "@/components/estimates/EstimateApprovalActions";
import { PlanDossierSyncNotice } from "@/components/takeoff/PlanDossierSyncNotice";
import { EstimateApprovalDecisionJournalCard } from "@/components/estimates/EstimateApprovalDecisionJournalCard";
import { EstimateApprovalSummaryCard } from "@/components/estimates/EstimateApprovalSummaryCard";
import { RiskAlertBanner } from "@/components/direction/RiskAlertBanner";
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
import { AffaireFlowHierarchyPanel } from "./AffaireFlowHierarchyPanel";
import { AffaireEmptyDossierStep } from "./AffaireEmptyDossierStep";
import { BriefDraftCard } from "./BriefDraftCard";
import { IntakeWorkspace } from "./IntakeWorkspace";
import { AffaireTakeoffZone, AFFAIRE_TAKEOFF_ZONE_ID } from "./AffaireTakeoffZone";
import { MarginAnalysisWidget } from "./MarginAnalysisWidget";
import { AffairePersistedProjectDetails } from "./AffairePersistedProjectDetails";
import { toSiteContactDrafts } from "./AffaireProjectDetailsCard";
import { PlansMetresCard } from "./PlansMetresCard";
import {
  shouldRenderPlansSection,
} from "./affaire-workflow";
import { AffaireCreatedOnboardingBanner } from "./AffaireCreatedOnboardingBanner";
import { AffaireHubActionBar, AffaireHubFirstVersionActionBar } from "./AffaireHubActionBar";
import {
  DpgfSourceCard,
  FinancialSummaryCard,
  VersionTimelineCard,
} from "./AffaireHubSections";
import { getAffaireDossierState } from "@/lib/affaires/intake";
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
import { materialRequestsHref } from "@/components/material-requests/format";

import { IntakeAnalysisLaunch } from "./IntakeAnalysisLaunch";
import { AffaireDossierOverview, AffaireWorkbench, affaireSectionFromLocation, type AffaireWorkbenchSection } from "./AffaireWorkbench";
import { buildAffaireJourney } from "./AffaireJourneyPanel.model";
import { IntakeUploadFeedback, useIntakeUploadFeedback } from "./IntakeUploadFeedback";
import { useAffaireDossier } from "./useAffaireDossier";
import { useHubCockpitSuggestions, type HubCockpitInput } from "./useHubCockpitSuggestions";
import "./AffaireWorkbench.css";
import { type AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";
import type { AffaireHubPanel } from "@/lib/affaires/hub-panels";
import { AffaireHubPanelPending, useAffaireHubPanel } from "./AffaireHubPanelRead";

export { DpgfSourceCard, getEstimateMarginSettingsHref } from "./AffaireHubSections";

const AffaireDocumentsDrawer = dynamic(
  () => import("./AffaireDocumentsDrawer").then((module) => module.AffaireDocumentsDrawer),
  { ssr: false },
);

const AffairePilotagePanel = dynamic(
  () => import("./AffaireJourneyPanel").then((module) => module.AffairePilotagePanel),
);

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
  /** A link asked for the takeoff's options (`metreOptions=1`, former launch links), and the plan set it named. */
  takeoffOptionsRequested?: boolean;
  takeoffOptionsPlanSetId?: string | null;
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
 * Démarrage du hub : ni document, ni DPGF lié, ni ligne dans aucune version de l'affaire (décision du 18/10/2026).
 * Une V2 vierge après une V1 chiffrée garde le hub complet, V1 comprise.
 */
export function isAffaireFreshStartState(input: {
  intakeWorkspace: Pick<AffaireIntakeWorkspace, "documents"> | null | undefined;
  dpgfSource: AffaireHubDpgfSourceResult;
  affaireHasLines: boolean;
}) {
  return (
    (input.intakeWorkspace?.documents?.length ?? 0) === 0 &&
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
  summary,
  timeline,
  dpgfSource,
  marginAnalysis,
  approvalSummary,
  approvalJournal,
  directionSignals,
  isReadOnlyReview = false,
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
  finishLineSummary: serverFinishLineSummary,
  cockpitSuggestions: serverCockpitSuggestions,
  cockpitPreferences,
  liveDossier = true,
  takeoffZone = null,
  takeoffContent,
  takeoffDetails = false,
  takeoffOptionsRequested = false,
  takeoffOptionsPlanSetId = null,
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
  const plansSummary = dossier.plansSummary;
  const plansError = dossier.plansFromRead ? undefined : sectionErrors?.plansSummary;
  // Over a read, the suggestions follow the dossier on screen, computed as the server does.
  // The fiche's values as the server answered them: a new object only when they change, so that a render of the hub
  // while the fiche is edited does not throw away what is being typed (its contacts included).
  const projectDetailsValues = useMemo(() => ({
    projectName: summary.project.name,
    clientName: summary.project.clientName ?? "",
    siteAddress: summary.project.siteAddress ?? "",
    siteContacts: toSiteContactDrafts(summary.project.siteContacts),
    reference: summary.project.reference ?? "",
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
  const [documentsOpen, setDocumentsOpen] = useState(false);
  const [documentsRequested, setDocumentsRequested] = useState(false);
  const [addingDocuments, setAddingDocuments] = useState(false);
  const [documentUploadRequest, setDocumentUploadRequest] = useState(0);
  const documentsReturnFocus = useRef<HTMLElement | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [showImportFlow, setShowImportFlow] = useState(false);
  const [activeSection, setActiveSection] = useState<AffaireWorkbenchSection>(() => affaireSectionFromLocation(new URLSearchParams(documentSearchParams.toString()), ""));
  const [journeyRequested, setJourneyRequested] = useState(activeSection === "overview" || activeSection === "submission");
  useEffect(() => {
    if (activeSection === "overview" || activeSection === "submission") setJourneyRequested(true);
  }, [activeSection]);
  const selectSection = useCallback((section: AffaireWorkbenchSection) => {
    setActiveSection(section);
    setDetailsOpen(false);
    const url = new URL(window.location.href);
    url.searchParams.set("view", section);
    for (const key of ["intakeDocument", "intakeFilter", "briefBlock", "briefEntry", "metreOptions", "launchPlanSet", "metreDetails"]) {
      url.searchParams.delete(key);
    }
    url.hash = "";
    if (section === "takeoff") setShowImportFlow(false);
    window.history.pushState(null, "", url);
  }, []);
  const takeoffTabRequested = documentSearchParams.get("view") === "takeoff";
  const takeoffDetailsRequested = documentSearchParams.get("metreDetails") === "1";
  const needsTakeoffContent = !takeoffContent || takeoffDetailsRequested !== takeoffDetails;
  // A refresh streams the requested Métrés content into the workbench after its local tab change.
  useEffect(() => {
    if (takeoffTabRequested && takeoffEnabled && needsTakeoffContent) router.refresh();
  }, [router, takeoffTabRequested, takeoffEnabled, needsTakeoffContent]);
  const openDocuments = useCallback(() => {
    if (document.activeElement instanceof HTMLElement && !document.activeElement.closest(".affaire-documents-drawer")) {
      documentsReturnFocus.current = document.activeElement;
    }
    setDocumentsRequested(true);
    setAddingDocuments(false);
    setDocumentsOpen(true);
  }, []);
  const toast = useToast();
  const { isExpert } = useUiMode();
  const currentVersionId = summary.currentVersion?.id ?? null;
  const acceptedVersionId = summary.acceptedVersion?.id ?? null;
  // Every former « Préparer le métré » of the affaire (the « Plus » menu, the cockpit and its hierarchy, the plans card)
  // leads to the takeoff's zone and focuses it once its section is shown; none of them launches anything.
  const [takeoffZoneFocusRequest, setTakeoffZoneFocusRequest] = useState(0);
  const revealTakeoffZone = useCallback(() => {
    // The import flow takes the place of the sections: leaving it shows the zone (its plans step links here).
    setShowImportFlow(false);
    setDetailsOpen(false);
    setActiveSection((section) => (section === "overview" || section === "estimate" ? section : "overview"));
    setTakeoffZoneFocusRequest((request) => request + 1);
  }, []);
  useEffect(() => {
    if (takeoffZoneFocusRequest === 0) return;
    const zone = document.getElementById(AFFAIRE_TAKEOFF_ZONE_ID);
    zone?.scrollIntoView({ block: "start", behavior: "smooth" });
    zone?.focus({ preventScroll: true });
  }, [takeoffZoneFocusRequest]);

  const [showOnboardingBanner, setShowOnboardingBanner] = useState(false);

  const [editingProject, setEditingProject] = useState(false);
  const [actionsPortalTarget, setActionsPortalTarget] = useState<HTMLDivElement | null>(null);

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
  // Panels behind a closed section, read when it opens; a new server render (its summary) reads them anew.
  const panelRead = <Panel extends AffaireHubPanel,>(panel: Panel, open: boolean) => ({
    projectId: summary.project.id, panel, versionId: currentVersionId, deferred: deferredPanels.includes(panel), open, render: summary,
  });
  const timelinePanel = useAffaireHubPanel(panelRead("timeline", activeSection === "estimate" && !isFreshStartState));
  const marginPanel = useAffaireHubPanel(panelRead("margin", activeSection === "estimate" && !isFreshStartState && isExpert));
  const registerPanel = useAffaireHubPanel(panelRead("register", activeSection === "register" && !isFreshStartState));
  const journalPanel = useAffaireHubPanel(panelRead("journal", activeSection === "submission" && currentVersionId !== null));
  const finishLinePanel = useAffaireHubPanel(panelRead("finish-line", journeyRequested && !isFreshStartState && currentVersionId !== null));
  const finishLineSummary = finishLinePanel.state.status === "loaded" ? finishLinePanel.state.data : serverFinishLineSummary;

  const focusedIntakeDocument = documentSearchParams.get("intakeDocument");
  const focusedIntakeFilter = documentSearchParams.get("intakeFilter");
  const focusedHubQuery = documentSearchParams.toString();
  useEffect(() => {
    const revealLinkedSurface = () => {
      const hash = window.location.hash;
      const params = new URLSearchParams(window.location.search);
      setActiveSection(affaireSectionFromLocation(params, hash));
      if (hash === `#${AFFAIRE_TAKEOFF_ZONE_ID}`) {
        setShowImportFlow(false);
        setDetailsOpen(false);
        setTakeoffZoneFocusRequest((request) => request + 1);
        return;
      }
      const isDetailsLink = ["#brief", "#register", "#approval", "#timeline", "#plans", "#financial", "#finish-line-output", "#finish-line-orders"].includes(hash);
      const isDocumentLink = !isFreshStartState && !isDetailsLink && (hash === "#intake" || params.has("intakeDocument") || params.has("intakeFilter"));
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
    },
    [summary.project.id, openDocuments, revealTakeoffZone],
  );

  const handleOpenCockpitSurface = useCallback(
    (suggestion: CockpitSuggestion) => {
      if (suggestion.target.kind === "navigate") {
        router.push(suggestion.target.href);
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
  const takeoffDossierState = intakeWorkspace ? getAffaireDossierState({
    documents: intakeWorkspace.documents.filter((document) => !document.isBeingDeleted),
    briefStatus: intakeWorkspace.briefDraft?.status ?? null,
  }) : null;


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
  const startIntakeDpgfImport = () => {
    setImportResult(null);
    setIntakeDpgfCandidates((intakeWorkspace?.documents ?? [])
      .filter((document) => !document.isBeingDeleted && document.detectedCategory === "dpgf" &&
        document.classificationStatus === "classified" && document.uploadStatus === "uploaded")
      .map((document) => ({
        documentId: document.documentId,
        fileName: document.fileName,
        label: `${document.fileName}${document.documentPriority === "primary" ? " · principale" : ""}${document.driveSource ? ` · ${document.driveSource.folderName ?? "Drive"} · version ${document.driveSource.revision}` : ""} · copie ${document.documentId.slice(-8)}`,
      })));
    setShowImportFlow(true);
  };


  const journey = buildAffaireJourney({ intakeWorkspace: intakeWorkspace ?? null, dpgfSource, plansSummary: plansSummary ?? null, approvalSummary: approvalSummary ?? null, currentVersion: summary.currentVersion ?? null, lineCount: summary.lineCount, structureMode: summary.structureMode, finishLineSummary, takeoffEnabled, plansError });
  const workbenchToolbar = (
              !showImportFlow ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {summary.versionsCount === 0 ? (
                      <AffaireHubFirstVersionActionBar projectId={summary.project.id} />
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
                        onOpenTakeoffZone={revealTakeoffZone}
                      />
                    ) : null}
                    {commandBarSuggestions.length > 0 && (
                      <>
                        <div aria-hidden="true" className="mx-0.5 h-5 w-px bg-border" />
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
    window.history.replaceState(null, "", url);
    requestAnimationFrame(() => document.getElementById("brief")?.scrollIntoView({ block: "start" }));
  };
  const openDocument = (documentId: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("intakeDocument", documentId);
    url.hash = "intake";
    window.history.pushState(null, "", url);
    openDocuments();
  };


  return (
    <div className={`affaire-workbench${activeSection === "dossier" && detailsOpen ? " is-reviewing-brief" : ""}`} onClickCapture={(event) => {
      const link = (event.target as HTMLElement).closest("a[href]");
      if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const url = new URL(link.getAttribute("href")!, window.location.href);
      if (url.origin !== window.location.origin || url.pathname !== window.location.pathname) return;
      if (url.hash === "#intake" && !isFreshStartState) {
        event.preventDefault();
        if (url.href !== window.location.href) window.history.pushState(null, "", url);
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
        setDetailsOpen(true);
        setActiveSection(affaireSectionFromLocation(url.searchParams, url.hash));
        requestAnimationFrame(() => document.getElementById(url.hash.slice(1))?.scrollIntoView({ block: "start" }));
      }
    }}>
      {intakeWorkspace?.canManageDocuments && intakeWorkspace.uploadId && !isReadOnlyReview ? (
        <PlanDossierSyncNotice projectId={summary.project.id} automatic onSynchronized={(changed) => { if (changed) void dossier.reload(); }} />
      ) : null}

      {/* Breadcrumb + edit actions (portal target while the fiche is edited) */}
      {!isReadOnlyReview && editingProject ? (
        <div className="p-4 flex min-w-0 items-center justify-between gap-2 sm:gap-4">
          <Breadcrumbs
            className="flex-1"
            items={[
              { label: "Affaires", href: "/dashboard/affaires" },
              { label: summary.project.name },
            ]}
          />
          {editingProject ? <div ref={setActionsPortalTarget} /> : null}
        </div>
      ) : null}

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
            setShowImportFlow(true);
          }}
        />
      )}

      {!isReadOnlyReview ? (
        <div>
          <AffairePersistedProjectDetails
            projectId={summary.project.id}
            initialValues={projectDetailsValues}
            editing={editingProject}
            onEditingChange={setEditingProject}
            actionsPortalTarget={actionsPortalTarget}
            compact
            headingContext={<><strong>{journey.stages.find((stage) => stage.key === journey.current)?.label}</strong><span>{summary.currentVersion ? `V${summary.currentVersion.versionNumber} · ${summary.currentVersion.status === "draft" ? "Brouillon" : summary.currentVersion.status === "accepted" ? "Accepté" : summary.currentVersion.status === "sent" ? "Envoyé" : summary.currentVersion.status === "sending" ? "Envoi en cours" : "Archivé"}` : "Aucun devis"}</span></>}
          />
        </div>
      ) : (
        <>
          <PageHeader
            className="mb-4 sm:mb-4"
            title={summary.project.name}
            breadcrumbs={[
              { label: "Affaires", href: "/dashboard/affaires" },
              { label: summary.project.name },
            ]}
          />
          <Alert variant="info" className="mb-4">
            <AlertTitle>Mode revue</AlertTitle>
            <AlertDescription>
              Consultation uniquement : les actions d&apos;édition sont réservées aux ingénieurs.
            </AlertDescription>
          </Alert>
        </>
      )}

      {importResult && (
        <Alert variant="success" className="mb-4 animate-fade-in">
          <div className="flex items-start justify-between gap-3">
            <div>
              <AlertTitle className="text-foreground">Import terminé</AlertTitle>
              <AlertDescription className="mt-0.5 text-xs">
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
      <AffaireWorkbench
        active={activeSection}
        onSelect={selectSection}
        criticalCount={registerSummary?.criticalOpenCount ?? 0}
        showTakeoff={takeoffEnabled && !isReadOnlyReview}
        purchasingHref={materialRequestsHref(summary.project.id)}
      >
        {activeSection === "takeoff" ? (
          !needsTakeoffContent ? takeoffContent : <p className="text-sm text-muted-foreground" role="status">
            {takeoffEnabled ? "Chargement des métrés…" : "Les métrés sont indisponibles pour cette affaire."}
          </p>
        ) : null}
        {!showImportFlow && ((isFreshStartState && activeSection === "register") || ((isFreshStartState || !summary.currentVersion) && activeSection === "submission")) ? <section className="affaire-workbench-intro" aria-label={activeSection === "register" ? "Suivi du dossier" : "Préparation de la remise"}>
          <h2>{activeSection === "register" ? "Points à traiter" : "Préparer la remise"}</h2>
          <p>{activeSection === "register" ? "Ajoutez les pièces et précisez le périmètre du dossier pour organiser les points à suivre." : "Le devis n’est pas encore chiffré. Préparez le dossier et ses lignes avant la validation et l’envoi."}</p>
          <Button className="mt-5" variant="outline" onClick={() => selectSection("dossier")}>Ouvrir le dossier</Button>
        </section> : null}
        {!showImportFlow && !documentsOpen && intakeWorkspace && (activeSection === "dossier" || activeSection === "overview") &&
          <IntakeAnalysisLaunch workspace={intakeWorkspace} canManage={Boolean(intakeWorkspace.canManageDocuments && !isReadOnlyReview)} onReload={dossier.reload} />}
        {!showImportFlow && !isFreshStartState ? <div hidden={activeSection !== "dossier" || detailsOpen}>
          <AffaireDossierOverview
            workspace={intakeWorkspace}
            clientName={summary.project.clientName}
            registerSummary={registerSummary}
            registerEntries={registerPage?.items ?? []}
            isReadOnly={isReadOnlyReview}
            onOpenDocuments={openDocuments}
            onAddDocuments={() => { openDocuments(); setAddingDocuments(true); setDocumentUploadRequest((request) => request + 1); }}
            onOpenDocument={openDocument}
            onReviewBrief={reviewBrief}
            onOpenRegister={() => selectSection("register")}
            estimateHref={summary.currentVersion ? `/dashboard/estimates/${summary.currentVersion.id}${isReadOnlyReview || summary.currentVersion.status !== "draft" ? "" : "/edit"}` : isReadOnlyReview ? null : `/dashboard/estimates/new?projectId=${summary.project.id}`}
            versionLabel={summary.currentVersion ? `V${summary.currentVersion.versionNumber}${summary.lineCount === 0 ? " non chiffrée" : " · " + summary.lineCount + " lignes"}` : "Aucun devis"}
          />
        </div> : null}
      {/* Unified Import Flow (full-width, replaces grid when active) */}
      {showImportFlow ? (
        <UnifiedImportFlow
          projectId={summary.project.id}
          intakeDpgfCandidates={intakeDpgfCandidates}
          takeoffEnabled={takeoffEnabled}
          takeoffLaunchActive={takeoffZone ? takeoffZone.active : null}
          onCancel={() => setShowImportFlow(false)}
          onComplete={handleImportComplete}
        />
      ) : (
        <>
          <div hidden={activeSection !== "estimate" && activeSection !== "overview"}>
          {/* The takeoff's one place on the affaire, also without any estimate version (lot 2). */}
          {takeoffEnabled && liveDossier ? (
            <div className="mb-4">
              <AffaireTakeoffZone
                key={takeoffOptionsRequested ? takeoffOptionsPlanSetId ?? "options" : "status"}
                projectId={summary.project.id}
                initialData={takeoffZone}
                dossier={takeoffDossierState}
                planFileCount={plansSummary?.planFileCount ?? 0}
                canOperate={!isReadOnlyReview}
                currentVersion={summary.currentVersion
                  ? { id: summary.currentVersion.id, status: summary.currentVersion.status, versionNumber: summary.currentVersion.versionNumber }
                  : null}
                availableVersions={projectVersions}
                plansContext={plansSummary ?? null}
                initialOptionsOpen={takeoffOptionsRequested}
                initialPlanSetId={takeoffOptionsPlanSetId}
                onReviewBrief={reviewBrief}
                onOpenDocuments={openDocuments}
                onAddDocuments={() => { openDocuments(); setAddingDocuments(true); setDocumentUploadRequest((request) => request + 1); }}
                onChanged={() => { router.refresh(); void dossier.reload(); }}
              />
            </div>
          ) : null}
          </div>
          <div hidden={isFreshStartState ? activeSection !== "overview" && activeSection !== "dossier" : activeSection !== "overview" && activeSection !== "submission"}>
          {isFreshStartState ? (
            <AffaireEmptyDossierStep
              projectId={summary.project.id}
              manualEstimateHref={summary.currentVersion ? `/dashboard/estimates/${summary.currentVersion.id}/edit?entry=manual` : `/dashboard/estimates/new?projectId=${summary.project.id}`}
            />
          ) : journeyRequested && finishLinePanel.state.status === "loading" ? (
            <div className="mt-4">
              <AffaireHubPanelPending state={finishLinePanel.state} onRetry={finishLinePanel.retry}
                loading="Chargement du pilotage de l’affaire…" failure="Impossible de vérifier la remise et les commandes" />
            </div>
          ) : journeyRequested ? (
            <div className="mt-4 space-y-4">
              {/* A failed read leaves the pilotage as the page shows it when the finish line cannot be read. */}
              <AffaireHubPanelPending state={finishLinePanel.state} onRetry={finishLinePanel.retry}
                loading="Chargement du pilotage de l’affaire…" failure="Impossible de vérifier la remise et les commandes" />
              <AffairePilotagePanel
                workspaceView={activeSection === "submission" ? "submission" : "overview"}
                projectId={summary.project.id}
                projectName={summary.project.name}
                intakeWorkspace={intakeWorkspace ?? null}
                dpgfSource={dpgfSource}
                plansSummary={plansSummary ?? null}
                registerSummary={registerSummary ?? null}
                approvalSummary={approvalSummary ?? null}
                currentVersion={
                  summary.currentVersion
                    ? {
                        id: summary.currentVersion.id,
                        status: summary.currentVersion.status,
                        versionNumber: summary.currentVersion.versionNumber,
                        updatedAt: summary.currentVersion.updatedAt,
                      }
                    : null
                }
                lineCount={summary.lineCount}
                structureMode={summary.structureMode ?? null}
                finishLineSummary={finishLineSummary ?? null}
                takeoffEnabled={takeoffEnabled}
                plansError={plansError}
                onOpenDocuments={openDocuments}
                studyContent={
                  <AffaireFlowHierarchyPanel
              projectId={summary.project.id}
              hubReadiness={summary.hubReadiness ?? null}
              currentVersion={summary.currentVersion ?? null}
              versionZeroSummary={versionZeroSummary}
              takeoffEnabled={takeoffEnabled}
              plansSummary={plansSummary ?? null}
              intakeWorkspace={intakeWorkspace ?? null}
              dpgfSource={dpgfSource}
              registerSummary={registerSummary ?? null}
              finishLineSummary={finishLineSummary ?? null}
              structureMode={summary.structureMode ?? null}
              cockpitSuggestions={visibleCockpitSuggestions}
              preparationIsNextStep={dominantFlowIntent === "analyze_plans"}
              onExecuteSuggestion={handleExecuteCockpitSuggestion}
              onImportDpgf={isReadOnlyReview || !intakeWorkspace?.canManageDocuments ? undefined : startIntakeDpgfImport}
            />
                }
                hiddenExceptionIds={hiddenPilotageExceptionIds}
                onOpenSurface={
                  isReadOnlyReview
                    ? undefined
                    : (surfaceId) => {
                        openHubSurface(surfaceId);
                      }
                }
              />
            </div>
          ) : null}

          </div>
          {directionSignals && directionSignals.alerts.length > 0 ? (
            <div className="mt-4">
              <RiskAlertBanner alerts={directionSignals.alerts} compact />
            </div>
          ) : null}

          <div className="space-y-5">
            <div className="contents">
              {isFreshStartState && intakeWorkspace !== undefined && (
                <div id="intake" className="scroll-mt-24" hidden={activeSection !== "dossier"}>
                  <IntakeWorkspace
                    projectId={summary.project.id}
                    workspace={intakeWorkspace}
                    entryMode={isFreshStartState}
                    onUploadEvent={uploadFeedback.onUploadEvent}
                    onReload={dossier.reload}
                    hideAddFilesAction={intakeWorkspacePresentation.hideAddFilesAction}
                    hideMissingPiecesAction={intakeWorkspacePresentation.hideMissingPiecesAction}
                    dpgfAlreadyImported={dpgfSource !== null}
                    plansSynced={(plansSummary?.planSetCount ?? 0) > 0}
                  />
                </div>
              )}
              {!isFreshStartState && intakeWorkspace !== undefined && (
                <div id="brief" hidden={activeSection !== "dossier" || !detailsOpen} className="scroll-mt-24">
                  <BriefDraftCard
                    key={summary.project.id}
                    projectId={summary.project.id}
                    briefDraft={intakeWorkspace?.briefDraft ?? null}
                    hasPlans={Boolean(intakeWorkspace && !intakeWorkspace.missingPieces.some((piece) => piece.code === "missing_plans"))}
                    isReadOnly={isReadOnlyReview}
                    onOpenDocuments={openDocuments}
                    onBackToDossier={() => {
                      selectSection("dossier");
                      requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".affaire-review-brief")?.focus());
                    }}
                  />
                </div>
              )}
              <div hidden={activeSection !== "estimate"} className="space-y-5">
              {!isReadOnlyReview ? workbenchToolbar : null}
              {!isFreshStartState ? (
                <FinancialSummaryCard
                  summary={summary}
                  canEditMargin={
                    !isReadOnlyReview && summary.currentVersion?.status === "draft"
                  }
                />
              ) : null}
              {!isFreshStartState && isExpert && (marginPanel.state.status === "server" || marginPanel.state.status === "loaded" ? (<>
                <AffaireHubPanelPending state={marginPanel.state} onRetry={marginPanel.retry}
                  loading="Chargement de l’analyse de marge…" failure="Impossible de charger l’analyse de marge" />
                <MarginAnalysisWidget
                  data={(marginPanel.state.status === "loaded" ? marginPanel.state.data : marginAnalysis) ?? null}
                  errorMessage={marginPanel.state.status === "loaded" ? undefined : sectionErrors?.marginAnalysis}
                />
              </>) : (
                <AffaireHubPanelPending state={marginPanel.state} onRetry={marginPanel.retry}
                  loading="Chargement de l’analyse de marge…" failure="Impossible de charger l’analyse de marge" />
              ))}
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
                          setShowImportFlow(true);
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
                {registerPanel.state.status === "loaded" ? (<>
                  <AffaireHubPanelPending state={registerPanel.state} onRetry={registerPanel.retry}
                    loading="Chargement du registre…" failure="Impossible de charger le registre" />
                  <AffaireRegisterCard
                    projectId={summary.project.id}
                    versionId={summary.currentVersion?.id ?? null}
                    registerPage={registerPanel.state.data.page}
                    scopeOptions={registerPanel.state.data.scopeOptions}
                    summary={registerPanel.state.data.page.summary}
                    timelineEvents={registerPanel.state.data.page.timeline}
                    isReadOnly={isReadOnlyReview}
                  />
                </>) : registerPanel.state.status === "server" || registerPanel.state.status === "idle" ? (
                  // Until « Points à traiter » opens, its card keeps the first response's entries (without their history).
                  <AffaireRegisterCard
                    projectId={summary.project.id}
                    versionId={summary.currentVersion?.id ?? null}
                    registerPage={registerPage ?? null}
                    scopeOptions={registerScopeOptions ?? { lots: [], lines: [] }}
                    summary={registerSummary ?? null}
                    timelineEvents={registerTimeline ?? []}
                    isReadOnly={isReadOnlyReview}
                    errorMessage={sectionErrors?.register}
                  />
                ) : (
                  <AffaireHubPanelPending state={registerPanel.state} onRetry={registerPanel.retry}
                    loading="Chargement du registre…" failure="Impossible de charger le registre" />
                )}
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
              {summary.currentVersion && journalPanel.state.status === "loaded" && journalPanel.state.data ? (
                <div hidden={activeSection !== "submission"} className="mt-5">
                  <AffaireHubPanelPending state={journalPanel.state} onRetry={journalPanel.retry}
                    loading="Chargement du journal de décision…" failure="Impossible de charger le journal de décision" />
                  <EstimateApprovalDecisionJournalCard
                  versionId={summary.currentVersion.id}
                  initialJournal={journalPanel.state.data}
                /></div>
              ) : summary.currentVersion && journalPanel.state.status === "server" && approvalJournal ? (
                <div hidden={activeSection !== "submission"} className="mt-5"><EstimateApprovalDecisionJournalCard
                  versionId={summary.currentVersion.id}
                  initialJournal={approvalJournal}
                /></div>
              ) : (
                <div hidden={activeSection !== "submission"} className="mt-5">
                  <AffaireHubPanelPending state={journalPanel.state} onRetry={journalPanel.retry}
                    loading="Chargement du journal de décision…" failure="Impossible de charger le journal de décision" />
                </div>
              )}
              {/* Plans: moved up in sidebar (Recommendation #23) */}
              {shouldRenderPlansSection({
                takeoffEnabled,
                planSetCount: plansSummary?.planSetCount,
                plansErrorMessage: plansError,
              }) ? (
                <div id="plans" className="scroll-mt-24" hidden={activeSection !== "estimate"}>
                  <PlansMetresCard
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

      {documentsRequested && intakeWorkspace ? (
        <AffaireDocumentsDrawer
          documentScope={`${focusedIntakeDocument ?? ""}:${focusedIntakeFilter ?? ""}`}
          uploadRequestId={documentUploadRequest}
          initialAddFiles={addingDocuments}
          uploadFeedback={uploadFeedback}
          onReload={dossier.reload}
          returnFocus={documentsReturnFocus}
          open={documentsOpen}
          onOpenChange={(open) => {
            setDocumentsOpen(open);
            if (!open && documentSearchParams.has("briefBlock")) {
              setDetailsOpen(true);
              setActiveSection("dossier");
              const params = new URLSearchParams(documentSearchParams.toString());
              for (const key of ["intakeDocument", "briefBlock", "briefEntry"]) params.delete(key);
              window.history.replaceState(null, "", `/dashboard/affaires/${summary.project.id}${params.size ? `?${params}` : ""}#brief`);
            }
          }}
          projectId={summary.project.id}
          projectName={summary.project.name}
          workspace={intakeWorkspace}
          canManage={Boolean(intakeWorkspace.canManageDocuments && !isReadOnlyReview)}
          onOverview={(anchor) => {
            setDocumentsOpen(false);
            if (anchor) {
              setActiveSection(affaireSectionFromLocation(new URLSearchParams(), `#${anchor}`));
              setDetailsOpen(true);
              requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({ block: "start" }));
            }
          }}
          onImportDpgf={(documentId) => {
            const document = intakeWorkspace.documents.find((item) => item.documentId === documentId && !item.isBeingDeleted && item.uploadStatus === "uploaded" && item.classificationStatus === "classified" && item.detectedCategory === "dpgf");
            if (!document || isReadOnlyReview || !intakeWorkspace.canManageDocuments) return;
            setIntakeDpgfCandidates([{ documentId, fileName: document.fileName, label: document.fileName }]);
            setDocumentsOpen(false);
            setImportResult(null);
            setShowImportFlow(true);
          }}
        />
      ) : null}

    </div>
  );
}
