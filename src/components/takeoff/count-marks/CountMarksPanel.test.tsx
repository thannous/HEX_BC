import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// « Repères du poste » as a fiche (2026-12-08): every gesture has a labelled button, the keys only accelerate, and what
// does not apply is not shown. Ways it could mislead or block, written with the screen (fictional marks):
// - a gesture reachable by a key alone, out of reach of a finger or a pen;
// - figures meaningless at zero, a list, filters or a history shown for a poste with no mark;
// - a poste in metres told its marks make a quantity;
// - a key line always on, and buttons that do not say their key;
// - the gestures not saved yet laid open, pushing the list out of view, or a save bar that no longer saves;
// - the list's keys leaving the filter chosen; a read-only member offered a gesture.

import { CountMarksLayer } from "@/components/takeoff/count-marks/CountMarksLayer";
import { CountMarksPanel } from "@/components/takeoff/count-marks/CountMarksPanel";
import { CountMarksScope } from "@/components/takeoff/count-marks/CountMarksScope";
import type { CountMarksReader } from "@/lib/takeoff/count-marks-client";

import {
  ANSWER, answer, broughtTo, double, frame, gesture, id, key, list, mark, mount, openSession, pageFacts, panel, PROJECT, showFilter, summary, Tools,
  view,
} from "./CountMarks.test-utils";

