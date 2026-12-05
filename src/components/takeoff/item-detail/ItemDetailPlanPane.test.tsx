import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ItemDetailPlanFrame, useItemDetailPlan, type ItemDetailPlanInsets } from "@/components/takeoff/item-detail/ItemDetailPlanPane";

function Plan({ insets }: { insets?: ItemDetailPlanInsets }) {
  const plan = useItemDetailPlan({ resolution: { state: "none" }, page: 1, pagesOfInterest: [], emptyMessage: "Aucun plan.", insets });
  return <ItemDetailPlanFrame plan={plan} />;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the plan's frame", () => {
  // Written with the fix (redrawn detail): the plan is fitted, and a mark brought into view, in what a workspace's panels
  // leave free, which the screen did not expose: a reader of the frame took its middle for the middle of what is seen.
  it("exposes where a workspace fits the plan: the part of the frame its floating parts leave free", () => {
    const frame = { width: 1200, height: 700 };
    const insets = { top: 60, right: 300, bottom: 150, left: 270 };
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(frame.width);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(frame.height);
    const { container, rerender } = render(<Plan insets={insets} />);
    const area = container.querySelector<HTMLElement>("[data-workshop-fit-area]");
    expect(area).toHaveStyle({ left: `${insets.left}px`, top: `${insets.top}px`,
      width: `${frame.width - insets.left - insets.right}px`, height: `${frame.height - insets.top - insets.bottom}px` });
    expect(area).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("poste-detail-plan")).toContainElement(area);

    // A plan outside a workspace (a pane of its own) is fitted in its whole frame: no area of its own to expose.
    rerender(<Plan />);
    expect(container.querySelector("[data-workshop-fit-area]")).toBeNull();
  });
});
