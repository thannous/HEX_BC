import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { approveEstimateDirectlyAction, submitEstimateForReviewAction } from "@/app/dashboard/_actions/estimate-approval";
import type { EstimateApprovalSummary } from "@/lib/estimates/approval-types";
import { EstimateApprovalActions } from "./EstimateApprovalActions";
import { EstimateApprovalSection } from "./EstimateApprovalSection";
import { EstimateApprovalSummaryCard } from "./EstimateApprovalSummaryCard";
import { EstimateSendBlockerList } from "./EstimateSendBlockers";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const toast = { success: vi.fn(), error: vi.fn() };
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => toast }));
vi.mock("@/app/dashboard/_actions/estimate-approval", () => ({
  approveEstimateDirectlyAction: vi.fn(),
  submitEstimateForReviewAction: vi.fn(),
  decideEstimateApprovalAction: vi.fn(),
  updateEstimateReviewCorrectionItemStatusAction: vi.fn(),
}));

const path = "/dashboard/estimates/test";
const reason = "Le montant de 7 000 € dépasse le seuil de 5 000 €.";
const summary: EstimateApprovalSummary = {
  approvalStatus: "required", requiresApproval: true, evaluatedAt: "2026-06-01T09:00:00Z",
  reasons: [{
    ruleId: "amount", label: "Seuil montant HT", signalKey: "total_ht_cents",
    actualValue: 700000, thresholdValue: 500000, action: "require_approval", sourceState: "ready",
    approvalStatus: "missing", approvalId: null, approvalCreatedAt: null, approvalDecidedAt: null, message: reason,
  }],
  latestDecision: null, unavailableSignals: [], activeCycle: null, reviewHistory: [],
  permissions: { canPrepareRequest: true, canRequest: true, canDecide: false },
  availableReviewers: [{ userId: "reviewer", fullName: "Validateur test", workEmail: null }],
  submissionReadiness: { blockers: [], alerts: [] }, correctionChecklist: null, changesSinceLastCycle: null,
  commentTargets: {
    project: { scopeId: "affaire", scopeType: "project", label: "Exemple" },
    lines: [], lots: [], hypotheses: [], exceptions: [], approvalRules: [],
  },
};

function open(overrides: Partial<EstimateApprovalSummary> = {}, anchor = "#approval", empty = false, taxIssues: { id: string; title: string; rateBp: number }[] = []) {
  window.history.replaceState(null, "", path + anchor);
  const data = { ...summary, ...overrides };
  return render(
    <EstimateApprovalSection>
      <EstimateApprovalSummaryCard summary={data}>
        <EstimateApprovalActions summary={data} projectId="affaire" versionId="test" isEmpty={empty} taxIssues={taxIssues}
          submissionOverview={{ coveragePercent: 90, exceptionCount: 0, openQuestionsCount: 0,
            openAssumptionCount: 0, openMissingPieceCount: 0, clarifyWithClientCount: 0, marginPercent: 20 }} />
      </EstimateApprovalSummaryCard>
    </EstimateApprovalSection>
  );
}

const originalUrl = window.location.href;
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", originalUrl);
  expect(submitEstimateForReviewAction).not.toHaveBeenCalled();
  vi.clearAllMocks();
});

