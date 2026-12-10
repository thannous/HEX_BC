import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// How the « Poste » window gets a quantity for a poste its plan gives none of. Ways it could mislead, written with it:
// - a tool offered to a member who may not use it, or on a plan whose tracés or marks are not ready;
// - « Retenir » offered with a partial total (a tracé without a scale), or while the total may still change;
// - the entry offered nowhere, or a count tool on a length poste and the other way round;
// - once retained, an entry that no longer says what the tracés total shown as agreeing, or a second « Retenir » offered.
// The tools' scopes are replaced by their state alone: what the window reads of them.

import { CountMarksContext, type CountMarksContextValue } from "@/components/takeoff/count-marks/countMarksContext";
import { HandMeasuresContext, type HandMeasuresContextValue } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { PosteEntryCheck, PosteObtainTools, PosteRetainAction, PosteTraces, usePosteObtain } from "@/components/takeoff/item-detail/ItemDetailObtainQuantity";
import { HAND_MEASURE_SENTENCES } from "@/lib/takeoff/plan-traces/hand-measures";
import type { PlanTraceSum } from "@/lib/takeoff/plan-traces/values";

const ITEM = "a0000000-0000-4000-8000-000000000001";
const OTHER = "a0000000-0000-4000-8000-000000000002";

/** 12,4 m over two tracés, both with a value. */
const TOTAL: PlanTraceSum = { measure: "length", total: 12.4, counted: 2, leftOut: 0, provenances: ["page vérifiée · 1/50"], mixed: false, note: null };
const length = (metres: number) => ({ measure: "length", metres, scale: { kind: "own" } });

type HandState = { status?: string; canEdit?: boolean; panelOpen?: boolean; traces?: Array<{ page: number; itemId: string; metres?: number }>;
  total?: PlanTraceSum | null; retain?: Partial<NonNullable<HandMeasuresContextValue["retain"]>> | null; settling?: boolean; page?: number;
  frozen?: boolean };

function handValue({ status = "ready", canEdit = true, panelOpen = false, traces = [], total = null, retain = {}, settling = false, page = 1,
  frozen = false }: HandState) {
  const pages = [...new Set(traces.map((trace) => trace.page))].map((number) => ({ page: number,
    traces: traces.filter((trace) => trace.page === number).map(({ itemId, metres = 6.2 }, index) => ({ id: `t${number}-${index}`, itemId,
      kind: "length", value: length(metres) })) }));
  const measuredPages = pages.filter((entry) => entry.traces.some((trace) => trace.itemId === ITEM)).map((entry) => entry.page);
  return { status, canEdit, itemId: ITEM, unit: "ml", measure: "length", gestures: ["trace", "follow"], measuredPages, page, frozen, settling, total, view: { pages }, tool: null, selectedId: null,
    setTool: vi.fn(), select: vi.fn(), showPage: vi.fn(), panel: { open: panelOpen, set: vi.fn() },
    retain: retain === null ? null : { refusal: null, entry: null, affaireEntry: false, onRetain: vi.fn(), ...retain } } as unknown as HandMeasuresContextValue;
}

function marksValue({ status = "ready", canEdit = true, adding = false, pointingBlocked = null as string | null } = {}) {
  return { status, canEdit, mode: { kind: adding ? "add" : "idle" }, pointingBlocked, planFrame: {}, startAdd: vi.fn(), cancelMode: vi.fn() } as unknown as CountMarksContextValue;
}

function Window({ unit, onEnter, primary }: { unit: string; onEnter: (() => void) | null; primary: boolean }) {
  const obtain = usePosteObtain(unit);
  return (
    <>
      <PosteObtainTools obtain={obtain} onEnter={onEnter} />
      <PosteTraces obtain={obtain} />
      <div role="group" aria-label="Pied"><PosteRetainAction obtain={obtain} primary={primary} /></div>
    </>
  );
}

function show(unit: string, { hand = null, marks = null, onEnter = vi.fn(), primary = true }: { hand?: HandMeasuresContextValue | null;
  marks?: CountMarksContextValue | null; onEnter?: (() => void) | null; primary?: boolean }) {
  render(
    <HandMeasuresContext.Provider value={hand}>
      <CountMarksContext.Provider value={marks}>
        <Window unit={unit} onEnter={onEnter} primary={primary} />
      </CountMarksContext.Provider>
    </HandMeasuresContext.Provider>,
  );
  return { onEnter };
}

const tools = () => screen.queryByRole("region", { name: "Obtenir la quantité" });
const foot = () => within(screen.getByRole("group", { name: "Pied" }));

afterEach(cleanup);

