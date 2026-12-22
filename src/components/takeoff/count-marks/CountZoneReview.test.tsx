import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The review of a sheet's proposed marks zone by zone. Ways it could mislead or lose work, written with it (fictional marks):
// - a zone kept or dismissed that changes a mark of another zone, a doubtful one or an answer already given;
// - an undo that takes back only part of a zone, or a gesture made elsewhere;
// - a zone left before its marks to look at alone are decided, or judged while marks of the sheet are still unread;
// - a review that stays open on another page, or offered to a reader.

import type { TakeoffCountMark } from "@/lib/takeoff/count-marks";
import type { CountMarksView } from "@/lib/takeoff/count-marks-contracts";

import { broughtTo, double, frame, gesture, id, key, mark, mount, pageFacts, panel, summary, view } from "./CountMarks.test-utils";

beforeEach(() => {
  window.sessionStorage.clear();
  let n = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `e3000000-0000-4000-8000-${String(++n).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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
const review = () => screen.getByTestId("reperes-zones");
const cell = (name: string) => within(screen.getByTestId("reperes-zones-carte")).getByRole("button", { name: new RegExp(`^Zone ${name},`) });
const press = (name: RegExp | string) => fireEvent.click(within(review()).getByRole("button", { name }));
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
    press(/^Garder 2/);
    expect([1, 2, 3, 5, 6, 7].map(stateOf)).toEqual(["retained", "retained", "proposed", "proposed", "proposed", "to_attribute"]);
    // Beside a retained mark: it stays, selected, its question said.
    expect(review()).toHaveAttribute("data-zone", "A1");
    expect(screen.getByTestId("reperes-zones-question")).toHaveTextContent("Un autre repère est au même endroit.");
    // The panel's keys act on it though its list is put away; the member says it is another object.
    key(cell("A1"), "r");
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /distinct/i }));
    expect(stateOf(3)).toBe("retained");
    expect(cell("A1")).toHaveAccessibleName("Zone A1, relue, 4 retenus");
    press("Zone suivante");
    press(/^Garder 2/);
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
    press(/^Écarter 3/);
    expect([1, 2, 3, 4, 5].map(stateOf)).toEqual(["removed", "removed", "removed", "retained", "proposed"]);
    expect(review()).toHaveAttribute("data-zone", "B1");
    expect(cell("A1")).toHaveAccessibleName("Zone A1, relue, 1 retenu, 3 retirés");
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("reperes-session")).getByRole("button", { name: /^Enregistrer/ }));
    });
    expect(served.edits[0]!.gestures).toEqual([1, 2, 3].map((n) => expect.objectContaining({ op: "remove", mark_id: id(n), reason: "not_this_item" })));
  });

  it("undoes a zone whole and comes back to it, the other zones' gestures kept", async () => {
    await open();
    press(/^Écarter 3/);
    press(/^Garder 2/);
    expect(review()).toHaveAttribute("data-zone", "C2");
    key(cell("C2"), "z", { ctrlKey: true });
    expect(review()).toHaveAttribute("data-zone", "B1");
    expect([1, 5, 6].map(stateOf)).toEqual(["removed", "proposed", "proposed"]);
    press(/^Annuler A1 · 3 écartés/);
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
    key(plan, "g");
    expect(review()).toHaveAttribute("data-zone", "C1");
    key(plan, "ArrowLeft");
    key(plan, "g");
    expect(stateOf(5)).toBe("retained");
    key(plan, "Escape");
    expect(screen.queryByTestId("reperes-zones")).toBeNull();
    expect(screen.getByTestId("reperes-liste")).toBeInTheDocument();
  });

  it("offers the page as verified once every zone is reviewed", async () => {
    await open();
    press(/^Écarter 3/);
    press(/^Écarter 2/);
    expect(within(panel()).queryByRole("button", { name: /^Page 7 vérifiée/ })).toBeNull();
    press(/^Vérifier 1/);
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
    press(/^Garder 500/);
    expect(review()).toHaveAttribute("data-zone", "A1");
    expect(cell("A1")).toHaveAttribute("data-left", "20");
    expect(screen.getByTestId("reperes-zones-plein")).toBeInTheDocument();
    expect(within(review()).queryByRole("button", { name: /^(Garder|Écarter)/ })).toBeNull();
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("reperes-session")).getByRole("button", { name: /^Enregistrer \(500\)/ }));
    });
    expect(served.edits[0]!.gestures).toHaveLength(500);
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
});