describe("Accès à la validation depuis un blocage", () => {
  const admin = { ...summary.permissions, directApprovalKey: "b".repeat(64) };

  it("montre la ligne à corriger avant toute décision", () => {
    open({ permissions: admin }, "#approval", false, [{ id: "a", title: "Essais", rateBp: 1960 }]);
    expect(screen.getByRole("alert")).toHaveTextContent("TVA à corriger");
    expect(screen.getByRole("link", { name: /Essais · 19,6 %/ })).toHaveAttribute("href", path + "/edit?focusItemId=a");
    expect(screen.queryByRole("button", { name: "Valider directement" })).toBeNull();
    expect(approveEstimateDirectlyAction).not.toHaveBeenCalled();
  });

  it("explique un retrait de taux entre la lecture et le clic", async () => {
    open({ permissions: admin });
    vi.mocked(approveEstimateDirectlyAction).mockResolvedValueOnce({ refusal: "TVA non autorisée." });
    fireEvent.click(screen.getByRole("button", { name: "Valider directement" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith({
      title: "Validation refusée", description: "TVA non autorisée.",
    }));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("valide en un clic sans soumettre une demande par mail", async () => {
    open({ permissions: admin });
    expect(screen.queryByRole("combobox")).toBeNull();
    const button = screen.getByRole("button", { name: "Valider directement" });
    expect(button).toHaveAccessibleDescription(/inscrite à l’historique, sans e-mail/);
    expect(approveEstimateDirectlyAction).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(button).toBeDisabled();
    await waitFor(() => expect(toast.success).toHaveBeenCalledOnce());
    expect(approveEstimateDirectlyAction).toHaveBeenCalledExactlyOnceWith({
      versionId: "test", expectedKey: admin.directApprovalKey,
    });
  });

  it("laisse le choix de demander une revue et de revenir à la validation directe", () => {
    open({ permissions: admin });
    fireEvent.click(screen.getByRole("button", { name: "Demander une revue" }));
    expect(screen.getByRole("combobox", { name: "Validateur" })).toBeVisible();
    expect(screen.queryByText("Valider directement")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fermer" }));
    expect(screen.getByRole("button", { name: "Valider directement" })).toBeVisible();
    expect(approveEstimateDirectlyAction).not.toHaveBeenCalled();
  });

  it("évite toute confirmation trompeuse en cas de conflit", async () => {
    open({ permissions: admin });
    vi.mocked(approveEstimateDirectlyAction).mockRejectedValueOnce(new Error("conflit"));
    fireEvent.click(screen.getByRole("button", { name: "Valider directement" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("montre le seuil et ouvre les champs à renseigner sans soumettre", () => {
    open();
    expect(screen.queryByText("Valider directement")).toBeNull();
    expect(screen.getByRole("region", { name: "Approbation du devis" })).toHaveFocus();
    expect(screen.getByText(/dépasse le seuil de validation/)).toHaveTextContent(/7 000,00 € HT dépasse le seuil de validation de 5 000,00 €/);
    expect(screen.getByRole("combobox", { name: "Validateur" })).toHaveValue("reviewer");
    const message = screen.getByRole("textbox", { name: /Message de contexte/ });
    fireEvent.change(message, { target: { value: "À vérifier" } });
    expect(screen.getByRole("button", { name: "Confirmer la soumission" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Fermer" }));
    expect(screen.queryByRole("combobox", { name: "Validateur" })).toBeNull();
    expect(window.location.hash).toBe("");
    window.history.replaceState(null, "", path + "#approval");
    fireEvent(window, new Event("hashchange"));
    expect(screen.getByRole("textbox", { name: /Message de contexte/ })).toHaveValue("À vérifier");
  });

  it("reste replié hors ancre et traite un lien sur la même page", () => {
    open({}, "");
    expect(screen.queryByRole("combobox", { name: "Validateur" })).toBeNull();
    render(<EstimateSendBlockerList versionId="test" versionStatus="draft" approvalBelow
      flags={[
        { key: "rule_violation", label: "Règles métier", description: "Règle générique", target: null },
        { key: "rule_violation", label: "Règles métier", description: "Contrôle indisponible", target: null },
      ]} />);
    const blocker = within(screen.getByTestId("estimate-send-blockers"));
    // The card says the threshold; the blocker only leads to it.
    expect(blocker.queryByText(/seuil/)).toBeNull();
    expect(screen.getByRole("region", { name: "Approbation du devis" })).toHaveTextContent(/dépasse le seuil de validation/);
    expect(blocker.getByText("Contrôle indisponible")).toBeVisible();
    const link = blocker.getByRole("link", { name: "Voir la validation interne" });
    expect(link).toHaveAttribute("href", "#approval");
    window.history.replaceState(null, "", path + link.getAttribute("href"));
    fireEvent(window, new Event("hashchange"));
    expect(screen.getByRole("combobox", { name: "Validateur" })).toBeVisible();
  });

  it("conserve les actions de correction et interdit la soumission en présence de blocages", () => {
    open({ submissionReadiness: { blockers: [{ id: "register:critical_open_questions",
      label: "Document requis", message: "Précisez la quantité.", actionLabel: "Compléter la pièce", actionHref: "/pieces" }], alerts: [] } });
    const link = screen.getByRole("link", { name: "Compléter la pièce" });
    expect(link).toHaveAttribute("href", "/pieces");
    expect(link.compareDocumentPosition(screen.getByRole("combobox")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirmer la soumission" })).toBeDisabled();
  });

  it("explique les droits insuffisants sans ouvrir le formulaire", () => {
    open({ permissions: { canPrepareRequest: false, canRequest: false, canDecide: false } });
    expect(screen.getByText(/Votre profil ne permet pas/)).toBeVisible();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("garde les alertes consultables après les champs sans bloquer la confirmation", () => {
    open({ submissionReadiness: { blockers: [], alerts: [{ id: "signal:doc", category: "documents",
      label: "Pièce", message: "Vérifiez cette pièce.", actionLabel: "Voir la pièce", actionHref: "/piece" }] } });
    const alerts = screen.getByRole("button", { name: /1 alerte/ });
    expect(alerts).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("combobox").compareDocumentPosition(alerts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(alerts);
    expect(screen.getByRole("link", { name: "Voir la pièce" })).toHaveAttribute("href", "/piece");
    expect(screen.getByRole("button", { name: "Confirmer la soumission" })).toBeEnabled();
  });

  it("signale le manque de validateur", () => {
    open({ availableReviewers: [] });
    expect(screen.getByText(/Aucun validateur/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirmer la soumission" })).toBeDisabled();
  });

  it("n’ouvre pas une deuxième demande si la revue a commencé", () => {
    open({ approvalStatus: "in_review", activeCycle: {
      id: "c", cycleNumber: 1, requestedAt: summary.evaluatedAt, requestedBy: "test", requesterName: null,
      pendingApprovalCount: 1, submissionMessage: null, assignedReviewer: null, carriedOverFromCycleId: null,
    } });
    expect(screen.getByText(/Cycle 1 en revue/)).toBeVisible();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("bloque les devis vides", () => {
    open({}, "#approval", true);
    expect(screen.getByRole("button", { name: "Soumettre à validation" })).toBeDisabled();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
