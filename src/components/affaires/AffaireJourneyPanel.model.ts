import { dossierDocumentState } from "@/lib/affaires/document-triage";
import type { AffaireHubFinishLineSummaryResult } from "@/lib/affaires/server";
import type { EstimateApprovalSummary } from "@/lib/estimates/approval-types";
import type {
  AffairePilotageCurrentVersion,
  AffairePilotageStructureMode,
  AffairePilotageWorkspace,
} from "./AffairePilotagePanel.logic";
import type { AffaireHubDpgfSourceResult } from "@/lib/affaires/server";
import { type AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";

export type JourneyStage = "cadrage" | "etude" | "remise" | "achats";
export type JourneyInput = {
  intakeWorkspace: AffairePilotageWorkspace;
  dpgfSource: AffaireHubDpgfSourceResult;
  plansSummary: AffaireHubPlansSummaryData | null;
  approvalSummary: EstimateApprovalSummary | null;
  currentVersion: AffairePilotageCurrentVersion;
  lineCount: number;
  totalHtCents?: number | null;
  structureMode?: AffairePilotageStructureMode;
  finishLineSummary?: AffaireHubFinishLineSummaryResult | null;
  takeoffEnabled?: boolean;
  plansError?: string;
  revealPurchases?: boolean;
};

/** Presentation only. Sending, approval and purchase writes keep their server gates. */
export function buildAffaireJourney(input: JourneyInput) {
  const documents = input.intakeWorkspace?.documents ?? [];
  const states = documents.map(dossierDocumentState);
  const waitingCount = states.filter(state => state === "awaiting_launch").length;
  const reviewCount = states.filter(state => state === "review").length;
  const processingCount = states.filter(state => state === "processing").length;
  const briefConfirmed = !input.intakeWorkspace?.briefOutdated && input.intakeWorkspace?.briefDraft?.status === "confirme";
  const issued = input.currentVersion?.status === "sending" || input.currentVersion?.status === "sent" || input.currentVersion?.status === "accepted" || input.currentVersion?.status === "archived";
  const accepted = input.currentVersion?.status === "accepted";
  const order = input.finishLineSummary?.readyToOrder;
  // Existing transfers remain discoverable, including on a historical draft.
  const showPurchases = Boolean(input.currentVersion && input.revealPurchases) || (order?.counts?.transferredLines ?? 0) > 0 ||
    (accepted && (order?.counts == null || order.counts.totalSupplierLines > 0));
  const structureReady = input.lineCount > 0 && input.structureMode?.mode !== "needs_update" &&
    (input.structureMode?.unsupportedLineCount ?? 0) === 0;
  const jobStatus = input.plansSummary?.latestJob?.status ?? "";
  const takeoffNeedsWork = Boolean(input.plansError) || ["queued", "processing", "provider_pending"].includes(jobStatus) ||
    (Boolean(input.takeoffEnabled) && (input.plansSummary?.planSetCount ?? 0) > 0 &&
      (["action_required", "review_required"].includes(jobStatus) || (input.plansSummary?.exceptionCount ?? 0) > 0));
  // Legacy estimates with no intake do not acquire an artificial brief requirement.
  const linkedDpgfReady = input.dpgfSource?.importStatus === "completed" &&
    [null, "validated", "applied"].includes(input.dpgfSource.mappingStatus);
  const cadrageReady = input.intakeWorkspace !== null && (documents.length === 0
    ? input.lineCount > 0 || linkedDpgfReady || (input.plansSummary?.planFileCount ?? 0) > 0
    : reviewCount === 0 && processingCount === 0 && waitingCount === 0 && briefConfirmed);
  const canShowOutput = issued || (cadrageReady && structureReady && !takeoffNeedsWork);
  const readiness = input.finishLineSummary?.versionId === input.currentVersion?.id ? input.finishLineSummary?.readyToSend : null;
  // A tenant may allow sending with a warning. A missing supply cost still qualifies the displayed total.
  const draftChecks = input.currentVersion?.status === "draft" && input.lineCount > 0 ? [
    ...(readiness?.blockingFlags ?? []).filter(flag => flag.category === "estimate_quality" || flag.category === "pdf"),
    ...(readiness?.warningFlags ?? []).filter(flag => flag.key === "missing_price"),
  ] : [];
  // A sent or accepted version may lack purchase prices too: its margin is no more reliable than a draft's.
  const missingPrices = [...readiness?.blockingFlags ?? [], ...readiness?.warningFlags ?? []]
    .find(flag => flag.key === "missing_price")?.count ?? 0;
  const needsPricing = input.lineCount > 0 && (input.totalHtCents === 0 ||
    Boolean(readiness?.blockingFlags?.some(flag => flag.category === "estimate_quality")));
  const readyForClient = canShowOutput && !needsPricing && (readiness?.status === "ready" || readiness?.status === "warning");
  const current: JourneyStage = showPurchases && accepted ? "achats"
    : issued ? "remise" : !cadrageReady ? "cadrage" : !canShowOutput || needsPricing ? "etude" : "remise";
  const stages = [
    { key: "cadrage" as const, label: "Cadrage" as const, description: "Documents, périmètre et brief" },
    { key: "etude" as const, label: "Étude" as const, description: "Structure, métrés et prix" },
    { key: "remise" as const, label: "Remise" as const, description: "Validation, PDF et email client" },
    ...(showPurchases ? [{ key: "achats" as const, label: "Achats" as const, description: "Brouillons de commandes fournisseurs" }] : []),
  ];
  return { current, draftChecks, missingPrices, briefOutdated: Boolean(input.intakeWorkspace?.briefOutdated), needsPricing, readyForClient, stages, waitingCount, reviewCount, processingCount, briefConfirmed, canShowOutput, showPurchases, issued, accepted };
}
