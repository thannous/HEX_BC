import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";
import {
  createTakeoffToolViewStore, type TakeoffToolActions, type TakeoffToolGesture, type TakeoffToolViews,
} from "@/components/takeoff/takeoff-tool-view";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { fetchItemTable } from "@/lib/takeoff/item-table-client";
import {
  FIXTURE_ITEM_PROJECT, fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading,
} from "@/lib/takeoff/item-table.test-fixtures";

import { AssistantTakeoffReviewCard } from "./AssistantTakeoffReviewCard";

// The item of the takeoff's guided review of the gaps (TI-745), drawn from what the page shows. Ways it could mislead:
// quantities of an item whose state is unknown, a decision written or a dialog confirmed from the card, a gesture the
// detail does not offer, a member who cannot decide given a button, a card that keeps an item the page no longer shows.
vi.mock("@/lib/takeoff/item-table-client", () => ({ fetchItemTable: vi.fn() }));

const base = `/dashboard/affaires/${FIXTURE_ITEM_PROJECT}/takeoff`;
const fixture = fixtureItemTable({
  items: [
    fixturePoste(1, "Tube acier DN 80", { origin: "dpgf", referenceQuantity: 3000, sectionPath: ["Plomberie", "Réseaux"] }),
    fixturePoste(2, "Tube cuivre", { origin: "dpgf", referenceQuantity: 10 }),
  ],
  readings: [fixtureReading(1, "plan-r1", fixtureAnswer("measured", 3060)), fixtureReading(2, "plan-r1", fixtureAnswer("measured", 30))],
  filter: { gap: "review" },
});
const [tube, cuivre] = fixture.page.lines;
const router = { push: vi.fn((href: string) => window.history.pushState(null, "", href)),
  replace: vi.fn((href: string) => window.history.replaceState(null, "", href)) };
const query = () => new URLSearchParams(window.location.search).toString();

function setup() {
  const store = createTakeoffToolViewStore();
  const controller = createTakeoffReviewController(FIXTURE_ITEM_PROJECT, router, store);
  const actions = { move: vi.fn<TakeoffToolActions["move"]>(), prepare: vi.fn<TakeoffToolActions["prepare"]>(() => true),
    evidence: vi.fn<TakeoffToolActions["evidence"]>() };
  const show = (overrides: Partial<{ line: typeof tube; index: number; total: number; canDecide: boolean; confirming: boolean; offered: TakeoffToolGesture[];
    decision: Extract<TakeoffToolViews["detail"], { line: unknown }>["decision"] }> = {}) => act(() => {
    store.publish("detail", { query: query(), line: overrides.line ?? tube, planName: "Plan R+1",
      planIdentity: { itemId: tube.itemId, planRequest: "r1", page: 3, documentKey: null }, decision: overrides.decision ?? { shown: true },
      queue: { index: overrides.index ?? 3, total: overrides.total ?? 17, gaps: true, settled: 0 },
      canDecide: overrides.canDecide ?? true, confirming: overrides.confirming ?? false, offered: overrides.offered ?? ["accept_measured", "set_aside", "enter_quantity"], actions });
  });
  render(<AssistantTakeoffReviewCard controller={controller} />);
  return { store, controller, actions, show };
}
const card = () => screen.getByRole("article");
const facts = () => within(card()).getAllByRole("term").map((term) => [term.textContent, term.nextElementSibling?.textContent]);
const spaced = (text: string | null | undefined) => text?.replace(/[  ]/g, " ") ?? "";

