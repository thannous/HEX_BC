import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AffaireRegisterEntry,
  AffaireRegisterPageResult,
  AffaireRegisterSummary,
  AffaireRegisterTimelineEvent,
} from "@/lib/affaires/register";

import { AffaireRegisterCard } from "./AffaireRegisterCard";

// A fictional affaire and fictional points.

const replace = vi.fn();
const refresh = vi.fn();
let search = new URLSearchParams("view=register");
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh, push: vi.fn() }),
  usePathname: () => "/dashboard/affaires/affaire-fictive",
  useSearchParams: () => search,
}));
const toastError = vi.fn();
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: (...args: unknown[]) => toastError(...args) }) }));
const updateStatus = vi.fn();
vi.mock("@/app/dashboard/affaires/_actions/register", () => ({
  createAffaireRegisterEntryAction: vi.fn(),
  continueAffaireRegisterWithHypothesisAction: vi.fn(),
  requestAffaireRegisterRevalidationAction: vi.fn(),
  updateAffaireRegisterEntryStatusAction: (...args: unknown[]) => updateStatus(...args),
  fetchAffaireRegisterReviewExportAction: vi.fn(),
}));

function entry(overrides: Partial<AffaireRegisterEntry> & Pick<AffaireRegisterEntry, "id" | "text">): AffaireRegisterEntry {
  return {
    kind: "assumption", code: null, severity: "warning", status: "open", originKind: "manual",
    scopeType: "project", scopeId: null, scopeRef: null, scopeLabel: "Affaire fictive", versionId: "version-1",
    sourceDocumentId: null, sourceFileName: null, createdBy: null, createdByName: null, updatedBy: null,
    updatedByName: "Chargé d'étude fictif", createdAt: "2026-11-02T09:00:00.000Z", updatedAt: "2026-11-02T09:00:00.000Z",
    history: [], ...overrides,
  };
}

const POINTS = [
  entry({ id: "p-1", text: "Hauteur sous plafond du niveau 2 à confirmer" }),
  entry({ id: "p-2", text: "Plan du sous-sol attendu", kind: "missing_piece", severity: "critical" }),
  entry({ id: "p-3", text: "Note du maître d’œuvre reçue", kind: "missing_piece", status: "validated" }),
];

const SUMMARY: AffaireRegisterSummary = {
  openQuestionsCount: 2, criticalOpenCount: 1, nonCriticalOpenCount: 1, clarifyWithClientCount: 0,
  criticalClarifyWithClientCount: 0, openAssumptionCount: 1, openMissingPieceCount: 1, continuedWithHypothesisCount: 0,
  continuedCriticalMissingPieceCount: 0, revalidationRequired: false, revalidationRequiredCount: 0,
  criticalRevalidationRequiredCount: 0, revalidationBlocksSubmission: false,
};

function registerPage(overrides: Partial<AffaireRegisterPageResult> = {},
  filters: Partial<AffaireRegisterPageResult["filters"]> = {}): AffaireRegisterPageResult {
  return {
    items: POINTS, nextCursor: null, summary: SUMMARY, timeline: [],
    filters: { status: null, severity: null, kind: null, revalidationRequired: false, blockingOnly: false, cursor: null, focusEntryId: null, ...filters },
    ...overrides,
  };
}

const EVENTS: AffaireRegisterTimelineEvent[] = [{
  id: "e-1", entryId: "p-3", eventType: "status_changed", entryKind: "missing_piece", entryText: "Note du maître d’œuvre reçue",
  scopeLabel: "Affaire fictive", actorUserId: null, actorUserName: "Chargé d'étude fictif", comment: null,
  beforeStatus: "open", afterStatus: "validated", createdAt: "2026-11-03T10:30:00.000Z",
}];

function renderRegister(props: Partial<React.ComponentProps<typeof AffaireRegisterCard>> = {}) {
  return render(
    <AffaireRegisterCard projectId="affaire-fictive" versionId="version-1" registerPage={registerPage()} summary={SUMMARY}
      scopeOptions={{ lots: [], lines: [] }} timelineEvents={EVENTS} {...props} />,
  );
}

