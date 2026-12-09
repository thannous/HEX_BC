import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandMeasuresScope } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import { HandMeasuresStrokeCard, HandMeasuresToolbarTools } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import { useHandCarry, type HandCarry } from "@/components/takeoff/hand-measures/useHandCarry";
import { useHandFollow } from "@/components/takeoff/hand-measures/useHandFollow";
import { WorkspaceToolbar } from "@/components/workspace";
import type { PlanTracesClient } from "@/lib/takeoff/plan-traces/client";
import type { DrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";

import { at, card, double, frame, ITEM, OTHER_ITEM, page, PLAN, PROJECT, setUpHandMeasuresTests, target } from "./HandMeasures.test-utils";

setUpHandMeasuresTests();

// « Postes compatibles » chose this poste for the run the member had selected on the previous one: the poste opens with it.
const carry = (values: Partial<HandCarry> = {}): HandCarry => ({ key: "report-1", itemId: ITEM, plan: `${PLAN.logicalId}|${PLAN.contentSha256}`,
  page: 1, tool: "follow", anchor: at(250, 100), points: [], ...values });

function mount(client: PlanTracesClient, given: HandCarry, onCarried = vi.fn()) {
  const pageFrame = frame();
  const tree = (value: HandCarry) => (
    <div data-workspace="">
      <HandMeasuresScope projectId={PROJECT} target={target} page={1} client={client} showPage={() => undefined} carry={value} onCarried={onCarried}>
        <WorkspaceToolbar label="Outils du plan"><HandMeasuresToolbarTools /></WorkspaceToolbar>
        <HandMeasuresStrokeCard />
        <HandMeasuresLayer frame={pageFrame} />
      </HandMeasuresScope>
    </div>
  );
  const result = render(tree(given));
  return { ...result, onCarried, again: (value: HandCarry) => result.rerender(tree(value)) };
}

describe("a poste chosen in « Postes compatibles »", () => {
  it("opens with « Suivre un trait » on and the same run selected, never taken", async () => {
    const { state, client } = double({ pages: [page()] });
    const { onCarried, again } = mount(client, carry());
    await waitFor(() => expect(card()).toHaveTextContent("Trait sélectionné · 8,82 m"));
    expect(onCarried).toHaveBeenCalledWith("report-1");
    // Shown again (the detail draws again before it lets the carry go): applied once, nothing sent.
    again(carry());
    await waitFor(() => expect(card()).toHaveTextContent("Trait sélectionné · 8,82 m"));
    expect(onCarried).toHaveBeenCalledTimes(1);
    expect(state.commands).toEqual([]);
  });

  it("opens with « Tracer » on and the stroke in progress, never saved", async () => {
    const { state, client } = double({ pages: [page()] });
    const { onCarried } = mount(client, carry({ tool: "trace", anchor: null, points: [at(100, 100), at(250, 100)] }));
    await waitFor(() => expect(onCarried).toHaveBeenCalledWith("report-1"));
    expect(screen.getByRole("button", { name: "Terminer" })).toBeEnabled();
    expect(state.commands).toEqual([]);
  });

  it("does nothing for another poste, another copy of the plan or another page", async () => {
    for (const other of [carry({ itemId: OTHER_ITEM }), carry({ plan: "autre|copie" }), carry({ page: 2 })]) {
      const { client } = double({ pages: [page()] });
      const { onCarried, unmount } = mount(client, other);
      await screen.findByRole("button", { name: "Suivre un trait du plan" });
      expect(screen.queryByTestId("mesures-main-trait")).toBeNull();
      expect(onCarried).not.toHaveBeenCalled();
      unmount();
    }
  });
});

describe("what « Postes compatibles » reads and carries", () => {
  it("selects again the face of a two-face pipe the member chose, not its axis", () => {
    const select = vi.fn(() => ({ kind: "selected" as const }));
    const index = { strokes: { pageSize: { width: 1000, height: 500 } } } as unknown as DrawnSelectionIndex;
    const props = { carry: carry({ useAxis: false }), itemId: ITEM, plan: `${PLAN.logicalId}|${PLAN.contentSha256}`, page: 1, ready: true,
      tool: "follow" as const, setTool: vi.fn(), index, strokesRefused: false, select, scale: 1, layDraft: vi.fn(), say: vi.fn() };
    const { rerender } = renderHook((value: typeof props) => useHandCarry(value), { initialProps: props });
    // The tool first, then (drawn again) the selection.
    rerender({ ...props, setTool: vi.fn() });
    expect(select).toHaveBeenCalledWith(expect.anything(), expect.any(Number), false);
  });

  it("notes a tap of « Suivre un trait » on its page before the page's strokes are read, and forgets it on another page", () => {
    const { result, rerender } = renderHook((props: { page: number }) => useHandFollow({ index: null, size: null, active: true, page: props.page }),
      { initialProps: { page: 1 } });
    act(() => result.current.noteTap(at(400, 250)));
    expect(result.current.tappedAt).toEqual(at(400, 250));
    rerender({ page: 2 });
    expect(result.current.tappedAt).toBeNull();
  });
});