beforeEach(() => {
  window.history.replaceState(null, "", `${base}?posteGap=review&poste=${tube.itemId}`);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("The card reads nothing."); }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("AssistantTakeoffReviewCard", () => {
  it("draws the item the page shows: its lot, its place in the gap list and its quantities as the detail shows them", () => {
    const { show } = setup();
    show();
    expect(within(card()).getByRole("heading")).toHaveTextContent("Tube acier DN 80");
    expect(card()).toHaveTextContent("Plomberie");
    expect(card()).toHaveTextContent("Poste à vérifier 4 / 17");
    expect(facts().map(([term, value]) => [term, spaced(value)])).toEqual([["Prévu à la DPGF", "3 000 u"], ["Mesuré sur plan", "3 060 u"], ["Quantité à retenir : écart DPGF", "60 u de plus, soit +2 %"]]);
    expect(spaced(card().textContent)).toContain("Preuve : plan « Plan R+1 », page 3");
    expect(within(card()).getAllByRole("button").map((button) => button.textContent))
      .toEqual(["Ouvrir la preuve", "Accepter le mesuré", "Écarter…", "Saisir une quantité", "Poste suivant →"]);
    expect([...card().querySelectorAll("[data-variant='primary']")].map((action) => action.textContent)).toEqual(["Accepter le mesuré"]);
    expect(within(card()).getByRole("button", { name: "Poste suivant →" })).toHaveAttribute("data-variant", "ghost");
  });

  it("opens the detail's confirmations and its « Suivant », filling nothing, confirming nothing and reading nothing", async () => {
    const user = userEvent.setup();
    const { show, actions } = setup();
    show();
    await user.click(within(card()).getByRole("button", { name: "Écarter…" }));
    expect(actions.prepare).toHaveBeenLastCalledWith("set_aside", {});
    await user.click(within(card()).getByRole("button", { name: "Saisir une quantité" }));
    expect(actions.prepare).toHaveBeenLastCalledWith("enter_quantity", {});
    await user.click(within(card()).getByRole("button", { name: "Accepter le mesuré" }));
    expect(actions.prepare).toHaveBeenLastCalledWith("accept_measured", {});
    await user.click(within(card()).getByRole("button", { name: "Poste suivant →" }));
    expect(actions.move).toHaveBeenCalledWith(1);
    await user.click(within(card()).getByRole("button", { name: "Ouvrir la preuve" }));
    expect(actions.evidence).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows only the gestures the detail offers, and none to a member who cannot decide", () => {
    const { show } = setup();
    show({ offered: ["set_aside"] });
    expect(within(card()).queryByRole("button", { name: "Accepter le mesuré" })).toBeNull();
    expect(within(card()).queryByRole("button", { name: "Saisir une quantité" })).toBeNull();
    expect(within(card()).getByRole("button", { name: "Écarter…" })).toBeVisible();
    // Setting aside is a decision, never the ink one: only accepting the measured is.
    expect(card().querySelectorAll("[data-variant='primary']")).toHaveLength(0);
    expect(within(card()).getByRole("button", { name: "Écarter…" })).toHaveAttribute("data-variant", "outline");
    show({ canDecide: false, offered: ["set_aside"] });
    expect(within(card()).getAllByRole("button").map((button) => button.textContent)).toEqual(["Ouvrir la preuve", "Poste suivant →"]);
    expect(card()).toHaveTextContent("Un opérateur du métré de l'affaire décide de ce poste.");
  });

  it("shows no quantity of an item whose state is unknown, nor a gap the decision check holds back", () => {
    const { store, show } = setup();
    act(() => { store.publish("detail", { query: query(), error: "État inconnu - Relecture en cours…" }); });
    expect(card()).toHaveTextContent("État inconnu - Relecture en cours…");
    expect(within(card()).queryByRole("term")).toBeNull();
    show({ decision: { shown: false, pending: true, message: "Vérification de la décision sur cette mesure…" } });
    expect(facts().map(([term, value]) => [term, spaced(value)])).toEqual([["Prévu à la DPGF", "3 000 u"], ["Mesuré sur plan", "3 060 u"], ["Quantité à retenir : écart DPGF", "-"]]);
    expect(card()).toHaveTextContent("Vérification de la décision sur cette mesure…");
  });

  it("says no item is left at the last one, and gives the keyboard to its title once « Poste suivant » goes", async () => {
    const user = userEvent.setup();
    const { show } = setup();
    show({ index: 15 });
    await user.click(within(card()).getByRole("button", { name: "Poste suivant →" }));
    show({ line: cuivre, index: 16 });
    expect(within(card()).queryByRole("button", { name: "Poste suivant →" })).toBeNull();
    expect(card()).toHaveTextContent("Aucun autre poste à vérifier.");
    expect(within(card()).getByRole("heading")).toHaveFocus();
  });

  it("follows the page: the item read again after a decision, another item, the detail left", () => {
    const { store, show } = setup();
    show({ offered: ["set_aside"] });
    // The detail read the item again after a refusal (the item changed meanwhile): the card shows what it read.
    show({ line: { ...tube, decision: "set_aside", gap: null }, offered: [] });
    expect(card()).toHaveTextContent("Écarté");
    expect(facts().at(-1)?.[1]).toBe("-");
    expect(within(card()).queryByRole("button", { name: "Écarter…" })).toBeNull();
    show({ line: cuivre, index: 4 });
    expect(within(card()).getByRole("heading")).toHaveTextContent("Tube cuivre");
    expect(card()).toHaveTextContent("Poste à vérifier 5 / 17");
    act(() => { store.publish("detail", { ...store.read().detail!, query: "posteGap=review&poste=autre" }); });
    expect(card()).toHaveTextContent("Ouvrez la fiche d'un poste de la revue des écarts.");
    expect(within(card()).getByRole("button", { name: "Reprendre la revue" })).toBeVisible();
  });

  it("moves from an item shown outside the filter into the list, as the detail's « Suivant » does", async () => {
    const user = userEvent.setup();
    const { store, actions } = setup();
    act(() => {
      store.publish("detail", { query: query(), line: tube, planName: null, planIdentity: { itemId: tube.itemId, planRequest: "r1", page: 1,
        documentKey: null }, decision: { shown: true }, queue: null, canDecide: true, confirming: false, offered: [], actions });
    });
    expect(card()).not.toHaveTextContent("Poste à vérifier");
    await user.click(within(card()).getByRole("button", { name: "Poste suivant →" }));
    expect(actions.move).toHaveBeenCalledWith(1);
  });

  // Review of TI-745 (written before the fix): « écarte-le » asked on one item opened « Écarter » on the next one, shown
  // meanwhile by an arrow or the card's « Poste suivant ».
  it("opens nothing on an item other than the one the request named, and says so", async () => {
    const { controller, show, actions } = setup();
    show({ line: cuivre, index: 4 });
    await act(() => controller.run({ type: "prepare", gesture: "set_aside", prefill: { reason: "duplicate" }, itemId: tube.itemId }));
    expect(actions.prepare).not.toHaveBeenCalled();
    expect(within(card()).getByRole("status")).toHaveTextContent("Le poste affiché a changé depuis la demande : rien n'a été ouvert.");
    await act(() => controller.run({ type: "prepare", gesture: "set_aside", prefill: {}, itemId: cuivre.itemId }));
    expect(actions.prepare).toHaveBeenCalledExactlyOnceWith("set_aside", {});
  });

  it("says why a spoken move or confirmation was refused", async () => {
    const { controller, show } = setup();
    show({ index: 16 });
    await act(() => controller.run({ type: "next" }));
    expect(within(card()).getByRole("status")).toHaveTextContent("Aucun autre poste à vérifier dans cette liste.");
    await act(() => controller.run({ type: "prepare", gesture: "enter_quantity", prefill: { quantity: 3 }, itemId: tube.itemId }));
    expect(within(card()).queryByRole("status")).toBeNull();
  });
});

describe("the guided review started on the page", () => {
  it("filters the gaps of the lot shown, opens the first item's detail, and draws it once the page shows it", async () => {
    window.history.replaceState(null, "", `${base}?posteSection=Plomberie&posteState=measured&tab=jobs`);
    const { store, controller } = setup();
    const started = controller.start();
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    expect(card()).toHaveTextContent("Ouverture de la revue des écarts…");
    // The lot the table showed is kept; its other filters are not.
    expect(query()).toBe("tab=jobs&posteSection=Plomberie&posteGap=review");
    act(() => { store.publish("table", { query: query(), page: { total: 2, lines: [{ line: tube }, { line: cuivre }] } }); });
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(new URLSearchParams(window.location.search).get("poste")).toBe(tube.itemId);
    act(() => {
      store.publish("detail", { query: query(), line: tube, planName: null, planIdentity: { itemId: tube.itemId, planRequest: "r1", page: 1,
        documentKey: null }, decision: { shown: true }, queue: { index: 0, total: 2, gaps: true, settled: 0 }, canDecide: true, confirming: false,
      offered: [], actions: { move: vi.fn(), prepare: vi.fn(() => false), evidence: vi.fn() } });
    });
    await expect(started).resolves.toBeNull();
    expect(card()).toHaveTextContent("Poste à vérifier 1 / 2");
    expect(fetchItemTable).not.toHaveBeenCalled();
  });

  it.each([
    { name: "the page's own refusal beyond 1 000 items", table: { error: new TakeoffApiError("Choisissez une section pour chercher les écarts.",
      422, null, "TAKEOFF_ITEM_SELECTION_TOO_LARGE") }, message: "Choisissez une section pour chercher les écarts." },
    { name: "that no gap is left", table: { page: { total: 0, lines: [] } }, message: "Aucune quantité à retenir en écart à la DPGF à vérifier dans cette vue." },
  ])("says $name, and opens no item", async ({ table, message }) => {
    const { store, controller } = setup();
    const started = controller.start();
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    act(() => { store.publish("table", { query: query(), ...table }); });
    await expect(started).resolves.toBe(message);
    expect(router.push).not.toHaveBeenCalled();
    expect(within(card()).getByRole("alert")).toHaveTextContent(message);
  });

  it("finds a lot named without accents and refuses one the affaire does not have", async () => {
    vi.mocked(fetchItemTable).mockResolvedValue({ ...fixture, facets: { ...fixture.facets, sections: [{ value: "Électricité", count: 3 }] } });
    const { controller } = setup();
    void controller.start("electricite");
    await waitFor(() => expect(new URLSearchParams(query()).get("posteSection")).toBe("Électricité"));
    await expect(controller.start("Plomberie")).resolves.toBe("Section inconnue : « Plomberie ».");
  });
});
