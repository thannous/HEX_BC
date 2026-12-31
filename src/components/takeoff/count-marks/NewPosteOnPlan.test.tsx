import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// « Nouveau poste » in « Repères du poste » (2026-12-09): the second door of the poste detail's one « Ajouter un poste »
// dialog, on the plan shown (the dialog and its « Créer et pointer » are AddManualPosteDialog's tests). Ways it could fail
// the member, written with the screen (fictional values):
// - the entry hidden (a gesture or a key only), offered to a member who may not correct the marks, or on an analysis the
//   command refuses (the server says which);
// - the poste created but not shown, or shown without the pointing armed: the next touch would not place its first mark;
// - a pointing still waiting once the member went to another poste.

import { CountMarksLayer } from "@/components/takeoff/count-marks/CountMarksLayer";
import { CountMarksPanel } from "@/components/takeoff/count-marks/CountMarksPanel";
import { CountMarksScope } from "@/components/takeoff/count-marks/CountMarksScope";
import { NewPosteOnPlanProvider, usePendingPointing, type NewPosteOnPlan } from "@/components/takeoff/count-marks/NewPosteOnPlan";
import type { CountMarksReader } from "@/lib/takeoff/count-marks-client";

import { ANSWER, answer, double, frame, mark, panel, PROJECT, Tools, view } from "./CountMarks.test-utils";

const ITEM = "b0000000-0000-4000-8000-000000000009";
const CREATED_ANSWER = "a0000000-0000-4000-8000-000000000009";

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mountWith(reader: CountMarksReader, value: NewPosteOnPlan | null, arm: { armAddFor?: string | null; onArmed?: () => void } = {}) {
  return render(
    <NewPosteOnPlanProvider value={value}>
      <CountMarksScope projectId={PROJECT} answer={answer} page={7} itemLabels={{}} reader={reader} {...arm}>
        <div><Tools /><CountMarksLayer frame={frame()} /><CountMarksPanel /></div>
      </CountMarksScope>
    </NewPosteOnPlanProvider>,
  );
}

const tools = () => within(panel()).getByRole("group", { name: "Outils des repères" });

describe("« Nouveau poste » in « Repères du poste »", () => {
  it("is a labelled button beside « Ajouter un repère » that opens the detail's dialog on this plan", async () => {
    const open = vi.fn();
    mountWith(double(view([mark(1)], { newPoste: true })).reader, { open });
    await screen.findByTestId("reperes-liste");
    expect(within(tools()).getByRole("button", { name: /^Ajouter un repère/ })).toBeInTheDocument();
    fireEvent.click(within(tools()).getByRole("button", { name: "Nouveau poste" }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("is not offered where the screen names no analysis, on an analysis the server refuses, nor to a reader", async () => {
    const first = mountWith(double(view([mark(1)], { newPoste: true })).reader, null);
    await screen.findByTestId("reperes-liste");
    expect(within(tools()).queryByRole("button", { name: "Nouveau poste" })).toBeNull();
    first.unmount();
    const second = mountWith(double(view([mark(1)])).reader, { open: vi.fn() });
    await screen.findByTestId("reperes-liste");
    expect(within(tools()).getByRole("button", { name: /^Ajouter un repère/ })).toBeInTheDocument();
    expect(within(tools()).queryByRole("button", { name: "Nouveau poste" })).toBeNull();
    second.unmount();
    mountWith(double(view([mark(1)], { newPoste: true, edit: { allowed: false, reason: "forbidden" } })).reader, { open: vi.fn() });
    await screen.findByTestId("reperes-liste");
    expect(screen.queryByRole("button", { name: "Nouveau poste" })).toBeNull();
  });
});

describe("the poste created is pointed at once", () => {
  it("opens the window and arms the pointing once the poste shown is the one created, then says it", async () => {
    const onArmed = vi.fn();
    mountWith(double(view([], { newPoste: true })).reader, { open: vi.fn() }, { armAddFor: ANSWER, onArmed });
    expect(await screen.findByTestId("reperes-pointage")).toHaveTextContent("Touchez le plan à l'endroit de l'objet.");
    expect(panel()).toBeVisible();
    expect(onArmed).toHaveBeenCalledTimes(1);
    expect(within(screen.getByRole("toolbar", { name: "Outils du plan" })).getByRole("button", { name: /Ajouter un repère/ }))
      .toHaveAttribute("aria-pressed", "true");
  });

  it("waits while another poste is shown", async () => {
    const onArmed = vi.fn();
    mountWith(double(view([mark(1)])).reader, { open: vi.fn() }, { armAddFor: CREATED_ANSWER, onArmed });
    await screen.findByTestId("reperes-liste");
    expect(screen.queryByTestId("reperes-pointage")).toBeNull();
    expect(onArmed).not.toHaveBeenCalled();
  });
});

describe("the pointing a poste just created waits for", () => {
  it("holds while the poste created is shown, and is dropped once another poste is shown", () => {
    const shown = renderHook(({ itemId }) => usePendingPointing(itemId), { initialProps: { itemId: "b0000000-0000-4000-8000-000000000001" } });
    act(() => shown.result.current.arm({ itemId: ITEM, answerId: CREATED_ANSWER }));
    expect(shown.result.current.armFor).toBeNull();
    shown.rerender({ itemId: ITEM });
    expect(shown.result.current.armFor).toBe(CREATED_ANSWER);
    shown.rerender({ itemId: "b0000000-0000-4000-8000-000000000002" });
    expect(shown.result.current.armFor).toBeNull();
    shown.rerender({ itemId: ITEM });
    expect(shown.result.current.armFor).toBeNull();
  });

  // The poste shown is reused, opened from the list without a page: its address names the page a render later.
  it("waits for the page it was asked for, and is dropped once another page is shown", () => {
    const shown = renderHook(({ page }) => usePendingPointing(ITEM, page), { initialProps: { page: null as number | null } });
    act(() => shown.result.current.arm({ itemId: ITEM, answerId: CREATED_ANSWER, page: 2 }));
    expect(shown.result.current.armFor).toBeNull();
    shown.rerender({ page: 2 });
    expect(shown.result.current.armFor).toBe(CREATED_ANSWER);
    shown.rerender({ page: 3 });
    expect(shown.result.current.armFor).toBeNull();
    shown.rerender({ page: 2 });
    expect(shown.result.current.armFor).toBeNull();
  });
});
