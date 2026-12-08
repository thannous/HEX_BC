import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Measuring or counting a poste right from its window (the detail as the review): what the member sees and can do with
// a poste without a retained quantity. Ways it could mislead, written with the piece:
// - a tool offered to a member who may not use it, or on a plan whose tracés or marks are not ready;
// - « Retenir » offered with a partial total (a tracé without a scale), or beside the measures' panel saying the same;
// - the dead-end sentence kept where a tool is offered, or a tool promised where none is.
// The tools' scopes are replaced by their state alone: what the window reads of them.

import { CountMarksContext, type CountMarksContextValue } from "@/components/takeoff/count-marks/countMarksContext";
import { HandMeasuresContext, type HandMeasuresContextValue } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { NO_MEASURE_SENTENCE } from "@/components/takeoff/item-detail/ItemDetailEvidencePane";
import { PosteMeasureOnPlan, PosteNoMeasureSentence } from "@/components/takeoff/item-detail/PosteMeasureOnPlan";
import { HAND_MEASURE_SENTENCES } from "@/lib/takeoff/plan-traces/hand-measures";
import type { PlanTraceSum } from "@/lib/takeoff/plan-traces/values";

const ITEM = "a0000000-0000-4000-8000-000000000001";
const OTHER = "a0000000-0000-4000-8000-000000000002";

type HandState = { status?: string; canEdit?: boolean; panelOpen?: boolean; traces?: Array<{ page: number; itemId: string }>;
  total?: HandMeasuresContextValue["total"]; retain?: Partial<NonNullable<HandMeasuresContextValue["retain"]>> | null; settling?: boolean };

/** 12,4 m over two tracés of page 1, both with a value. */
const TOTAL: PlanTraceSum = { measure: "length", total: 12.4, counted: 2, leftOut: 0, provenances: ["page vérifiée · 1/50"], mixed: false, note: null };

function handValue({ status = "ready", canEdit = true, panelOpen = false, traces = [], total = null, retain = {}, settling = false }: HandState) {
  const pages = [...new Set(traces.map(({ page }) => page))].map((page) => ({ page,
    traces: traces.filter((trace) => trace.page === page).map(({ itemId }, index) => ({ id: `t${page}-${index}`, itemId })) }));
  return { status, canEdit, itemId: ITEM, unit: "ml", frozen: false, settling, total, view: { pages }, setTool: vi.fn(),
    panel: { open: panelOpen, set: vi.fn() },
    retain: retain === null ? null : { refusal: null, entry: null, affaireEntry: false, onRetain: vi.fn(), ...retain } } as unknown as HandMeasuresContextValue;
}

function marksValue({ status = "ready", canEdit = true, adding = false, pointingBlocked = null as string | null } = {}) {
  return { status, canEdit, mode: { kind: adding ? "add" : "idle" }, pointingBlocked, planFrame: {}, startAdd: vi.fn(), cancelMode: vi.fn(),
    panel: { open: false, set: vi.fn() } } as unknown as CountMarksContextValue;
}

function show(unit: string, { hand = null, marks = null }: { hand?: HandMeasuresContextValue | null; marks?: CountMarksContextValue | null }) {
  render(
    <HandMeasuresContext.Provider value={hand}>
      <CountMarksContext.Provider value={marks}>
        <PosteMeasureOnPlan unit={unit} />
        <PosteNoMeasureSentence unit={unit} />
      </CountMarksContext.Provider>
    </HandMeasuresContext.Provider>,
  );
}

const handRegion = () => screen.queryByRole("region", { name: "Mesurer à la main" });
const countRegion = () => screen.queryByRole("region", { name: "Compter sur le plan" });

afterEach(cleanup);