describe("getting the quantity of a length poste", () => {
  it("offers Tracer, Suivre and Saisir in one row, each starting its own gesture, how to use them in their tooltips", () => {
    const hand = handValue({});
    const { onEnter } = show("ml", { hand, marks: marksValue() });
    const row = within(tools()!);
    fireEvent.click(row.getByRole("button", { name: "Tracer une longueur" }));
    fireEvent.click(row.getByRole("button", { name: "Suivre un trait du plan" }));
    fireEvent.click(row.getByRole("button", { name: "Saisir une quantité" }));
    expect(hand.setTool).toHaveBeenNthCalledWith(1, "trace");
    expect(hand.setTool).toHaveBeenNthCalledWith(2, "follow");
    expect(onEnter).toHaveBeenCalledOnce();
    // Each button shows its icon, short word and key; its full name is its own, and how to use it is in its tooltip.
    expect(row.getByRole("button", { name: "Suivre un trait du plan" })).toHaveTextContent(/^Suivre\s*U$/);
    expect(row.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-keyshortcuts", "L");
    expect(row.getAllByText("Touchez le plan point par point, ou un trait dessiné.")).toHaveLength(2);
    // A length poste is not counted, and with no tracé there is nothing to retain.
    expect(row.queryByRole("button", { name: "Ajouter un repère" })).toBeNull();
    expect(foot().queryByRole("button")).toBeNull();
  });

  it.each([
    ["to a member who may only read the tracés", { canEdit: false }],
    ["while the tracés are read", { status: "loading" }],
    ["when they could not be read", { status: "error" }],
  ])("offers the entry alone %s", (_, state) => {
    show("ml", { hand: handValue(state) });
    expect(within(tools()!).queryByRole("button", { name: "Tracer une longueur" })).toBeNull();
    expect(within(tools()!).getByRole("button", { name: "Saisir une quantité" })).toBeVisible();
  });

  it("leaves the hand gestures to the measures' panel while it is open, which names them itself", () => {
    show("ml", { hand: handValue({ panelOpen: true }) });
    expect(within(tools()!).queryByRole("button", { name: "Tracer une longueur" })).toBeNull();
    expect(within(tools()!).getByRole("button", { name: "Saisir une quantité" })).toBeVisible();
  });

  it("offers nothing where neither a tool nor the entry may be used", () => {
    show("ml", { hand: null, onEnter: null });
    expect(tools()).toBeNull();
  });

  it("lists the poste's tracés of this plan, each shown on the plan when touched, and retains their total at the foot", () => {
    const hand = handValue({ traces: [{ page: 1, itemId: ITEM }, { page: 3, itemId: ITEM }, { page: 3, itemId: OTHER }], total: TOTAL });
    show("ml", { hand });
    const list = within(screen.getByRole("region", { name: "Tracés · 2" }));
    fireEvent.click(list.getByRole("button", { name: "Tracé 1, page 1 : 6,20 m" }));
    fireEvent.click(list.getByRole("button", { name: "Tracé 2, page 3 : 6,20 m" }));
    expect(hand.select).toHaveBeenCalledWith("t1-0");
    expect(hand.showPage).toHaveBeenCalledWith(3);
    fireEvent.click(foot().getByRole("button", { name: "Retenir 12,40 ml" }));
    expect(hand.retain!.onRetain).toHaveBeenCalledWith({ quantity: "12,40", unit: "ml",
      note: "Mesuré à la main sur le plan : 2 tracés, pages 1 et 3, page vérifiée (1/50)." });
  });

  it("says why instead of « Retenir » when a tracé has no scale or the entry is not offered here", () => {
    show("ml", { hand: handValue({ traces: [{ page: 1, itemId: ITEM }], total: { ...TOTAL, leftOut: 1 } as PlanTraceSum }) });
    expect(foot().getByText("1 tracé sans échelle : posez l’échelle de sa page avant de retenir.")).toBeVisible();
    expect(foot().queryByRole("button")).toBeNull();
    cleanup();

    show("ml", { hand: handValue({ traces: [{ page: 1, itemId: ITEM }], total: TOTAL, retain: { refusal: HAND_MEASURE_SENTENCES.readingRunning } }) });
    expect(foot().getByText(HAND_MEASURE_SENTENCES.readingRunning)).toBeVisible();
    expect(foot().queryByRole("button")).toBeNull();
  });

  it("waits while the total may be about to change, and draws « Retenir » in ink only where it is the screen's next step", () => {
    show("ml", { hand: handValue({ traces: [{ page: 1, itemId: ITEM }], total: TOTAL, settling: true }), primary: false });
    const retain = foot().getByRole("button", { name: "Retenir 12,40 ml" });
    expect(retain).toBeDisabled();
    expect(retain.dataset.variant).toBe("outline");
  });
});

describe("getting the quantity of a count poste", () => {
  it("offers to add a mark on the plan, pressed while marks are being added, beside the entry", () => {
    const marks = marksValue();
    show("u", { marks });
    const row = within(tools()!);
    expect(row.getAllByText("Touchez le plan à chaque élément à compter ; chaque repère compte une unité.")).toHaveLength(1);
    fireEvent.click(row.getByRole("button", { name: "Ajouter un repère" }));
    expect(marks.startAdd).toHaveBeenCalledOnce();
    expect(row.getByRole("button", { name: "Saisir une quantité" })).toBeVisible();
    cleanup();

    const adding = marksValue({ adding: true });
    show("u", { marks: adding });
    const pressed = within(tools()!).getByRole("button", { name: "Ajouter un repère" });
    expect(pressed).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(pressed);
    expect(adding.cancelMode).toHaveBeenCalledOnce();
  });

  it("says why a mark cannot be placed on the page shown", () => {
    show("u", { marks: marksValue({ pointingBlocked: "Ce plan ne correspond plus à la page de ces repères." }) });
    // Dimmed, still focusable; why is said under the row, as text a finger reads too, and describes the tool.
    const add = within(tools()!).getByRole("button", { name: "Ajouter un repère" });
    expect(add).toHaveAttribute("aria-disabled", "true");
    expect(within(tools()!).getByTestId("poste-obtenir-refus")).toHaveTextContent("Ce plan ne correspond plus à la page de ces repères.");
    expect(add).toHaveAccessibleDescription(expect.stringContaining("Ce plan ne correspond plus à la page de ces repères."));
  });

  it("is offered neither to a member who only reads the marks nor to a length poste", () => {
    show("u", { marks: marksValue({ canEdit: false }) });
    expect(within(tools()!).queryByRole("button", { name: "Ajouter un repère" })).toBeNull();
    cleanup();
    show("ml", { marks: marksValue() });
    expect(within(tools()!).queryByRole("button", { name: "Ajouter un repère" })).toBeNull();
  });
});

// Once the poste's quantity is retained, the window keeps the list of its tracés (no tools) with its entry's check.
function Kept() {
  const obtain = usePosteObtain("ml");
  return <PosteTraces obtain={obtain}><PosteEntryCheck obtain={obtain} /></PosteTraces>;
}

function showKept(hand: HandMeasuresContextValue) {
  render(<HandMeasuresContext.Provider value={hand}><Kept /></HandMeasuresContext.Provider>);
  return within(screen.getByRole("region", { name: "Tracés · 2" }));
}

describe("the tracés of a poste whose quantity is retained", () => {
  const twoTraces = [{ page: 1, itemId: ITEM }, { page: 3, itemId: ITEM }];

  it("says quietly that the entry still matches them, and offers nothing to retain", () => {
    const list = showKept(handValue({ traces: twoTraces, total: TOTAL, retain: { entry: { quantity: 12.4, unit: "ml" } } }));
    expect(list.getByRole("button", { name: "Tracé 1, page 1 : 6,20 m" })).toBeVisible();
    expect(list.getByText(HAND_MEASURE_SENTENCES.entryMatches)).toBeVisible();
    expect(list.queryByRole("status")).toBeNull();
    expect(list.queryByRole("button", { name: /Retenir|Remplacer/ })).toBeNull();
  });

  it("says the gap when they changed since, and replaces the entry by their total, opened prefilled", () => {
    const hand = handValue({ traces: twoTraces, total: TOTAL, retain: { entry: { quantity: 9.24, unit: "ml" } } });
    const list = showKept(hand);
    expect(list.getByRole("status")).toHaveTextContent("La saisie (9,24 ml) ne correspond plus aux tracés (12,40 ml).");
    const replace = list.getByRole("button", { name: "Remplacer la saisie par 12,40 ml" });
    expect(replace.dataset.variant).toBe("outline");
    fireEvent.click(replace);
    expect(hand.retain!.onRetain).toHaveBeenCalledWith({ quantity: "12,40", unit: "ml",
      note: "Mesuré à la main sur le plan : 2 tracés, pages 1 et 3, page vérifiée (1/50)." });
  });

  it("only lists them when the quantity was retained otherwise, or on a plan sent to the estimate", () => {
    let list = showKept(handValue({ traces: twoTraces, total: TOTAL }));
    expect(list.getAllByRole("listitem")).toHaveLength(2);
    expect(list.queryByRole("button", { name: /Retenir|Remplacer/ })).toBeNull();
    cleanup();

    list = showKept(handValue({ traces: twoTraces, total: TOTAL, frozen: true, retain: { entry: { quantity: 9.24, unit: "ml" } } }));
    expect(list.queryByRole("status")).toBeNull();
    expect(list.queryByRole("button", { name: /Retenir|Remplacer/ })).toBeNull();
  });
});
