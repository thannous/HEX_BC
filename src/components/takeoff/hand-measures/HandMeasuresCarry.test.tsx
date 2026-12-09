import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandMeasuresScope } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import { HandMeasuresStrokeCard, HandMeasuresToolbarTools } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import type { HandCarry } from "@/components/takeoff/hand-measures/useHandCarry";
import { WorkspaceToolbar } from "@/components/workspace";
import type { PlanTracesClient } from "@/lib/takeoff/plan-traces/client";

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