beforeEach(() => {
  search = new URLSearchParams("view=register");
  replace.mockClear();
  updateStatus.mockReset();
  toastError.mockReset();
});
afterEach(cleanup);

function pointGroup(text: string) {
  const group = screen.getAllByTestId("register-entry").find((element) => element.textContent?.includes(text));
  if (!group) throw new Error("Point not found");
  return group;
}

describe("AffaireRegisterCard", () => {
  it("keeps a direct answer across point changes and errors and sends the reviewed timestamp", async () => {
    updateStatus.mockRejectedValueOnce(new Error("Le point a changé")).mockResolvedValue({});
    renderRegister({ registerPage: registerPage({}, { focusEntryId: "p-1" }) });
    const answer = "Hauteur contrôlée sur la coupe.";
    const field = () => screen.getByRole("textbox", { name: "Votre réponse" });
    fireEvent.change(field(), { target: { value: answer } });
    fireEvent.click(screen.getByRole("button", { name: /^Traiter Plan du sous-sol/ }));
    expect(field()).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: /^Traiter Hauteur/ }));
    expect(field()).toHaveValue(answer);
    const submit = screen.getByRole("button", { name: "Enregistrer la réponse et traiter" });
    fireEvent.click(submit);
    await screen.findByText("Le point a changé");
    expect(field()).toHaveValue(answer);
    // The error shows a moment before the save ends: a press on a button still busy is lost.
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(updateStatus).toHaveBeenCalledTimes(2));
    expect(updateStatus).toHaveBeenCalledWith(expect.objectContaining({
      entryId: "p-1", status: "validated", comment: answer, expectedUpdatedAt: POINTS[0].updatedAt,
    }));
  });

  it("uses the current project client and never validates from a suggestion", () => {
    const onEditClient = vi.fn();
    const item = entry({ id: "c", text: "Atelier fictif est indiqué comme client dans les pièces." });
    renderRegister({ registerPage: registerPage({ items: [item] }, { focusEntryId: "c" }),
      briefContext: { clientName: "Entreprise confirmée", onEditClient } });
    fireEvent.click(screen.getByRole("button", { name: "Modifier la fiche client" }));
    expect(onEditClient).toHaveBeenCalledWith("Atelier fictif");
    fireEvent.click(screen.getByRole("button", { name: "Reprendre ce client" }));
    expect(screen.getByRole("textbox", { name: "Votre réponse" })).toHaveValue("Client confirmé sur la fiche - Entreprise confirmée");
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it("shows a retained answer without exposing edits in read-only mode", () => {
    const item = entry({ id: "x", text: "Référence à confirmer", status: "validated", resolution: "Confirmée sur la notice." });
    renderRegister({ isReadOnly: true, registerPage: registerPage({ items: [item] }, { focusEntryId: "x" }) });
    expect(screen.getByText("Confirmée sur la notice.")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Votre réponse" })).toBeNull();
  });

  it("heads the section with its open points, and lists the points blocking first, each with its type and impact", () => {
    renderRegister();
    const section = screen.getByRole("region", { name: "Points à traiter" });
    expect(within(section).getByRole("heading", { level: 2, name: "Points à traiter" })).toBeVisible();
    expect(screen.getByTestId("register-open-count")).toHaveTextContent(/^2 points ouverts$/);
    expect(within(section).getByText("1 point bloque la remise")).toBeVisible();

    const list = within(section).getByRole("list", { name: "Points du registre" });
    expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent("Plan du sous-sol attendu");
    expect(pointGroup("Plan du sous-sol attendu")).toHaveAttribute("data-blocking", "true");
    expect(within(pointGroup("Plan du sous-sol attendu")).getAllByText("Bloquant")[0]).toBeInTheDocument();
    expect(within(pointGroup("Hauteur sous plafond")).getAllByText("À confirmer")[0]).toBeInTheDocument();
    expect(within(pointGroup("Note du maître")).getAllByText("Traité")[0]).toBeInTheDocument();
    expect(pointGroup("Hauteur sous plafond")).not.toHaveAttribute("data-blocking");
  });

  it("opens a point in place with its context and its decisions, and closes it", () => {
    renderRegister();
    const toggle = screen.getByRole("button", { name: "Traiter Hauteur sous plafond du niveau 2 à confirmer" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const group = pointGroup("Hauteur sous plafond");
    expect(within(group).queryByRole("heading")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(group).getByRole("heading", { name: "Hauteur sous plafond du niveau 2 à confirmer" })).toBeVisible();
    expect(within(group).getByRole("group", { name: "Actions de statut" })).toBeVisible();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("opens a point from anywhere on its row, keeping one named control per point", () => {
    renderRegister();
    const group = pointGroup("Hauteur sous plafond");
    const row = group;
    // One control per point, named as before; nothing interactive nests in it.
    const toggle = within(row).getByRole("button");
    expect(toggle).toHaveAccessibleName("Traiter Hauteur sous plafond du niveau 2 à confirmer");
    expect(toggle.querySelector("a, button, input, select, textarea")).toBeNull();

    fireEvent.click(within(row).getByText("Hauteur sous plafond du niveau 2 à confirmer"));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveFocus();
    // A press in the opened detail reads it, it does not close the point.
    fireEvent.click(within(group).getByRole("heading"));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(within(row).getAllByText("Hypothèse")[0]);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("does not open a point when a press ends a selection of its text", () => {
    renderRegister();
    const sentence = screen.getByText("Hauteur sous plafond du niveau 2 à confirmer");
    window.getSelection()?.selectAllChildren(sentence);
    fireEvent.click(sentence);
    window.getSelection()?.removeAllRanges();
    expect(screen.getByRole("button", { name: "Traiter Hauteur sous plafond du niveau 2 à confirmer" }))
      .toHaveAttribute("aria-expanded", "false");
  });

  it("opens the point the address points to, marked as the current row", () => {
    renderRegister({ registerPage: registerPage({}, { focusEntryId: "p-1" }) });
    expect(screen.getByRole("button", { name: "Traiter Hauteur sous plafond du niveau 2 à confirmer" }))
      .toHaveAttribute("aria-expanded", "true");
    expect(within(pointGroup("Hauteur sous plafond")).getByRole("button", { name: /^Traiter/ })).toHaveAttribute("aria-current", "true");
  });

  it("asks for a decision in a task dialog that says its outcome first, and writes nothing on cancel", async () => {
    updateStatus.mockResolvedValue({});
    renderRegister();
    fireEvent.click(screen.getByRole("button", { name: "Traiter Hauteur sous plafond du niveau 2 à confirmer" }));
    fireEvent.click(screen.getByRole("button", { name: "Marquer comme traité" }));
    const dialog = await screen.findByRole("dialog", { name: "Marquer ce point comme traité" });
    const outcome = within(dialog).getByRole("region", { name: "Ce que cela change" });
    expect(within(outcome).getByText("Validée")).toBeVisible();
    expect(within(outcome).getByText("Ouverte")).toBeVisible();
    // The point decided on, whole, and the outcome describe the dialog.
    expect(within(outcome).getByText("Hauteur sous plafond du niveau 2 à confirmer")).toBeVisible();
    expect(dialog).toHaveAccessibleDescription(/Validée.*Point\s*Hauteur sous plafond du niveau 2 à confirmer\s*Statut actuel\s*Ouverte/);
    // It opens in the comment: the reason is typed at once.
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "Décision et motif" })).toHaveFocus());
    expect(within(dialog).getByRole("button", { name: "Marquer comme traité" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(updateStatus).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Marquer comme traité" }));
    const again = await screen.findByRole("dialog", { name: "Marquer ce point comme traité" });
    fireEvent.change(within(again).getByRole("textbox"), { target: { value: "Vérifié sur la coupe fictive." } });
    fireEvent.click(within(again).getByRole("button", { name: "Marquer comme traité" }));
    await waitFor(() => expect(updateStatus).toHaveBeenCalledWith(expect.objectContaining({
      entryId: "p-1", status: "validated", comment: "Vérifié sur la coupe fictive.",
    })));
  });

  it("keeps the decision and its reason on screen until the save is confirmed, and through a refusal", async () => {
    let answer!: (value: unknown) => void;
    updateStatus.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; })).mockResolvedValueOnce({});
    renderRegister();
    fireEvent.click(screen.getByRole("button", { name: "Traiter Hauteur sous plafond du niveau 2 à confirmer" }));
    fireEvent.click(screen.getByRole("button", { name: "Marquer comme traité" }));
    const dialog = await screen.findByRole("dialog", { name: "Marquer ce point comme traité" });
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Vérifié sur la coupe fictive." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Marquer comme traité" }));
    await waitFor(() => expect(updateStatus).toHaveBeenCalledOnce());
    expect(within(dialog).getByRole("button", { name: "Annuler" })).toBeDisabled();

    await act(async () => answer({ ok: false, message: "Le point a changé." }));
    expect(toastError).toHaveBeenCalledWith({ title: "Mise à jour impossible", description: "Le point a changé." });
    expect(within(dialog).getByRole("textbox")).toHaveValue("Vérifié sur la coupe fictive.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Marquer comme traité" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(updateStatus).toHaveBeenCalledTimes(2);
  });

  it("holds a revalidation back until a step is chosen, and says why", async () => {
    renderRegister();
    fireEvent.click(screen.getByRole("button", { name: "Traiter Note du maître d’œuvre reçue" }));
    fireEvent.click(screen.getByRole("button", { name: /^Demander une revalidation/ }));
    const dialog = await screen.findByRole("dialog", { name: "Demander une revalidation" });
    const confirm = within(dialog).getByRole("button", { name: "Confirmer la revalidation" });
    expect(confirm).toBeEnabled();
    for (const box of within(dialog).getAllByRole("checkbox", { checked: true })) fireEvent.click(box);
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAccessibleDescription("Cochez au moins une étape à relancer.");
  });

  it.each([["Document inexistant","absent","rejected"],["Document non fourni","not_supplied","rejected"],
    ["Demander un retour client","waiting","clarify_with_client"]])("records %s only on confirmation", async (label,reason,status) => {
    renderRegister();
    fireEvent.click(screen.getByRole("button", { name: "Traiter Plan du sous-sol attendu" }));
    if (reason !== "waiting") fireEvent.click(screen.getByRole("button", {name:/^Écarter ce point/}));
    fireEvent.click(screen.getByRole("button", { name: new RegExp("^"+label) }));
    const dialog = await screen.findByRole("dialog");
    expect(updateStatus).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", {name: /Écarter le point|Confirmer l'attente/}));
    await waitFor(() => expect(updateStatus).toHaveBeenCalledWith(expect.objectContaining({
      entryId:"p-2", documents:[{reason}], status, expectedUpdatedAt:POINTS[1].updatedAt,
    })));
  });

  it("removes the missing piece answer form when the resolved point stays visible", () => {
    const gap = entry({id:"gap", text:"Annexe à préciser", kind:"missing_piece"});
    const props = { projectId:"affaire-fictive", versionId:"version-1", summary:SUMMARY, scopeOptions:{lots:[],lines:[]} };
    const {rerender} = render(<AffaireRegisterCard {...props} registerPage={registerPage({items:[gap]})} />);
    fireEvent.click(screen.getByRole("button", {name:"Traiter " + gap.text}));
    const field = screen.getByRole("textbox", {name:"Votre réponse"});
    fireEvent.change(field, {target:{value:"Renseigné dans le courrier"}});
    const done = {...gap, status:"validated" as const, updatedAt:"2026-11-02T09:05:00.000Z"};
    rerender(<AffaireRegisterCard {...props} registerPage={registerPage({items:[done]})} />);
    expect(screen.getByRole("button", {name:/Rouvrir le point/})).toBeVisible();
    expect(screen.queryByRole("textbox", {name:"Votre réponse"})).toBeNull();
  });

  it.each(["missing_cctp","missing_dpgf","missing_bpu_dqe","missing_plans",null])("records a simple answer for %s without claiming a file", async code => {
    const point = entry({id:"gap", text:"Pièce attendue", kind:"missing_piece", originKind:"system", code});
    renderRegister({ registerPage:registerPage({items:[point]}, {focusEntryId:"gap"}) });
    expect(screen.getByRole("button", {name:"Marquer comme traité"})).toBeDisabled();
    const answer = "Les prescriptions figurent au courrier.";
    fireEvent.change(screen.getByRole("textbox", {name:"Votre réponse"}), {target:{value:answer}});
    fireEvent.click(screen.getByRole("button", {name:"Enregistrer la réponse et traiter"}));
    const choice = {reason:"answered",answer};
    await waitFor(() => expect(updateStatus).toHaveBeenCalledWith(expect.objectContaining({
      status:"validated",documents:code === "missing_bpu_dqe" ? [choice,choice] : [choice],expectedUpdatedAt:point.updatedAt,
    })));
  });

  it("keeps a BPU decision when directly answering the outstanding DQE", async () => {
    const point = entry({id:"pair", text:"BPU / DQE", kind:"missing_piece", code:"missing_bpu_dqe",
      documentDecision:{label:"BPU non fourni",choices:[{reason:"not_supplied"},{reason:"pending"}],
        comment:"Confirmation écrite.",decidedBy:"a",decidedAt:POINTS[0].updatedAt,files:{}}});
    renderRegister({registerPage:registerPage({items:[point]}, {focusEntryId:"pair"})});
    expect(screen.getByText(/Réponse pour le DQE uniquement/)).toBeVisible();
    fireEvent.change(screen.getByRole("textbox",{name:"Votre réponse"}),{target:{value:"Quantités libres"}});
    fireEvent.click(screen.getByRole("button",{name:"Enregistrer la réponse et traiter"}));
    await waitFor(() => expect(updateStatus).toHaveBeenCalledWith(expect.objectContaining({
      status:"rejected", documents:[{reason:"not_supplied"},{reason:"answered",answer:"Quantités libres"}], comment:"Confirmation écrite.",
    })));
  });

  it("requires a real source for a recovered document and offers the dossier upload", async () => {
    const onAddDocuments = vi.fn();
    renderRegister({onAddDocuments});
    fireEvent.click(screen.getByRole("button", { name: "Traiter Plan du sous-sol attendu" }));
    fireEvent.click(screen.getByRole("button", { name: /^Document retrouvé/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", {name:"Confirmer la pièce"})).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", {name:"Ajouter au dossier"}));
    expect(onAddDocuments).toHaveBeenCalledOnce();
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it("keeps a price schedule open while the other one is not supplied", async () => {
    renderRegister({registerPage:registerPage({items:[entry({id:"combo",text:"BPU / DQE",kind:"missing_piece",code:"missing_bpu_dqe"})]})});
    fireEvent.click(screen.getByRole("button", { name: "Traiter BPU / DQE" }));
    fireEvent.click(screen.getByRole("button", { name: /^Renseigner le BPU/ }));
    const dialog = await screen.findByRole("dialog");
    const [bpu,dqe] = within(dialog).getAllByRole("combobox");
    fireEvent.change(bpu,{target:{value:"not_supplied"}});
    fireEvent.change(dqe,{target:{value:"waiting"}});
    fireEvent.click(within(dialog).getByRole("button",{name:"Enregistrer"}));
    await waitFor(()=>expect(updateStatus).toHaveBeenCalledWith(expect.objectContaining({
      status:"clarify_with_client", documents:[{reason:"not_supplied"},{reason:"waiting"}],
    })));
  });

  it("can resume a client wait when the other schedule is still undecided", async () => {
    const pair = entry({id: "combo", text: "BPU / DQE", kind: "missing_piece", code: "missing_bpu_dqe",
      status: "clarify_with_client", documentDecision: {label: "BPU · En attente client / DQE - À vérifier", choices: [{reason: "waiting"}, {reason: "pending"}],
        files: {}, decidedAt: POINTS[0].updatedAt, decidedBy: "agent", comment: null}});
    renderRegister({registerPage: registerPage({items: [pair]})});
    fireEvent.click(screen.getByRole("button", {name: "Traiter BPU / DQE"}));
    fireEvent.click(screen.getByRole("button", {name: /^Renseigner le BPU/}));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getAllByRole("combobox")[0], {target: {value: "pending"}});
    fireEvent.click(within(dialog).getByRole("button", {name: "Enregistrer"}));
    await waitFor(() => expect(updateStatus).toHaveBeenCalledWith(expect.objectContaining({
      status: "open", documents: [{reason: "pending"}, {reason: "pending"}],
    })));
  });

  it("switches to the blocking points and removes one filter at a time through the address", () => {
    search = new URLSearchParams("view=register&registerKind=assumption&registerSeverity=warning");
    renderRegister({ registerPage: registerPage({}, { kind: "assumption", severity: "warning" }) });
    const views = screen.getByRole("group", { name: "Vues du registre" });
    expect(within(views).getByRole("button", { name: "Tous" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: "Retirer le filtre « Hypothèse »" }));
    const removed = String(replace.mock.calls.at(-1)?.[0]);
    expect(removed).not.toContain("registerKind");
    expect(removed).toContain("registerSeverity=warning");

    fireEvent.click(within(views).getByRole("button", { name: "Bloquants 1" }));
    const blocking = String(replace.mock.calls.at(-1)?.[0]);
    expect(blocking).toContain("registerBlocking=1");
    expect(blocking).not.toContain("registerSeverity");
  });

  it("keeps the blocking view in sight once a search narrows it, and removes it alone", () => {
    search = new URLSearchParams("view=register&registerBlocking=1&registerSearch=garde-corps");
    renderRegister({ registerPage: registerPage({}, { blockingOnly: true, search: "garde-corps" }) });
    const blocking = screen.getByRole("button", { name: "Bloquants 1" });
    expect(blocking).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Retirer le filtre « Bloquants »" }));
    const removed = String(replace.mock.calls.at(-1)?.[0]);
    expect(removed).not.toContain("registerBlocking");
    expect(removed).toContain("registerSearch=garde-corps");
    // The panel hides the list of the filters in force: the view still says it.
    fireEvent.click(screen.getByRole("button", { name: "Filtres du registre" }));
    expect(screen.queryByRole("group", { name: "Filtres actifs" })).toBeNull();
    expect(blocking).toHaveAttribute("aria-pressed", "true");
  });

  it("gives its actions to the page's head, the estimate's checks in their menu", async () => {
    const head = document.body.appendChild(document.createElement("div"));
    const onOpenChecks = vi.fn();
    renderRegister({ actionsTarget: head, onOpenChecks });
    fireEvent.click(within(head).getByRole("button", { name: "Ajouter un point" }));
    expect(screen.getByRole("region", { name: "Ajouter un point manuel" })).toBeVisible();
    await userEvent.click(within(head).getByRole("button", { name: "Actions du registre" }));
    expect(await screen.findByRole("menuitem", { name: "Exporter la revue" })).toBeVisible();
    await userEvent.click(screen.getByRole("menuitem", { name: "Voir les contrôles du devis" }));
    expect(onOpenChecks).toHaveBeenCalledOnce();
    head.remove();
  });

  it("shows the other filters behind their button", () => {
    renderRegister();
    const toggle = screen.getByRole("button", { name: "Filtres du registre" });
    expect(screen.getByRole("combobox", { name: "Filtrer par type", hidden: true })).not.toBeVisible();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.change(screen.getByRole("combobox", { name: "Filtrer par type" }), { target: { value: "missing_piece" } });
    expect(String(replace.mock.calls.at(-1)?.[0])).toContain("registerKind=missing_piece");
  });

  it("says an empty register, and an empty filter, in one sentence of the card", () => {
    const { unmount } = renderRegister({ registerPage: registerPage({ items: [] }) });
    expect(screen.getByText("Aucun point à traiter pour le moment.")).toBeVisible();
    expect(screen.queryByRole("table", { name: "Points du registre" })).toBeNull();
    unmount();
    renderRegister({ registerPage: registerPage({ items: [] }, { blockingOnly: true }) });
    expect(screen.getByText("Aucun point ne correspond à ces filtres.")).toBeVisible();
  });

  it("keeps filters available without claiming zero counts before the summary arrives", () => {
    const props = { projectId: "affaire-fictive", versionId: null, scopeOptions: { lots: [], lines: [] } };
    const { rerender } = render(<AffaireRegisterCard {...props} registerPage={null} />);
    const views = within(screen.getByRole("group", { name: "Vues du registre" }));
    for (const name of ["Hypothèses", "Pièces", "Bloquants"]) {
      expect(views.getByRole("button", { name })).toBeEnabled();
    }
    expect(screen.queryByTestId("register-open-count")).toBeNull();

    const page = registerPage({ items: [POINTS[0]], summary: { ...SUMMARY, openMissingPieceCount: 0 } });
    rerender(<AffaireRegisterCard {...props} registerPage={page} />);
    expect(views.getByRole("button", { name: "Hypothèses 1" })).toBeVisible();
    expect(views.getByRole("button", { name: "Pièces" })).toBeVisible();
    expect(views.getByRole("button", { name: "Bloquants 1" })).toBeVisible();
  });

  it("keeps its heading while the register loads or fails to load", () => {
    const { unmount } = renderRegister({ registerPage: null });
    expect(screen.getByText("Chargement du registre…")).toBeVisible();
    unmount();
    renderRegister({ registerPage: null, errorMessage: "Le registre fictif est indisponible." });
    expect(screen.getByRole("heading", { level: 2, name: "Points à traiter" })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Le registre fictif est indisponible.");
  });

  it("reads only, in consultation: tagged, points to consult, nothing to add or decide", () => {
    renderRegister({ isReadOnly: true });
    expect(screen.getByText("Consultation uniquement")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Ajouter un point" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Consulter Hauteur sous plafond du niveau 2 à confirmer" }));
    expect(screen.queryByRole("group", { name: "Actions de statut" })).toBeNull();
    expect(within(pointGroup("Hauteur sous plafond")).getByRole("heading", { name: "Hauteur sous plafond du niveau 2 à confirmer" })).toBeVisible();
    expect(within(pointGroup("Hauteur sous plafond")).getAllByText("À confirmer")[0]).toBeVisible();
  });

  it("adds a point in place: its one forward action waits for a sentence, and closing gives the add action back", () => {
    renderRegister();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un point" }));
    const form = screen.getByRole("region", { name: "Ajouter un point manuel" });
    const add = within(form).getByRole("button", { name: "Ajouter au registre" });
    expect(add).toBeDisabled();
    expect(add).toHaveAccessibleDescription("Décrivez le point.");
    fireEvent.change(within(form).getByLabelText("Texte"), { target: { value: "Réservation fictive à vérifier" } });
    expect(add).toBeEnabled();
    expect(within(form).queryByText("Décrivez le point.")).toBeNull();
    fireEvent.click(within(form).getByRole("button", { name: "Fermer" }));
    expect(screen.queryByRole("region", { name: "Ajouter un point manuel" })).toBeNull();
    expect(screen.getByRole("button", { name: "Ajouter un point" })).toBeVisible();
  });

  it("keeps the recent history folded at the end of the points' card, named by what it opens", () => {
    renderRegister();
    const section = screen.getByRole("region", { name: "Points à traiter" });
    const toggle = within(section).getByRole("button", { name: "Historique récent du registre 1 événement" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // In the points' card, after the points: no second card.
    const card = toggle.closest("[data-slot=register-card]");
    expect(card).toContainElement(screen.getByRole("list", { name: "Points du registre" }));
    expect(section.querySelectorAll("[data-slot=register-card]")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Historique récent du registre", hidden: true })).not.toBeVisible();

    fireEvent.click(toggle);
    const history = screen.getByRole("region", { name: "Historique récent du registre" });
    // Its heading sits under the section's.
    expect(within(history).getByRole("heading", { level: 3, name: "Historique récent du registre" })).toBeInTheDocument();
    const table = within(history).getByRole("table", { name: "Événements du registre" });
    expect(within(table).getByText("Statut modifié")).toBeVisible();
    expect(within(table).getByText(/Ouverte → Validée/)).toBeVisible();
    expect(within(table).getByText("Affaire fictive: Note du maître d’œuvre reçue")).toBeVisible();
  });

  it("pages through the register from the card's foot", () => {
    renderRegister({ registerPage: registerPage({ nextCursor: "curseur-fictif" }) });
    expect(screen.getByRole("button", { name: "Précédent" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Suivant" }));
    expect(String(replace.mock.calls.at(-1)?.[0])).toContain("registerCursor=curseur-fictif");
  });
});
