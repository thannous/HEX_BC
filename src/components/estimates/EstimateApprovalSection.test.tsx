import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  approveEstimateDirectlyAction, decideEstimateApprovalAction, submitEstimateForReviewAction,
  updateEstimateReviewCorrectionItemStatusAction,
} from "@/app/dashboard/_actions/estimate-approval";
import { buildAffaireRegisterSubmissionSignalMessage } from "@/lib/affaires/register-gate-server";
import type { EstimateApprovalSummary } from "@/lib/estimates/approval-types";
import { EstimateApprovalActions } from "./EstimateApprovalActions";
import { EstimateApprovalSection } from "./EstimateApprovalSection";
import { EstimateApprovalSummaryCard } from "./EstimateApprovalSummaryCard";
import { EstimateSendBlockerList } from "./EstimateSendBlockers";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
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
    const link = blocker.getByRole("link", { name: "Voir l’approbation" });
    expect(link).toHaveAttribute("href", "#approval");
    window.history.replaceState(null, "", path + link.getAttribute("href"));
    fireEvent(window, new Event("hashchange"));
    expect(screen.getByRole("combobox", { name: "Validateur" })).toBeVisible();
  });

  it("ne parle plus de marge quand seule l’approbation bloque, et garde la phrase sinon", () => {
    const flags = [{ key: "rule_violation", label: "Règles métier non respectées", description: "Marge, remise ou approbation à régler.", target: null }];
    const { rerender } = render(<EstimateSendBlockerList dense versionId="test" versionStatus="draft" approvalBelow approvalAlone flags={flags} />);
    const row = () => within(screen.getByRole("listitem"));
    expect(row().getByText("Règles métier non respectées")).toBeVisible();
    expect(row().queryByText(/Marge/)).toBeNull();
    expect(row().getByRole("link", { name: "Voir l’approbation" })).toHaveAttribute("href", "#approval");
    rerender(<EstimateSendBlockerList dense versionId="test" versionStatus="draft" approvalBelow flags={flags} />);
    expect(row().getByText("Marge, remise ou approbation à régler.")).toBeVisible();
  });

  it("compte les lignes dans le titre et dit que le bouton mène à la première", () => {
    render(<EstimateSendBlockerList dense versionId="test" versionStatus="draft" flags={[{ key: "missing_price", label: "Prix manquant",
      description: "À saisir", target: { kind: "lines", lines: [{ id: "a", title: "Vanne" }, { id: "b", title: "Tube" }], more: 194 } }]} />);
    expect(screen.getByRole("listitem")).toHaveTextContent("Prix manquant · 196 lignes");
    expect(screen.getByRole("link", { name: "Voir la première" })).toHaveAttribute("href", path + "/edit?focusItemId=a");
  });

  it("liste les points du registre sans répéter ce qu’ils sont", () => {
    // The message as the server writes it: this test fails if the two stop agreeing.
    const message = (label: string, intro: string, entries: { kind: "missing_piece" | "assumption"; text: string }[]) =>
      buildAffaireRegisterSubmissionSignalMessage({ label, intro, entries: entries as never });
    open({ permissions: admin, submissionReadiness: { blockers: [], alerts: [
      { id: "register:missing_pieces_pending", label: "Documents", category: "documents", actionLabel: "Ouvrir les documents manquants", actionHref: "/pieces",
        message: message("Documents manquants", "Des pièces manquantes restent ouvertes avant validation.",
          [{ kind: "missing_piece", text: "CCTP non détecté" }, { kind: "missing_piece", text: "DPGF manquant · lot 2" }]) },
      { id: "register:client_clarification_required", label: "Registre affaire", category: "register", actionLabel: "Ouvrir le registre", actionHref: "/registre",
        message: message("Clarifications client", "Des points restent à clarifier.", [{ kind: "assumption", text: "Hauteur sous plafond" }]) },
      { id: "register:open_questions_pending", label: "Registre affaire", category: "register", message: "Lecture partielle du registre." },
    ] } }, "");
    fireEvent.click(screen.getByRole("button", { name: /3 alertes/ }));
    expect(screen.getByText("CCTP non détecté")).toBeVisible();
    expect(screen.getByText("DPGF manquant · lot 2")).toBeVisible();
    expect(screen.queryByText(/Pièce manquante|restent ouvertes/)).toBeNull();
    expect(screen.getByRole("link", { name: "Ouvrir les documents manquants" })).toHaveAttribute("href", "/pieces");
    expect(screen.getByText("À clarifier avec le client")).toBeVisible();
    expect(screen.getByText("Hauteur sous plafond")).toBeVisible();
    // Another wording is shown whole.
    expect(screen.getByText("Lecture partielle du registre.")).toBeVisible();
  });

  it("dit une approbation donnée une seule fois, avec sa date et son commentaire", () => {
    const cycle = { id: "c", cycleNumber: 1, requestedAt: summary.evaluatedAt, decidedAt: "2026-06-02T09:00:00Z", deciderName: "Jeanne Test",
      submissionMessage: null, assignedReviewer: null, decision: "approved", comments: [{ id: "n", scopeType: "project", scopeId: "affaire",
        scopeLabel: "Exemple", comment: "Prix relus.", createdAt: "2026-06-02T09:00:00Z", authorName: "Jeanne Test" }] };
    const show = (decision: string) => open({ approvalStatus: "approved", permissions: { canPrepareRequest: true, canRequest: false, canDecide: false },
      reasons: [{ ...summary.reasons[0], approvalStatus: "approved", message: "Montant au-dessus du seuil. Approbation enregistrée." }],
      reviewHistory: [{ ...cycle, decision }] as unknown as EstimateApprovalSummary["reviewHistory"] }, "");
    show("approved");
    expect(screen.getAllByText(/Approuvée|Approbation enregistrée/)).toHaveLength(1);
    expect(screen.getByText("Montant au-dessus du seuil.")).toBeVisible();
    expect(screen.getByText(/^Décidé le .* par Jeanne Test$/)).toBeVisible();
    expect(screen.getByText("Prix relus.")).toBeVisible();
    expect(screen.queryByText(/Cycle 1|^Affaire$/)).toBeNull();
    cleanup();
    // A reserve is not what the card's tag says: it stays.
    show("approved_with_reservations");
    expect(screen.getByText("Approuvée sous réserve")).toBeVisible();
    expect(screen.getByText(/^Dernière décision le /)).toBeVisible();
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

describe("Une décision ou une correction refusée par le serveur", () => {
  const masked = () => Object.assign(new Error("Minified React error #441"), { digest: "123" });
  const correction: EstimateApprovalSummary["correctionChecklist"] = {
    sourceCycleId: "cycle", sourceCycleNumber: 1, decisionAt: "2026-06-01T09:00:00Z", totalCount: 1, pendingCount: 1,
    correctedCount: 0, toDiscussCount: 0, allTreated: false, canResubmit: false,
    items: [{ id: "item", sourceCommentId: "comment", scopeType: "project", scopeId: null, scopeLabel: "Affaire",
      comment: "Reprendre le total", status: "pending", href: null, lastTreatedAt: null, lastTreatedBy: null,
      lastTreatedByName: null, lastTreatmentNote: null, history: [] }],
  };
  const cycle = { id: "cycle", cycleNumber: 1, requestedAt: "2026-06-01T09:00:00Z", comments: [] };
  const cases = [
    { gesture: "Approuver", action: decideEstimateApprovalAction, title: "Décision impossible",
      fallback: "Impossible d'enregistrer cette décision.",
      overrides: { permissions: { canPrepareRequest: false, canRequest: false, canDecide: true },
        activeCycle: cycle as unknown as EstimateApprovalSummary["activeCycle"] } },
    { gesture: "Marquer corrigé", action: updateEstimateReviewCorrectionItemStatusAction, title: "Mise à jour impossible",
      fallback: "Correction non enregistrée. Réessayez.", overrides: { correctionChecklist: correction } },
  ];

  it.each(cases)("$gesture : montre le motif et relit la page", async ({ gesture, action, title, overrides }) => {
    open(overrides);
    vi.mocked(action).mockResolvedValueOnce({ refusal: "Action réservée au propriétaire du chiffrage." });
    fireEvent.click(screen.getByRole("button", { name: gesture }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith({ title, description: "Action réservée au propriétaire du chiffrage." }));
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each(cases)("$gesture : ne montre jamais le texte que React masque", async ({ gesture, action, title, fallback, overrides }) => {
    open(overrides);
    vi.mocked(action).mockRejectedValueOnce(masked());
    fireEvent.click(screen.getByRole("button", { name: gesture }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith({ title, description: fallback }));
  });
});

it("ne montre pas non plus le texte masqué d’une demande de revue", async () => {
  open();
  vi.mocked(submitEstimateForReviewAction).mockRejectedValueOnce(Object.assign(new Error("Minified React error #441"), { digest: "123" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirmer la soumission" }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith({
    title: "Action impossible", description: "Impossible de soumettre la version à validation.",
  }));
  vi.mocked(submitEstimateForReviewAction).mockClear();
});
