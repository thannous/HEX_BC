import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The review of a sheet's proposed marks zone by zone. Ways it could mislead or lose work, written with it (fictional marks):
// - a zone kept or dismissed that changes a mark of another zone, a doubtful one or an answer already given;
// - an undo that takes back only part of a zone, or a gesture made elsewhere;
// - a zone left before its marks to look at alone are decided, or judged while marks of the sheet are still unread;
// - a review that stays open on another page, or offered to a reader;
// - a second press meant for the zone just left, a gesture no save could take, a keyboard left on nothing.

import type { TakeoffCountMark } from "@/lib/takeoff/count-marks";
import type { CountMarksView } from "@/lib/takeoff/count-marks-contracts";

import { answer, broughtTo, double, frame, gesture, id, key, mark, mount, pageFacts, panel, PROJECT, summary, view } from "./CountMarks.test-utils";
import { CountMarksLayer } from "./CountMarksLayer";
import { CountMarksPanel } from "./CountMarksPanel";
import { CountMarksScope } from "./CountMarksScope";

beforeEach(() => {
  window.sessionStorage.clear();
  let n = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `e3000000-0000-4000-8000-${String(++n).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** How many lots of a page are read at once (countMarksReads.ts). */
const LOTS_AT_ONCE = 5;
// A sheet of 2160 × 1200 points: three zones across, two down.
const SHEET = { width: 2160, height: 1200 };
const GEOMETRY = { version: 1 as const, view_box: [0, 0, 2160, 1200] as [number, number, number, number], rotation: 0 as const, user_unit: 1,
  ...SHEET, plan_file_id: "f0000000-0000-4000-8000-000000000001", plan_generation: null };
/** A1: 1, 2, 3 (doubled by the retained 4); B1: 5, 6; C2: 7, without its item. */
const MARKS: TakeoffCountMark[] = [
  mark(1, { x: 0.1, y: 0.1 }), mark(2, { x: 0.2, y: 0.2 }), mark(3, { x: 0.3, y: 0.3 }), mark(4, { x: 0.301, y: 0.3, state: "retained" }),
  mark(5, { x: 0.4, y: 0.1 }), mark(6, { x: 0.5, y: 0.2 }), mark(7, { x: 0.9, y: 0.9, state: "to_attribute" }),
];
const sheetView = (marks = MARKS, values: Partial<CountMarksView> = {}) => view(marks, { geometry: GEOMETRY,
  summary: summary({ proposed: 5, toAttribute: 1, retained: 1, pages: [pageFacts(7, { proposed: 5, toAttribute: 1, retained: 1 })] }), ...values });

/** The plan's frame, the whole sheet in it. */
const sheetFrame = () => frame({ size: SHEET, scale: 0.4, geometry: { viewBox: [0, 0, 2160, 1200], rotation: 0, userUnit: 1 } });

async function open(marks = MARKS, values: Partial<CountMarksView> = {}) {
  const served = double(sheetView(marks, values));
  const mounted = mount(served.reader, { frame: sheetFrame() });
  fireEvent.click(await within(await screen.findByTestId("reperes-panneau")).findByRole("button", { name: "Revoir par zones" }));
  return { served, ...mounted };
}
/** The review opened, and the screen on another page or another layout of the plan. */
async function openAt(first = sheetFrame()) {
  const served = double(sheetView());
  const at = (page: number, pageFrame: ReturnType<typeof frame> = sheetFrame()) => (
    <CountMarksScope projectId={PROJECT} answer={answer} page={page} itemLabels={{}} reader={served.reader}>
      <CountMarksLayer frame={{ ...pageFrame, page }} /><CountMarksPanel />
    </CountMarksScope>
  );
  const mounted = render(at(7, first));
  fireEvent.click(await within(await screen.findByTestId("reperes-panneau")).findByRole("button", { name: "Revoir par zones" }));
  return { ...mounted, at };
}
const review = () => screen.getByTestId("reperes-zones");
const cell = (name: string) => within(screen.getByTestId("reperes-zones-carte")).getByRole("button", { name: new RegExp(`^Zone ${name},`) });
/** A gesture of the review, once the zone just reached takes one. */
const settled = () => waitFor(() => expect(review().querySelector("[aria-disabled=true]")).toBeNull());
async function press(name: RegExp | string) {
  await settled();
  fireEvent.click(within(review()).getByRole("button", { name }));
}
const stateOf = (n: number) => document.querySelector(`[data-testid="repere"][data-mark="${id(n)}"]`)?.getAttribute("data-state") ?? "removed";

describe("a sheet reviewed zone by zone", () => {
  it("opens on the first zone that waits, shows it on the plan and puts the list away", async () => {
    const { pageFrame } = await open();
    expect(review()).toHaveAttribute("data-zone", "A1");
    expect(broughtTo(pageFrame.bring)?.box).toEqual({ x0: 0, y0: 0, x1: 1 / 3, y1: 1 / 2 });
    expect(screen.getByTestId("reperes-zone-plan")).toHaveAttribute("data-zone", "A1");
    expect(screen.queryByTestId("reperes-liste")).toBeNull();
    expect(cell("A1")).toHaveAttribute("data-left", "3");
    expect(cell("A2")).toHaveAccessibleName("Zone A2, aucun repère");
    expect(cell("A1")).toHaveFocus();
  });

  it("keeps the sure marks of the zone alone, then stops on the one to look at", async () => {
    const { served } = await open();
    await press(/^Garder 2/);
    expect([1, 2, 3, 5, 6, 7].map(stateOf)).toEqual(["retained", "retained", "proposed", "proposed", "proposed", "to_attribute"]);
    // Beside a retained mark: it stays, selected, its question said.
    expect(review()).toHaveAttribute("data-zone", "A1");
    expect(screen.getByTestId("reperes-zones-question")).toHaveTextContent("Un autre repère est au même endroit.");
    // The panel's keys act on it though its list is put away; the member says it is another object.
    key(cell("A1"), "r");
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /distinct/i }));
    expect(stateOf(3)).toBe("retained");
    expect(cell("A1")).toHaveAccessibleName("Zone A1, relue, 4 gardés");
    await press("Zone suivante");
    await press(/^Garder 2/);
    // Nothing left in B1: the next zone that waits.
    expect(review()).toHaveAttribute("data-zone", "C2");
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("reperes-session")).getByRole("button", { name: /^Enregistrer \(5\)/ }));
    });
    expect(served.edits[0]!.gestures.map((each) => ("mark_id" in each ? [each.op, each.mark_id] : each.op))).toEqual([
      ["retain", id(1)], ["retain", id(2)], ["retain", id(3)], ["retain", id(5)], ["retain", id(6)]]);
  });

  it("dismisses what waits in the zone with its reason, never an answer already given", async () => {
    const { served } = await open();
    await press(/^Écarter 3/);
    expect([1, 2, 3, 4, 5].map(stateOf)).toEqual(["removed", "removed", "removed", "retained", "proposed"]);
    expect(review()).toHaveAttribute("data-zone", "B1");
    expect(cell("A1")).toHaveAccessibleName("Zone A1, relue, 1 gardé, 3 écartés");
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("reperes-session")).getByRole("button", { name: /^Enregistrer/ }));
    });
    // The one that stood where a mark is kept is recorded as its double.
    expect(served.edits[0]!.gestures).toEqual([[1, "not_this_item"], [2, "not_this_item"], [3, "duplicate"]].map(([n, reason]) =>
      expect.objectContaining({ op: "remove", mark_id: id(n as number), reason })));
  });

  it("undoes a zone whole and comes back to it, the other zones' gestures kept", async () => {
    await open();
    await press(/^Écarter 3/);
    await press(/^Garder 2/);
    expect(review()).toHaveAttribute("data-zone", "C2");
    key(cell("C2"), "z", { ctrlKey: true });
    expect(review()).toHaveAttribute("data-zone", "B1");
    expect([1, 5, 6].map(stateOf)).toEqual(["removed", "proposed", "proposed"]);
    await press(/^Annuler A1 · 3 écartés/);
    expect(review()).toHaveAttribute("data-zone", "A1");
    expect([1, 2, 3].map(stateOf)).toEqual(["proposed", "proposed", "proposed"]);
    expect(screen.queryByTestId("reperes-session")).toBeNull();
    expect(within(review()).queryByRole("button", { name: /^Annuler/ })).toBeNull();
  });

  it("goes by the keyboard from the plan as from the window", async () => {
    await open();
    const plan = screen.getByTestId("reperes-calque");
    key(plan, "x");
    expect(stateOf(1)).toBe("removed");
    key(plan, "ArrowRight");
    expect(review()).toHaveAttribute("data-zone", "C1");
    // An empty zone has nothing to keep: the key does nothing, and an object the reading missed can still be added there.
    key(plan, "c");
    expect(review()).toHaveAttribute("data-zone", "C1");
    key(plan, "ArrowLeft");
    key(plan, "c");
    expect(stateOf(5)).toBe("retained");
    key(plan, "Escape");
    expect(screen.queryByTestId("reperes-zones")).toBeNull();
    expect(screen.getByTestId("reperes-liste")).toBeInTheDocument();
  });

  it("offers the page as verified once every zone is reviewed", async () => {
    await open();
    await press(/^Écarter 3/);
    await press(/^Écarter 2/);
    expect(within(panel()).queryByRole("button", { name: /^Page 7 vérifiée/ })).toBeNull();
    await press(/^Vérifier 1/);
    fireEvent.click(gesture("Retenir"));
    expect(review()).toHaveTextContent("feuille relue");
    expect(within(panel()).getByRole("button", { name: /^Page 7 vérifiée/ })).toBeInTheDocument();
  });

  it("waits for the marks still unread before a zone is judged", async () => {
    const served = double(sheetView(MARKS, { nextAfter: id(7), total: 8 }));
    mount(served.reader, { frame: sheetFrame() });
    fireEvent.click(await within(await screen.findByTestId("reperes-panneau")).findByRole("button", { name: "Revoir par zones" }));
    await waitFor(() => expect(served.reads.some(({ after }) => after === id(7))).toBe(true));
    await waitFor(() => expect(within(review()).getByRole("button", { name: /^Garder 2/ })).toBeEnabled());
  });

  it("keeps a crowded zone up to one save's size, then asks to save before it goes on", async () => {
    const crowd = Array.from({ length: 520 }, (_, n) => mark(n + 1, { x: 0.01 + (n % 26) * 0.012, y: 0.01 + Math.floor(n / 26) * 0.02 }));
    const { served } = await open([...crowd, mark(600, { x: 0.9, y: 0.9 })], { summary: summary({ proposed: 521 }) });
    await press(/^Garder 500/);
    expect(review()).toHaveAttribute("data-zone", "A1");
    expect(cell("A1")).toHaveAttribute("data-left", "20");
    expect(screen.getByTestId("reperes-zones-plein")).toBeInTheDocument();
    expect(within(review()).queryByRole("button", { name: /^(Garder|Écarter)/ })).toBeNull();
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("reperes-session")).getByRole("button", { name: /^Enregistrer \(500\)/ }));
    });
    expect(served.edits[0]!.gestures).toHaveLength(500);
  });

  it("opens by itself, once, for who comes by a link to the marks", async () => {
    window.location.hash = "#poste-detail-reperes";
    try {
      mount(double(sheetView()).reader, { frame: sheetFrame() });
      expect(await screen.findByTestId("reperes-zones")).toHaveAttribute("data-zone", "A1");
      fireEvent.click(within(review()).getByRole("button", { name: "Quitter la revue par zones" }));
      expect(await screen.findByRole("button", { name: "Revoir par zones" })).toBeInTheDocument();
      expect(screen.queryByTestId("reperes-zones")).toBeNull();
      // However few wait; and all decided, for the page still to be declared verified, not once it is.
      const decided = [mark(4, { x: 0.301, y: 0.3, state: "retained" })];
      const kept = (state: "verified" | "to_check") => sheetView(decided, { summary: summary({ retained: 1, pages: [pageFacts(7, { retained: 1, state })] }) });
      for (const [shown, opens] of [[sheetView(MARKS.slice(0, 2)), true], [kept("to_check"), true], [kept("verified"), false]] as const) {
        cleanup();
        mount(double(shown).reader, { frame: sheetFrame() });
        if (opens) expect(await screen.findByTestId("reperes-zones")).toBeInTheDocument();
        else await screen.findByTestId("reperes-liste");
        expect(screen.queryByTestId("reperes-zones") !== null).toBe(opens);
      }
    } finally {
      window.location.hash = "";
    }
  });

  it("is not offered to a reader, nor for a few marks", async () => {
    const served = double(sheetView(MARKS, { edit: { allowed: false, reason: "no_right" as never } }));
    mount(served.reader);
    await screen.findByTestId("reperes-liste");
    expect(screen.queryByRole("button", { name: "Revoir par zones" })).toBeNull();
    cleanup();
    mount(double(sheetView(MARKS.slice(0, 5))).reader);
    await screen.findByTestId("reperes-liste");
    expect(screen.queryByRole("button", { name: "Revoir par zones" })).toBeNull();
  });

  it("takes the second press of a double click, or of a key, for the zone just left, never the next one", async () => {
    await open();
    const dismiss = within(review()).getByRole("button", { name: /^Écarter 3/ });
    fireEvent.click(dismiss);
    fireEvent.click(dismiss);
    key(screen.getByTestId("reperes-calque"), "x");
    expect(review()).toHaveAttribute("data-zone", "B1");
    expect([5, 6].map(stateOf)).toEqual(["proposed", "proposed"]);
    // The button kept the keyboard while it took nothing; then the zone is the member's again.
    await press(/^Écarter 2/);
    expect([5, 6].map(stateOf)).toEqual(["removed", "removed"]);
  });

  it("offers what a zone of marks from a newer reading takes: look at them, or go on", async () => {
    await open([...MARKS.filter((each) => each.markId !== id(7)), mark(7, { x: 0.9, y: 0.9, state: "pending" })]);
    fireEvent.click(cell("C2"));
    expect(within(review()).queryByRole("button", { name: /^(Garder|Écarter)/ })).toBeNull();
    await press("Zone suivante");
    expect(review()).toHaveAttribute("data-zone", "A1");
    fireEvent.click(cell("C2"));
    await press(/^Vérifier 1/);
    fireEvent.click(gesture("Retenir"));
    expect(stateOf(7)).toBe("retained");
  });

  it("refuses a gesture more than one save takes, wherever it is made", async () => {
    const crowd = Array.from({ length: 500 }, (_, n) => mark(n + 1, { x: 0.01 + (n % 25) * 0.012, y: 0.01 + Math.floor(n / 25) * 0.02 }));
    await open([...crowd, mark(600, { x: 0.9, y: 0.9, state: "to_attribute" }), mark(601, { x: 0.8, y: 0.9, state: "to_attribute" })],
      { summary: summary({ proposed: 500, toAttribute: 2 }) });
    await press(/^Garder 500/);
    fireEvent.click(cell("C2"));
    expect(within(review()).queryByRole("button", { name: /^(Garder|Écarter|Vérifier|Zone suivante)/ })).toBeNull();
    // A mark chosen on the plan itself.
    fireEvent.click(document.querySelector(`[data-testid="repere"][data-mark="${id(600)}"]`)!);
    fireEvent.click(gesture("Retenir"));
    expect(stateOf(600)).toBe("to_attribute");
    expect(screen.getByTestId("reperes-avis")).toHaveTextContent("Un enregistrement porte au plus 500 gestes");
    expect(within(screen.getByTestId("reperes-session")).getByRole("button", { name: /^Enregistrer \(500\)/ })).toBeInTheDocument();
  });

  it("gives the keyboard back to the zone shown when a gesture takes its button away", async () => {
    await open();
    const keep = within(review()).getByRole("button", { name: /^Garder 2/ });
    keep.focus();
    fireEvent.click(keep);
    expect(within(review()).getByRole("button", { name: /^Vérifier 1/ })).toHaveFocus();
    // Left elsewhere by the member, the focus stays where it is.
    const plan = screen.getByTestId("reperes-calque");
    plan.focus();
    key(plan, "x");
    expect(review()).toHaveAttribute("data-zone", "B1");
    expect(plan).toHaveFocus();
    const undo = within(review()).getByRole("button", { name: /^Annuler A1 · 1 écarté$/ });
    undo.focus();
    fireEvent.click(undo);
    within(review()).getByRole("button", { name: /^Annuler A1 · 2 gardés$/ }).focus();
    fireEvent.click(document.activeElement!);
    expect(cell("A1")).toHaveFocus();
  });

  it("undoes a mark decided alone, and selects it again", async () => {
    await open();
    fireEvent.click(cell("C2"));
    await press(/^Vérifier 1/);
    fireEvent.click(gesture("Retenir"));
    fireEvent.click(cell("B1"));
    fireEvent.click(within(review()).getByRole("button", { name: "Annuler C2 · 1 gardé" }));
    expect(review()).toHaveAttribute("data-zone", "C2");
    expect(stateOf(7)).toBe("to_attribute");
    expect(gesture("Retenir")).toBeInTheDocument();
  });

  it("undoes nothing once saved, and remembers the zones reviewed", async () => {
    const { served } = await open();
    await press(/^Écarter 3/);
    await press(/^Écarter 2/);
    // The server's marks after the save: those dismissed are no longer listed.
    served.next.push(sheetView(MARKS.filter(({ markId }) => [4, 7].some((n) => markId === id(n)))));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("reperes-session")).getByRole("button", { name: /^Enregistrer \(5\)/ }));
    });
    await waitFor(() => expect(cell("B1")).toHaveAccessibleName("Zone B1, relue"));
    expect(cell("A1")).toHaveAccessibleName("Zone A1, relue, 1 gardé");
    expect(cell("A2")).toHaveAccessibleName("Zone A2, aucun repère");
    expect(within(review()).queryByRole("button", { name: /^Annuler/ })).toBeNull();
  });

  it("offers to read again what could not be read", async () => {
    const served = double(sheetView(MARKS, { nextAfter: id(7), total: 8 }));
    const read = vi.mocked(served.reader.readPage).getMockImplementation()!;
    // The lots read at once when the page opens all have a rest; the next one fails once.
    let after = 0;
    vi.mocked(served.reader.readPage).mockImplementation(async (input) => {
      if (!input.after) return read(input);
      after += 1;
      if (after === LOTS_AT_ONCE) throw new Error("coupure");
      return { ...await read(input), nextAfter: after < LOTS_AT_ONCE ? id(100 + after) : null };
    });
    mount(served.reader, { frame: sheetFrame() });
    fireEvent.click(await within(await screen.findByTestId("reperes-panneau")).findByRole("button", { name: "Revoir par zones" }));
    fireEvent.click(await within(review()).findByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(within(review()).getByRole("button", { name: /^Garder 2/ })).toBeEnabled());
    expect(within(review()).queryByRole("button", { name: "Réessayer" })).toBeNull();
  });

  it("leaves nothing on the plan while its window is closed, and comes back where it was", async () => {
    await open();
    fireEvent.click(cell("B1"));
    const toggle = within(screen.getByRole("toolbar", { name: "Outils du plan" })).getByRole("button", { name: /^Repères du poste/ });
    fireEvent.click(toggle);
    expect(screen.queryByTestId("reperes-zone-plan")).toBeNull();
    key(screen.getByTestId("reperes-calque"), "x");
    expect(stateOf(5)).toBe("proposed");
    fireEvent.click(toggle);
    expect(review()).toHaveAttribute("data-zone", "B1");
    expect(screen.getByTestId("reperes-zone-plan")).toHaveAttribute("data-zone", "B1");
  });

  it("does not open again on a sheet come back to", async () => {
    const { rerender, at } = await openAt();
    rerender(at(2));
    await waitFor(() => expect(screen.queryByTestId("reperes-zones")).toBeNull());
    rerender(at(7));
    expect(await screen.findByTestId("reperes-liste")).toBeInTheDocument();
    expect(screen.queryByTestId("reperes-zones")).toBeNull();
  });

  it("shows the zone again when a panel comes over it, never against the member's own move", async () => {
    let moved = 0;
    const bring = vi.fn(() => { moved += 1; });
    const laid = (free: { x: number; y: number; width: number; height: number }) => ({ ...sheetFrame(), bring, movedAt: () => moved, free });
    const { rerender, at } = await openAt(laid({ x: 0, y: 0, width: 1000, height: 500 }));
    expect(bring).toHaveBeenCalledTimes(1);
    // Still clear of the panels: it stays as it is.
    rerender(at(7, laid({ x: 0, y: 0, width: 900, height: 500 })));
    expect(bring).toHaveBeenCalledTimes(1);
    rerender(at(7, laid({ x: 200, y: 0, width: 700, height: 500 })));
    expect(bring).toHaveBeenCalledTimes(2);
    moved += 1;
    rerender(at(7, laid({ x: 250, y: 0, width: 650, height: 500 })));
    expect(bring).toHaveBeenCalledTimes(2);
    // Asked for by the member, it is always shown.
    fireEvent.click(cell("A1"));
    expect(bring).toHaveBeenCalledTimes(3);
  });
});