describe("a length poste without a retained quantity", () => {
  it("shows the two hand gestures, each starting its tool, and says to measure it on the plan", () => {
    const hand = handValue({});
    show("ml", { hand, marks: marksValue() });
    const region = within(handRegion()!);
    fireEvent.click(region.getByRole("button", { name: "Tracer une longueur" }));
    fireEvent.click(region.getByRole("button", { name: "Suivre un trait du plan" }));
    expect(hand.setTool).toHaveBeenNthCalledWith(1, "trace");
    expect(hand.setTool).toHaveBeenNthCalledWith(2, "follow");
    // No tracé yet: nothing to retain. A length poste is not counted.
    expect(region.queryByRole("button", { name: /^Retenir/ })).toBeNull();
    expect(countRegion()).toBeNull();
    expect(screen.getByText("Ce plan ne donne pas de mesure à retenir : mesurez-la à la main sur le plan ou renseignez une saisie justifiée."))
      .toBeInTheDocument();
  });

  it("offers « Retenir » with the total of the poste's tracés on this plan, opening the entry prefilled", () => {
    const hand = handValue({ traces: [{ page: 1, itemId: ITEM }, { page: 3, itemId: ITEM }, { page: 3, itemId: OTHER }], total: TOTAL });
    show("ml", { hand });
    const region = within(handRegion()!);
    expect(region.getByText("12,40 ml")).toBeInTheDocument();
    fireEvent.click(region.getByRole("button", { name: "Retenir 12,40 ml" }));
    expect(hand.retain!.onRetain).toHaveBeenCalledWith({ quantity: "12,40", unit: "ml",
      note: "Mesuré à la main sur le plan : 2 tracés, pages 1 et 3, page vérifiée (1/50)." });
  });

  it("says why instead of « Retenir » when a tracé has no scale, the total is unusable, or the entry is not offered", () => {
    show("ml", { hand: handValue({ traces: [{ page: 1, itemId: ITEM }], total: { ...TOTAL, leftOut: 1 } as PlanTraceSum }) });
    expect(within(handRegion()!).getByText("1 tracé sans échelle : posez l’échelle de sa page avant de retenir.")).toBeInTheDocument();
    expect(within(handRegion()!).queryByRole("button", { name: /^Retenir/ })).toBeNull();
    cleanup();

    show("ml", { hand: handValue({ traces: [{ page: 1, itemId: ITEM }], total: { refused: "Aucun des tracés sélectionnés n’a de valeur : posez l’échelle avant d’en faire la somme." } }) });
    expect(within(handRegion()!).getByText(/^Aucun des tracés sélectionnés n’a de valeur/)).toBeInTheDocument();
    expect(within(handRegion()!).queryByRole("button", { name: /^Retenir/ })).toBeNull();
    cleanup();

    show("ml", { hand: handValue({ traces: [{ page: 1, itemId: ITEM }], total: TOTAL, retain: { refusal: HAND_MEASURE_SENTENCES.readingRunning } }) });
    expect(within(handRegion()!).getByText(HAND_MEASURE_SENTENCES.readingRunning)).toBeInTheDocument();
    expect(within(handRegion()!).queryByRole("button", { name: /^Retenir/ })).toBeNull();
  });

  it("says nothing of tracés whose total is not read yet", () => {
    show("ml", { hand: handValue({ traces: [{ page: 1, itemId: ITEM }], total: null }) });
    expect(within(handRegion()!).queryByText("Tracés de ce poste sur ce plan")).toBeNull();
    expect(within(handRegion()!).queryByRole("button", { name: /^Retenir/ })).toBeNull();
  });

  it("waits while the total may be about to change", () => {
    show("ml", { hand: handValue({ traces: [{ page: 1, itemId: ITEM }], total: TOTAL, settling: true }) });
    expect(within(handRegion()!).getByRole("button", { name: "Retenir 12,40 ml" })).toBeDisabled();
  });

  it("gives way while the measures' panel, which offers the same, is open", () => {
    show("ml", { hand: handValue({ panelOpen: true, traces: [{ page: 1, itemId: ITEM }], total: TOTAL }) });
    expect(handRegion()).toBeNull();
    expect(screen.queryByRole("button", { name: /^Retenir/ })).toBeNull();
  });

  it.each([
    ["to a member who may only read", { canEdit: false }],
    ["while the tracés are read", { status: "loading" }],
    ["when they could not be read", { status: "error" }],
  ])("offers nothing %s, and keeps the sentence that points to the entry", (_, state) => {
    show("ml", { hand: handValue(state) });
    expect(handRegion()).toBeNull();
    expect(screen.getByText(NO_MEASURE_SENTENCE)).toBeInTheDocument();
  });

  it("offers nothing where the screen offers no hand measure", () => {
    show("ml", { hand: null, marks: null });
    expect(handRegion()).toBeNull();
    expect(screen.getByText(NO_MEASURE_SENTENCE)).toBeInTheDocument();
  });
});

describe("a count poste without a retained quantity", () => {
  it("offers to add a mark on the plan, pressed while marks are being added, and says to count on the plan", () => {
    const marks = marksValue();
    show("u", { marks });
    const region = within(countRegion()!);
    expect(region.getByText("Touchez le plan à chaque élément à compter ; chaque repère compte une unité.")).toBeInTheDocument();
    fireEvent.click(region.getByRole("button", { name: "Ajouter un repère" }));
    expect(marks.startAdd).toHaveBeenCalledOnce();
    expect(screen.getByText("Ce plan ne donne pas de mesure à retenir : comptez les éléments sur le plan ou renseignez une saisie justifiée."))
      .toBeInTheDocument();
    cleanup();

    const adding = marksValue({ adding: true });
    show("u", { marks: adding });
    const pressed = within(countRegion()!).getByRole("button", { name: "Ajouter un repère" });
    expect(pressed).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(pressed);
    expect(adding.cancelMode).toHaveBeenCalledOnce();
  });

  it("says why a mark cannot be placed on the page shown", () => {
    show("u", { marks: marksValue({ pointingBlocked: "Ce plan ne correspond plus à la page de ces repères." }) });
    expect(within(countRegion()!).getByRole("button", { name: "Ajouter un repère" })).toBeDisabled();
    expect(within(countRegion()!).getByText("Ce plan ne correspond plus à la page de ces repères.")).toBeInTheDocument();
  });

  it.each([
    ["to a member who may only read", { canEdit: false }],
    ["while the marks are read", { status: "loading" }],
  ])("offers nothing %s", (_, state) => {
    show("u", { marks: marksValue(state) });
    expect(countRegion()).toBeNull();
    expect(screen.getByText(NO_MEASURE_SENTENCE)).toBeInTheDocument();
  });

  it("is not offered to a length poste, nor the hand measures to a count poste", () => {
    show("ml", { marks: marksValue() });
    expect(countRegion()).toBeNull();
    cleanup();
    show("u", { marks: marksValue(), hand: null });
    expect(handRegion()).toBeNull();
  });
});
