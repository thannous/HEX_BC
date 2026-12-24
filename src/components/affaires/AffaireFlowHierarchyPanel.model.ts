import {
  isAffaireIntakeDocumentNeedingReview,
  isAffaireIntakeDocumentProcessing,
  isAffaireIntakePrimaryEligibleKind,
} from "@/lib/affaires/intake";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import type { AffaireHubDpgfSourceResult, AffaireHubFinishLineSummaryResult, AffaireHubSummaryResult } from "@/lib/affaires/server";
import type { CockpitSuggestion } from "@/lib/cockpit/suggestions";
import type { VersionZeroDraftSummary } from "@/lib/estimates/editor-read-contracts";
import { isEstimateAiDraftEnabled } from "@/lib/estimates/ai-draft-availability";
import { type AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";

import { resolveSubmissionReadiness } from "./AffairePilotagePanel.logic";

export type AffaireFlowHierarchyPanelProps = {
  projectId: string;
  hubReadiness?: AffaireHubSummaryResult["hubReadiness"];
  dpgfSource?: AffaireHubDpgfSourceResult;
  currentVersion: AffaireHubSummaryResult["currentVersion"] | null;
  versionZeroSummary?: VersionZeroDraftSummary | null;
  takeoffEnabled?: boolean;
  plansSummary?: AffaireHubPlansSummaryData | null;
  intakeWorkspace?:
    | (Pick<AffaireIntakeWorkspace, "missingPieces" | "documents"> & {
        briefDraft?: AffaireIntakeWorkspace["briefDraft"];
        briefOutdated?: boolean;
      })
    | null;
  finishLineSummary?: AffaireHubFinishLineSummaryResult | null;
  structureMode?: AffaireHubSummaryResult["structureMode"];
  cockpitSuggestions?: CockpitSuggestion[];
  preparationIsNextStep?: boolean;
  onExecuteSuggestion?: (suggestion: CockpitSuggestion) => void;
  /** TI-670 : ouvre l'import structuré sur les DPGF classées du dossier. Absent en lecture seule. */
  onImportDpgf?: () => void;
};

export type AffaireFlowPanelAction = { key: string; label: string; variant: "primary" | "ghost" } & (
  | { kind: "suggestion"; suggestion: CockpitSuggestion }
  | { kind: "href"; href: string }
);

function hasExplicitMissingPrimary(documents: NonNullable<AffaireFlowHierarchyPanelProps["intakeWorkspace"]>["documents"], category: "dpgf" | "cctp") {
  const docsInCategory = documents.filter((document) => document.detectedCategory === category);
  if (docsInCategory.length < 2) {
    return false;
  }

  return !docsInCategory.some((document) => document.documentPriority === "primary");
}

export function ensureDocumentPriorities(documents: NonNullable<AffaireFlowHierarchyPanelProps["intakeWorkspace"]>["documents"]) {
  const hasExplicitPrimary = new Set<string>();

  for (const document of documents) {
    if (isAffaireIntakePrimaryEligibleKind(document.detectedCategory) && document.documentPriority === "primary") {
      hasExplicitPrimary.add(document.detectedCategory);
    }
  }

  const inferredPrimaryByCategory = new Set<string>();

  return documents.map((document) => {
    if (!isAffaireIntakePrimaryEligibleKind(document.detectedCategory)) {
      return {
        ...document,
        documentPriority: document.documentPriority ?? "secondary",
      };
    }

    if (document.documentPriority) {
      return document;
    }

    if (!hasExplicitPrimary.has(document.detectedCategory) && !inferredPrimaryByCategory.has(document.detectedCategory)) {
      inferredPrimaryByCategory.add(document.detectedCategory);
      return {
        ...document,
        documentPriority: "primary" as const,
      };
    }

    return {
      ...document,
      documentPriority: "secondary" as const,
    };
  });
}

function toSuggestionAction(suggestion: CockpitSuggestion, variant: AffaireFlowPanelAction["variant"] = "primary"): AffaireFlowPanelAction {
  return {
    kind: "suggestion",
    key: suggestion.actionId,
    // The takeoff has one place on the affaire, its zone: this action leads there and launches nothing.
    label: suggestion.intent === "analyze_plans" ? "Voir l’état du métré" : suggestion.label,
    suggestion,
    variant,
  };
}

function toHrefAction(key: string, label: string, href: string, variant: AffaireFlowPanelAction["variant"] = "primary"): AffaireFlowPanelAction {
  return { kind: "href", key, label, href, variant };
}

export function buildManualEstimateHref(input: { projectId: string; currentVersion: AffaireFlowHierarchyPanelProps["currentVersion"] }) {
  if (input.currentVersion?.status === "draft") {
    return `/dashboard/estimates/${input.currentVersion.id}/edit?entry=manual`;
  }

  return `/dashboard/estimates/new?projectId=${input.projectId}`;
}

/**
 * TI-670 : une DPGF n'est « Importée » que si un import de l'affaire est terminé. Une pièce classée DPGF
 * sans import, ou dont l'import a échoué, garde son action d'import.
 */
export function isDpgfSourceImported(dpgfSource: AffaireFlowHierarchyPanelProps["dpgfSource"]) {
  return dpgfSource?.importStatus === "completed";
}

export function isReadyLinkedDpgfSource(dpgfSource: AffaireFlowHierarchyPanelProps["dpgfSource"]) {
  return Boolean(
    dpgfSource &&
    dpgfSource.importStatus === "completed" &&
    (dpgfSource.mappingStatus === null || dpgfSource.mappingStatus === "validated" || dpgfSource.mappingStatus === "applied") &&
    dpgfSource.mappedRowCount > 0,
  );
}

/** The next action on the estimate's base, the other ways on, and what stands in the way. */
export function buildAffaireFlowPanelModel(input: Readonly<AffaireFlowHierarchyPanelProps>) {
  const suggestions = input.cockpitSuggestions ?? [];
  const documents = ensureDocumentPriorities(input.intakeWorkspace?.documents ?? []);
  const missingPieces = input.intakeWorkspace?.missingPieces ?? [];
  const criticalMissingPieces = missingPieces.filter((piece) => piece.severity === "critical");
  const planExceptionCount = input.plansSummary?.exceptionCount ?? 0;
  const submissionStatus = resolveSubmissionReadiness(input.finishLineSummary)?.status;
  const processingCount = documents.filter((document) => isAffaireIntakeDocumentProcessing(document)).length;
  const needsReview = documents.some((document) => isAffaireIntakeDocumentNeedingReview(document));
  const briefDraft = input.intakeWorkspace?.briefOutdated ? null : input.intakeWorkspace?.briefDraft ?? null;

  const byIntent = (intent: CockpitSuggestion["intent"]) => suggestions.find((suggestion) => suggestion.intent === intent);
  const byActionId = (actionId: string) => suggestions.find((suggestion) => suggestion.actionId === actionId);
  const addPiecesSuggestion = byIntent("add_missing_pieces") ?? byIntent("add_files");
  const reviewIntakeSuggestion = byIntent("review_intake");
  const confirmBriefSuggestion = byIntent("confirm_brief");
  const analyzePlansSuggestion = byIntent("analyze_plans");
  const generateStructureSuggestion = byIntent("generate_structure");
  const continueHybridSuggestion = byIntent("continue_hybrid");
  const viewExceptionsSuggestion = byIntent("view_exceptions");
  const prepareValidationSuggestion = byIntent("prepare_validation");
  const clarificationSuggestion = byActionId("list-clarifications");
  const revalidationSuggestion = byActionId("review-revalidation");
  const hasDriver = (...codes: string[]) => input.hubReadiness?.drivers.some((driver) => codes.includes(driver.code)) ?? false;

  const affaireHref = `/dashboard/affaires/${input.projectId}`;
  const manualEstimateHref = buildManualEstimateHref(input);
  const reviewAction = reviewIntakeSuggestion
    ? toSuggestionAction(reviewIntakeSuggestion)
    : toHrefAction("review-intake-fallback", "Confirmer les pièces", `${affaireHref}?intakeFilter=a_revoir#intake`);
  const completeAction = addPiecesSuggestion
    ? toSuggestionAction(addPiecesSuggestion)
    : toHrefAction("missing-intake-fallback", "Compléter le dossier", `${affaireHref}#intake`);
  const briefAction = confirmBriefSuggestion
    ? toSuggestionAction(confirmBriefSuggestion)
    : toHrefAction("confirm-brief-fallback", "Confirmer le brief", `${affaireHref}#brief`);

  const standalonePreparationIsNextStep = Boolean(
    input.preparationIsNextStep && analyzePlansSuggestion && input.takeoffEnabled && input.currentVersion &&
    (input.plansSummary?.planFileCount ?? 0) > 0 && planExceptionCount === 0 &&
    !needsReview && processingCount === 0 &&
    documents.every((document) => document.detectedCategory === "plans")
  );
  const showEmptyUploadCard = documents.length === 0 && missingPieces.length === 0 && !standalonePreparationIsNextStep;

  let stage: "dossier" | "processing" | "structure" | "plans" | "open" = "open";
  let primaryAction: AffaireFlowPanelAction | null = null;
  if (standalonePreparationIsNextStep && analyzePlansSuggestion) {
    stage = "plans";
    primaryAction = toSuggestionAction(analyzePlansSuggestion);
  } else if (showEmptyUploadCard || (processingCount > 0 && processingCount === documents.length)) {
    stage = "processing";
  } else if (needsReview) {
    stage = "dossier";
    primaryAction = reviewAction;
  } else if (hasExplicitMissingPrimary(documents, "dpgf") || hasExplicitMissingPrimary(documents, "cctp")) {
    stage = "dossier";
  } else if (criticalMissingPieces.length > 0) {
    stage = "dossier";
    primaryAction = completeAction;
  } else if (missingPieces.length > 0) {
    primaryAction = toHrefAction("manual-estimate",
      (input.structureMode?.lineCount ?? 0) > 0 ? "Ouvrir le devis" : "Démarrer sur une page blanche", manualEstimateHref);
  } else if (confirmBriefSuggestion || briefDraft?.status === "a_confirmer") {
    stage = "dossier";
    primaryAction = briefAction;
  } else if (input.hubReadiness?.status === "not_ready") {
    stage = "dossier";
    primaryAction = hasDriver("review_pending") ? reviewAction : hasDriver("brief_missing", "brief_to_confirm") ? briefAction : completeAction;
  } else if (hasDriver("revalidation_required") && revalidationSuggestion) {
    primaryAction = toSuggestionAction(revalidationSuggestion);
  } else if (hasDriver("client_clarification") && clarificationSuggestion) {
    primaryAction = toSuggestionAction(clarificationSuggestion);
  } else if (continueHybridSuggestion) {
    stage = "structure";
    primaryAction = toSuggestionAction(continueHybridSuggestion);
  } else if (isReadyLinkedDpgfSource(input.dpgfSource) && input.currentVersion?.status === "draft" &&
    (!input.structureMode || input.structureMode.mode === "not_started")) {
    stage = "structure";
    primaryAction = toHrefAction("import-dpgf-base", "Importer la DPGF", `/dashboard/estimates/${input.currentVersion.id}/edit`);
  } else if (planExceptionCount > 0 && viewExceptionsSuggestion) {
    stage = "plans";
    primaryAction = toSuggestionAction(viewExceptionsSuggestion);
  } else if (analyzePlansSuggestion) {
    stage = "plans";
    primaryAction = toSuggestionAction(analyzePlansSuggestion);
  } else if (generateStructureSuggestion) {
    stage = "structure";
    primaryAction = toSuggestionAction(generateStructureSuggestion);
  } else if (prepareValidationSuggestion) {
    primaryAction = toSuggestionAction(prepareValidationSuggestion);
  } else if (submissionStatus === "ready" || submissionStatus === "warning") {
    primaryAction = toHrefAction("finish-line-output", "Ouvrir la sortie devis", "#finish-line-output");
  } else if (input.takeoffEnabled && (input.plansSummary?.planSetCount ?? 0) > 0) {
    primaryAction = toHrefAction("plans", "Ouvrir les plans", `${affaireHref}/plans`);
  }

  const blockers = showEmptyUploadCard || standalonePreparationIsNextStep
    ? []
    : [...new Set([
        ...(stage === "dossier" ? [] : criticalMissingPieces.map((piece) => piece.label)),
        ...(planExceptionCount > 0
          ? [`${planExceptionCount} écart${planExceptionCount > 1 ? "s" : ""} majeur${planExceptionCount > 1 ? "s" : ""} sur les métrés`]
          : []),
      ])].slice(0, 3);

  const allowSecondaryAides = stage === "open" && primaryAction?.key !== "review-revalidation" && primaryAction?.key !== "list-clarifications";
  const aides: AffaireFlowPanelAction[] = [];
  if (standalonePreparationIsNextStep) {
    aides.push(toHrefAction("complete-dossier", "Compléter le dossier si besoin", `${affaireHref}#intake`, "ghost"));
  }
  if ((allowSecondaryAides || stage === "structure") && primaryAction?.key !== "manual-estimate" &&
    !primaryAction?.label.toLowerCase().includes("hybride")) {
    aides.push(toHrefAction("manual-estimate", "Continuer en manuel", manualEstimateHref, "ghost"));
  }
  if (allowSecondaryAides && clarificationSuggestion) {
    aides.push(toSuggestionAction(clarificationSuggestion, "ghost"));
  }
  if (allowSecondaryAides && generateStructureSuggestion) {
    aides.push(toSuggestionAction(generateStructureSuggestion, "ghost"));
  } else if (
    allowSecondaryAides &&
    input.currentVersion?.status === "draft" &&
    isEstimateAiDraftEnabled() &&
    (input.versionZeroSummary?.activeDraft || (!input.intakeWorkspace?.briefOutdated && input.versionZeroSummary?.canGenerate))
  ) {
    aides.push(toHrefAction("version-zero", input.versionZeroSummary?.activeDraft ? "Revoir la version zéro" : "Ouvrir la version zéro",
      `/dashboard/estimates/${input.currentVersion.id}/edit?openVersionZero=1`, "ghost"));
  }
  if (allowSecondaryAides && analyzePlansSuggestion) {
    aides.push(toSuggestionAction(analyzePlansSuggestion, "ghost"));
  } else if (allowSecondaryAides && input.takeoffEnabled && primaryAction?.key !== "plans" && (input.plansSummary?.planSetCount ?? 0) > 0) {
    aides.push(toHrefAction("open-plans", "Ouvrir les plans", `${affaireHref}/plans`, "ghost"));
  }

  return { showEmptyUploadCard, primaryAction, blockers, aides };
}
