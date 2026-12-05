import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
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
    updatedByName: "Chargé d’étude fictif", createdAt: "2026-11-02T09:00:00.000Z", updatedAt: "2026-11-02T09:00:00.000Z",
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
  scopeLabel: "Affaire fictive", actorUserId: null, actorUserName: "Chargé d’étude fictif", comment: null,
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
});
afterEach(cleanup);

function pointGroup(text: string) {
  const group = screen.getAllByTestId("register-entry").find((element) => element.textContent?.includes(text));
  if (!group) throw new Error("Point not found");
  return group;
}

describe("AffaireRegisterCard", () => {
  it("heads the section with its open points, and lists the points blocking first, each with its type and impact", () => {
    renderRegister();
    const section = screen.getByRole("region", { name: "Points à traiter" });
    expect(within(section).getByRole("heading", { level: 2, name: "Points à traiter" })).toBeVisible();
    expect(screen.getByTestId("register-open-count")).toHaveTextContent(/^2 points ouverts$/);
    expect(within(section).getByText("1 point bloque la remise")).toBeVisible();

    const table = within(section).getByRole("table", { name: "Points du registre" });
    const headers = within(table).getAllByRole("columnheader").map((header) => header.textContent);
    expect(headers).toEqual(["Point", "Type", "Impact", "Action"]);
    const rows = within(table).getAllByRole("rowheader").map((header) => header.textContent);
    expect(rows[0]).toContain("Plan du sous-sol attendu");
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
    expect(within(group).getByText("Décision à prendre")).not.toBeVisible();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(group).getByText("Ce point concerne toute l'affaire Affaire fictive.")).toBeVisible();
    expect(within(group).getByRole("group", { name: "Actions de statut" })).toBeVisible();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("opens a point from anywhere on its row, keeping one named control per point", () => {
    renderRegister();
    const group = pointGroup("Hauteur sous plafond");
    const [row] = within(group).getAllByRole("row");
    // One control per point, named as before; nothing interactive nests in it.
    const toggle = within(row).getByRole("button");
    expect(toggle).toHaveAccessibleName("Traiter Hauteur sous plafond du niveau 2 à confirmer");
    expect(toggle.querySelector("a, button, input, select, textarea")).toBeNull();

    fireEvent.click(within(row).getByText("Hauteur sous plafond du niveau 2 à confirmer"));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveFocus();
    // A press in the opened detail reads it, it does not close the point.
    fireEvent.click(within(group).getByText("Ce point concerne toute l'affaire Affaire fictive."));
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
    expect(within(pointGroup("Hauteur sous plafond")).getAllByRole("row")[0]).toHaveAttribute("aria-current", "true");
  });

  it("asks for a decision in a task dialog that says its outcome first, and writes nothing on cancel", async () => {
    updateStatus.mockResolvedValue({});
    renderRegister();
    fireEvent.click(screen.getByRole("button", { name: "Traiter Hauteur sous plafond du niveau 2 à confirmer" }));
    fireEvent.click(screen.getByRole("button", { name: "Marquer comme traité Le point est considéré comme levé ou accepté." }));
    const dialog = await screen.findByRole("dialog", { name: "Marquer ce point comme traité" });
    const outcome = within(dialog).getByRole("region", { name: "Ce que cela change" });
    expect(within(outcome).getByText("Validée")).toBeVisible();
    expect(within(outcome).getByText("Ouverte")).toBeVisible();
    // The point decided on, whole, and the outcome describe the dialog.
    expect(within(outcome).getByText("Hauteur sous plafond du niveau 2 à confirmer")).toBeVisible();
    expect(dialog).toHaveAccessibleDescription(/Validée.*Point\s*Hauteur sous plafond du niveau 2 à confirmer\s*Statut actuel\s*Ouverte/);
    // It opens in the comment: the reason is typed at once.
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "Trace de résolution (facultative)" })).toHaveFocus());
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(updateStatus).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Marquer comme traité Le point est considéré comme levé ou accepté." }));
    const again = await screen.findByRole("dialog", { name: "Marquer ce point comme traité" });
    fireEvent.change(within(again).getByRole("textbox"), { target: { value: "Vérifié sur la coupe fictive." } });
    fireEvent.click(within(again).getByRole("button", { name: "Marquer comme traité" }));
    await waitFor(() => expect(updateStatus).toHaveBeenCalledWith(expect.objectContaining({
      entryId: "p-1", status: "validated", comment: "Vérifié sur la coupe fictive.",
    })));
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
    expect(within(pointGroup("Hauteur sous plafond")).getByText("Décision à prendre")).toBeVisible();
  });

  it("adds a point in place: its one forward action waits for a sentence, and closing gives the add action back", () => {
    renderRegister();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un point" }));
    const form = screen.getByRole("region", { name: "Ajouter un point manuel" });
    const add = within(form).getByRole("button", { name: "Ajouter au registre" });
    expect(add).toBeDisabled();
    fireEvent.change(within(form).getByLabelText("Texte"), { target: { value: "Réservation fictive à vérifier" } });
    expect(add).toBeEnabled();
    expect(add).toHaveAccessibleDescription("Prêt à ajouter. Le point sera créé en statut ouvert et historisé.");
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
    expect(card).toContainElement(screen.getByRole("table", { name: "Points du registre" }));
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
    expect(screen.getByRole("button", { name: "Revenir au début" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Charger les points suivants" }));
    expect(String(replace.mock.calls.at(-1)?.[0])).toContain("registerCursor=curseur-fictif");
  });
});