beforeEach(() => {
  window.sessionStorage.clear();
  let n = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `e2000000-0000-4000-8000-${String(++n).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const MORE = "Autres gestes : déplacer, affecter à un autre poste";
const save = async () => {
  await act(async () => {
    fireEvent.click(within(screen.getByTestId("reperes-session")).getByRole("button", { name: /^Enregistrer \(/ }));
  });
};
const row = (n: number) => list().querySelector<HTMLElement>(`[data-testid="repere-ligne"][data-mark="${id(n)}"]`)!;

/** The window with the reading's measure, as the detail gives it. */
function mountMeasured(reader: CountMarksReader, measured: { quantity: number; unit: string | null }) {
  return render(
    <CountMarksScope projectId={PROJECT} answer={answer} page={7} itemLabels={{}} reader={reader}>
      <div><Tools /><CountMarksLayer frame={frame()} /><CountMarksPanel measured={measured} /></div>
    </CountMarksScope>,
  );
}

describe("every gesture has a labelled button", () => {
  it("retains, removes with a reason, moves and gives to another poste from the foot, without a key", async () => {
    const served = double(view([mark(1), mark(2, { x: 0.2 }), mark(3, { x: 0.8, state: "retained" })]));
    mount(served.reader);
    await screen.findByTestId("reperes-liste");
    expect(within(panel()).getByText("Choisissez un repère pour agir.")).toBeInTheDocument();
    fireEvent.click(row(1));
    expect(row(1)).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("reperes-selection")).toHaveTextContent("Repère 1 · proposé, à vérifier");
    fireEvent.click(gesture("Retenir"));
    expect(screen.getByTestId("reperes-session")).toHaveTextContent("1 geste non enregistré");

    fireEvent.click(row(2));
    fireEvent.click(gesture("Retirer"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Doublon" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Retirer le repère" }));
    expect(screen.getByTestId("reperes-session")).toHaveTextContent("2 gestes non enregistrés");

    showFilter("Retenus");
    fireEvent.click(row(3));
    fireEvent.click(gesture(MORE));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Déplacer/ }));
    expect(screen.getByTestId("reperes-reticule")).toBeInTheDocument();
    expect(screen.getByTestId("reperes-pointage")).toHaveTextContent("Touchez le plan");
    fireEvent.click(within(screen.getByTestId("reperes-pointage")).getByRole("button", { name: "Annuler" }));
    expect(screen.queryByTestId("reperes-reticule")).toBeNull();

    fireEvent.click(gesture(MORE));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Affecter à un autre poste/ }));
    fireEvent.click(await screen.findByRole("radio", { name: "Lavabo double" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Affecter" }));
    });
    await save();
    expect(served.edits[0]!.gestures).toEqual([
      { op: "retain", answer_id: ANSWER, mark_id: id(1) },
      { op: "remove", answer_id: ANSWER, mark_id: id(2), reason: "duplicate" },
      { op: "reattribute", answer_id: ANSWER, mark_id: id(3), to_answer_id: expect.any(String) },
    ]);
  });

  it("adds a mark from the window, the instruction said in words, and declares the page verified by its button", async () => {
    const served = double(view([mark(1, { state: "retained" })]));
    mount(served.reader);
    await screen.findByTestId("reperes-liste");
    const add = within(screen.getByTestId("reperes-outils")).getByRole("button", { name: "Ajouter un repère" });
    fireEvent.click(add);
    expect(add).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("reperes-pointage")).toHaveTextContent("Au clavier : flèches 1 point, Maj + flèche 10 points, Entrée pour poser, Échap pour quitter.");
    // Touching the plan places it, where it was touched.
    const layer = screen.getByTestId("reperes-calque");
    layer.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(layer, { clientX: 100, clientY: 400 });
    fireEvent.click(layer, { clientX: 100, clientY: 400 });
    expect(add).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(within(panel()).getByRole("button", { name: "Page 7 vérifiée" }));
    await save();
    expect(served.edits[0]!.gestures).toEqual([
      expect.objectContaining({ op: "add", answer_id: ANSWER, page: 7, x: 0.1, y: 0.8 }),
      { op: "verify", answer_id: ANSWER, pages: [7] },
    ]);
  });

  it("restores a removed mark from « Retirés », each with « Rétablir »", async () => {
    const served = double(view([mark(1, { state: "retained" })], {
      summary: summary({ retained: 1, removed: 1, pages: [pageFacts(7, { retained: 1, removed: 1 })] }) }));
    served.reader.readPage = vi.fn(async (input) => (input.states?.includes("removed")
      ? view([mark(2, { x: 0.2, state: "removed", priorState: "retained", reasonCode: "not_this_item" })])
      : view([mark(1, { state: "retained" })], { summary: summary({ retained: 1, removed: 1, pages: [pageFacts(7, { retained: 1, removed: 1 })] }) })
    )) as CountMarksReader["readPage"];
    mount(served.reader);
    await screen.findByTestId("reperes-liste");
    expect(within(panel()).queryByRole("checkbox")).toBeNull();
    showFilter("Retirés");
    const removed = await screen.findByTestId("reperes-retires");
    expect(removed).toHaveTextContent("Pas ce poste");
    fireEvent.click(within(removed).getByRole("button", { name: /^Rétablir le repère retiré / }));
    await save();
    expect(served.edits[0]!.gestures).toEqual([{ op: "restore", answer_id: ANSWER, mark_id: id(2) }]);
  });

  it("offers « Page n vérifiée » only once nothing on the page is left to decide; the chip says what is left", async () => {
    mount(double(view([mark(1), mark(2, { x: 0.2, state: "retained" })])).reader);
    await screen.findByTestId("reperes-liste");
    expect(within(panel()).queryByRole("button", { name: "Page 7 vérifiée" })).toBeNull();
    expect(screen.getByTestId("reperes-etat")).toHaveTextContent("1 à relire");
    // The key says why, as before.
    key(list(), "p");
    expect(screen.getByTestId("reperes-avis")).toHaveTextContent("Décidez de chaque repère proposé sur cette page");
    key(list(), "Home");
    key(list(), "r");
    expect(within(panel()).getByRole("button", { name: "Page 7 vérifiée" })).toBeEnabled();
  });
});

describe("what the window shows", () => {
  it("shows a poste with no mark its sentence and its tools, no figure, filter, list or history", async () => {
    mount(double(view([], { summary: summary({ state: "none" }) })).reader);
    const head = await screen.findByTestId("reperes-decompte");
    expect(head).not.toHaveTextContent("Comptage par repères");
    expect(head).toHaveTextContent("Aucun repère");
    const sentence = within(head).getByText("Posez un repère sur chaque objet : leur nombre devient une quantité que vous pouvez vérifier.");
    // The action first: the tools come right under « Aucun repère », before the sentence and « Page n vérifiée ».
    const add = within(screen.getByTestId("reperes-outils")).getByRole("button", { name: "Ajouter un repère" });
    const verify = within(head).getByRole("button", { name: "Page 7 vérifiée" });
    expect(add.compareDocumentPosition(sentence) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sentence.compareDocumentPosition(verify) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId("reperes-retenus")).toBeNull();
    expect(screen.queryByTestId("reperes-quantite")).toBeNull();
    expect(within(panel()).queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByTestId("reperes-liste")).toBeNull();
    expect(within(panel()).queryByText("Historique")).toBeNull();
    // No foot: the page is declared verified by a quiet button right after the tools.
    expect(screen.queryByTestId("reperes-pied")).toBeNull();
    expect(within(screen.getByTestId("reperes-defilement")).getByRole("button", { name: "Page 7 vérifiée" })).toBeEnabled();
  });

  it("tells a poste in metres that a mark locates it without changing its quantity", async () => {
    mount(double(view([], { summary: summary({ state: "none", unit: "m", counted: false }) })).reader);
    expect(await screen.findByTestId("reperes-decompte"))
      .toHaveTextContent("Ce poste se mesure en m : un repère le situe sur le plan sans changer sa quantité.");
    expect(within(panel()).queryByRole("button", { name: /Page 7 vérifiée/ })).toBeNull();
  });

  it("compares the marks with the reading's measure only when they differ, in the same unit", async () => {
    const { unmount } = mountMeasured(double(view([], { summary: summary({ state: "none" }) })).reader, { quantity: 8, unit: "u" });
    expect(await screen.findByTestId("reperes-mesure")).toHaveTextContent("L’analyse a mesuré 8 u sur ce plan sans poser de repère.");
    unmount();
    const three = view([mark(1), mark(2, { x: 0.2 }), mark(3, { x: 0.3 })]);
    const second = mountMeasured(double(three).reader, { quantity: 1, unit: "U" });
    expect(await screen.findByTestId("reperes-mesure")).toHaveTextContent("L’analyse a mesuré 1 u : 3 repères proposés, c’est 2 de plus.");
    second.unmount();
    const third = mountMeasured(double(three).reader, { quantity: 3, unit: "u" });
    await screen.findByTestId("reperes-liste");
    expect(screen.queryByTestId("reperes-mesure")).toBeNull();
    third.unmount();
    mountMeasured(double(three).reader, { quantity: 12.5, unit: "m" });
    await screen.findByTestId("reperes-liste");
    expect(screen.queryByTestId("reperes-mesure")).toBeNull();
  });

  it("has no key line; each button shows its key", async () => {
    mount(double(view([mark(1)])).reader);
    await screen.findByTestId("reperes-liste");
    expect(screen.queryByTestId("reperes-touches")).toBeNull();
    fireEvent.click(row(1));
    const keyOf = (button: HTMLElement) => button.querySelector("kbd")?.textContent;
    expect(keyOf(gesture("Retenir"))).toBe("R");
    expect(keyOf(gesture("Retirer"))).toBe("Suppr");
    expect(keyOf(within(screen.getByTestId("reperes-outils")).getByRole("button", { name: "Ajouter un repère" }))).toBe("N");
    fireEvent.click(gesture("Retenir"));
    expect(keyOf(within(panel()).getByRole("button", { name: "Page 7 vérifiée" }))).toBe("P");
  });

  it("folds the gestures not saved yet, says what they would leave, and still saves and discards", async () => {
    const served = double(view([mark(1), mark(2, { x: 0.2 })]));
    mount(served.reader);
    await screen.findByTestId("reperes-liste");
    key(list(), "Home");
    key(list(), "r");
    const bar = screen.getByTestId("reperes-session");
    expect(bar).toHaveTextContent("1 geste non enregistré · après enregistrement : 1 retenu, 1 à relire");
    expect(within(bar).getByText("Voir le geste").closest("details")).not.toHaveAttribute("open");
    expect(within(openSession()).getByText("Retenue du repère 1")).toBeVisible();
    fireEvent.click(within(bar).getByRole("button", { name: "Abandonner" }));
    expect(screen.queryByTestId("reperes-session")).toBeNull();
    key(list(), "Home");
    key(list(), "r");
    await save();
    expect(served.edits).toHaveLength(1);
    await waitFor(() => expect(screen.queryByTestId("reperes-session")).toBeNull());
  });
});

describe("the list", () => {
  it("steps through the rows of the filter chosen with its keys, the mark selected kept listed", async () => {
    const served = double(view([mark(1, { x: 0.1 }), mark(2, { x: 0.2, state: "retained" }), mark(3, { x: 0.3 })]));
    mount(served.reader);
    await screen.findByTestId("reperes-liste");
    expect(within(panel()).getByRole("radio", { name: "À relire (2)" })).toBeChecked();
    key(list(), "ArrowDown");
    expect(list()).toHaveAttribute("aria-activedescendant", `repere-${id(1)}`);
    key(list(), "ArrowDown");
    expect(list()).toHaveAttribute("aria-activedescendant", `repere-${id(3)}`);
    key(list(), "Home");
    expect(list()).toHaveAttribute("aria-activedescendant", `repere-${id(1)}`);
    // Retained, the mark leaves « À relire » but stays listed while it is selected.
    key(list(), "r");
    expect(row(1)).not.toBeNull();
    expect(within(panel()).getByRole("radio", { name: "À relire (1)" })).toBeChecked();
    key(list(), "End");
    expect(list()).toHaveAttribute("aria-activedescendant", `repere-${id(3)}`);
    expect(list().querySelector(`[data-mark="${id(1)}"]`)).toBeNull();
    showFilter("Retenus");
    key(list(), "Home");
    expect(list()).toHaveAttribute("aria-activedescendant", `repere-${id(1)}`);
    key(list(), "End");
    expect(list()).toHaveAttribute("aria-activedescendant", `repere-${id(2)}`);
  });

  it("offers no gesture, tool or key text to a member who may only read; the list, its filter and history stay", async () => {
    mount(double(view([mark(1), mark(2, { state: "retained" })], { edit: { allowed: false, reason: "sent" } })).reader);
    await screen.findByTestId("reperes-liste");
    expect(screen.queryByTestId("reperes-outils")).toBeNull();
    expect(within(panel()).getByRole("radio", { name: "À relire (1)" })).toBeInTheDocument();
    expect(within(panel()).getByText("Historique")).toBeInTheDocument();
    fireEvent.click(row(1));
    expect(screen.getByTestId("reperes-selection")).toHaveTextContent("Repère 1");
    expect(screen.queryByRole("group", { name: "Gestes sur le repère" })).toBeNull();
    expect(within(panel()).queryByRole("button", { name: /Page 7 vérifiée/ })).toBeNull();
    expect(within(panel()).queryByRole("button", { name: /Retenir|Retirer|Ajouter un repère/ })).toBeNull();
    expect(within(panel()).queryByText(/Choisissez un repère/)).toBeNull();
  });
});

describe("a row and the proof of its mark", () => {
  it("says the state and the origin in short words, the full origin and its proof folded at the foot", async () => {
    const proposals = [{ answerId: ANSWER, method: "vector", methodVersion: "3", sourceKey: "a", sourceRef: "label:1", qualified: true,
      diameterMm: null, x: 0.5, y: 0.5, box: null, state: "proposed", itemId: "x" }];
    mount(double(view([mark(1, { proposals: proposals as never, possibleDuplicates: [id(2)] }), mark(2, { x: 0.2 })])).reader);
    await screen.findByTestId("reperes-liste");
    expect(row(1)).toHaveTextContent("Proposé · doublon possible");
    expect(row(1)).toHaveTextContent("analyse");
    expect(row(1)).not.toHaveTextContent("Lecture du dessin");
    fireEvent.click(row(1));
    expect(screen.getByTestId("reperes-selection")).toHaveTextContent("doublon possible avec le repère 2");
    const proof = screen.getByTestId("reperes-preuve");
    expect(proof).not.toHaveAttribute("open");
    fireEvent.click(within(proof).getByText("Preuve du repère"));
    await waitFor(() => expect(proof).toHaveAttribute("open"));
    expect(screen.getByTestId("reperes-origine")).toHaveTextContent("Lecture du dessin (libellé) v3 · qualifié");
  });
});

describe("the keyboard on the foot's buttons", () => {
  it("goes to the next gesture when the button it was on goes with its gesture", async () => {
    mount(double(view([mark(1), mark(2, { x: 0.2 })])).reader);
    await screen.findByTestId("reperes-liste");
    fireEvent.click(row(1));
    const retain = gesture("Retenir");
    act(() => retain.focus());
    fireEvent.click(retain);
    expect(screen.queryByRole("button", { name: "Retenir" })).toBeNull();
    expect(document.activeElement).toBe(gesture("Retirer"));
  });
});

describe("review of the fiche", () => {
  it("tells removed marks apart, brings the plan to one chosen, and keeps the keyboard after « Rétablir »", async () => {
    const facts = { summary: summary({ retained: 1, removed: 2, pages: [pageFacts(7, { retained: 1, removed: 2 })] }) };
    const served = double(view([mark(1, { state: "retained" })], facts));
    served.reader.readPage = vi.fn(async (input) => (input.states?.includes("removed")
      ? view([mark(2, { x: 0.2, y: 0.3, state: "removed", priorState: "proposed", reasonCode: "duplicate" }),
        mark(3, { x: 0.7, y: 0.6, state: "removed", priorState: "proposed", reasonCode: "duplicate" })])
      : view([mark(1, { state: "retained" })], facts))) as CountMarksReader["readPage"];
    const { pageFrame } = mount(served.reader);
    await screen.findByTestId("reperes-liste");
    showFilter("Retirés");
    const removed = await screen.findByTestId("reperes-retires");
    expect(within(removed).getByRole("button", { name: /^Repère retiré 1 · Doublon/ })).toBeInTheDocument();
    fireEvent.click(within(removed).getByRole("button", { name: /^Repère retiré 2 · Doublon/ }));
    expect(broughtTo(pageFrame.bring)).toEqual(expect.objectContaining({ around: { x: 0.7, y: 0.6 } }));
    expect(gesture("Rétablir")).toBeInTheDocument();
    const first = within(removed).getByRole("button", { name: "Rétablir le repère retiré 1" });
    const second = within(removed).getByRole("button", { name: "Rétablir le repère retiré 2" });
    act(() => first.focus());
    fireEvent.click(first);
    expect(document.activeElement).toBe(second);
    fireEvent.click(second);
    expect(document.activeElement).toBe(removed);
    expect(screen.getByTestId("reperes-session")).toHaveTextContent("2 gestes non enregistrés");
  });

  it("never takes back the keyboard the member let go after a foot gesture", async () => {
    mount(double(view([mark(1), mark(2, { x: 0.2 }), mark(3, { x: 0.8 })])).reader);
    await screen.findByTestId("reperes-liste");
    fireEvent.click(row(1));
    const retain = gesture("Retenir");
    act(() => retain.focus());
    fireEvent.click(retain);
    const remove = gesture("Retirer");
    expect(document.activeElement).toBe(remove);
    act(() => remove.blur());
    // Later renders: another mark chosen on the plan, then retained by its key there.
    key(screen.getByTestId("reperes-calque"), "ArrowDown");
    key(screen.getByTestId("reperes-calque"), "r");
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves the keyboard on the plan once « Déplacer » is chosen from the other gestures", async () => {
    mount(double(view([mark(1, { state: "retained" })])).reader);
    await screen.findByTestId("reperes-liste");
    fireEvent.click(row(1));
    fireEvent.click(gesture(MORE));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Déplacer/ }));
    const layer = screen.getByTestId("reperes-calque");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(layer));
    expect(layer).toHaveAttribute("data-mode", "move");
  });

  it("selects the next mark to look at again once the one selected is removed", async () => {
    mount(double(view([mark(1, { x: 0.1 }), mark(2, { x: 0.2 }), mark(3, { x: 0.3 })])).reader);
    await screen.findByTestId("reperes-liste");
    key(list(), "Home");
    key(list(), "ArrowDown");
    key(list(), "Delete");
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Doublon" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Retirer le repère" }));
    expect(list()).toHaveAttribute("aria-activedescendant", `repere-${id(3)}`);
    key(list(), "ArrowUp");
    expect(list()).toHaveAttribute("aria-activedescendant", `repere-${id(1)}`);
  });

  it("counts the marks of a newer reading as left to look at again, in the chip and in the save bar alike", async () => {
    mount(double(view([mark(1, { state: "pending" }), mark(2, { x: 0.2, state: "pending" })],
      { summary: summary({ pending: 2 }) })).reader);
    expect(await screen.findByTestId("reperes-etat")).toHaveTextContent("2 à relire");
    key(list(), "Home");
    key(list(), "r");
    expect(screen.getByTestId("reperes-apres")).toHaveTextContent("après enregistrement : 1 retenu, 1 à relire");
  });

  it("says the page has no mark when the poste has marks on its other pages", async () => {
    mount(double(view([], { summary: summary({ retained: 2, pages: [pageFacts(2, { retained: 2 }), pageFacts(7)] }) })).reader);
    expect(await screen.findByTestId("reperes-page-vide")).toHaveTextContent("Aucun repère sur cette page.");
    expect(screen.queryByTestId("reperes-liste")).toBeNull();
  });
});

describe("the foot beside the list", () => {
  // REPERES02 on the iPad (2026-12-08): the foot, pinned over the scroll, covered the row the member had to tap next.
  it("follows the scroll region, never inside it: a row brought into view is never under the foot", async () => {
    mount(double(view([mark(1), mark(2, { x: 0.2 }), mark(3, { x: 0.3 })])).reader);
    await screen.findByTestId("reperes-liste");
    fireEvent.click(row(1));
    fireEvent.click(gesture("Retenir"));
    const scroll = screen.getByTestId("reperes-defilement");
    const foot = screen.getByTestId("reperes-pied");
    expect(scroll).toContainElement(row(2));
    expect(scroll).not.toContainElement(foot);
    expect(foot).not.toContainElement(scroll);
    expect(scroll.compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(row(2));
    expect(row(2)).toHaveAttribute("aria-selected", "true");
  });
});
