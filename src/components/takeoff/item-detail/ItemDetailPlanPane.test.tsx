import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// pdfjs is replaced by a one-page document whose renders say which canvas they drew on.
const { getDocument, drawnOn } = vi.hoisted(() => ({ getDocument: vi.fn(), drawnOn: [] as HTMLCanvasElement[] }));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));

import { ItemDetailPlanFrame, useItemDetailPlan, type ItemDetailPlanInsets } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import type { ItemDetailPlanResolution } from "@/components/takeoff/item-detail/ItemDetailPlanPane";

function Plan({ insets }: { insets?: ItemDetailPlanInsets }) {
  const plan = useItemDetailPlan({ resolution: { state: "none" }, page: 1, pagesOfInterest: [], emptyMessage: "Aucun plan.", insets });
  return <ItemDetailPlanFrame plan={plan} />;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  getDocument.mockReset();
  drawnOn.length = 0;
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

// The milestone's review: the item detail holds the plan's hook above the marks' scope, keyed by the estimate a sent
// reading is shown for; another estimate (or its version answering after the page was drawn) mounted the frame and its
// canvases again while the hook stayed bound to the first ones: a blank plan, and Ctrl/⌘ + wheel zoomed nothing.
describe("the plan's frame mounted again under the same hook", () => {
  const A3 = { width: 1190.55, height: 841.89 };
  const ready = { state: "ready", view: {
    plan: { key: "plan-fictif", name: "Plan fictif R+1", planFileId: "f0000000-0000-4000-8000-000000000001", generation: null,
      contentSha256: null, pageCount: 1, pagesRead: [1] },
    reading: null, document: { kind: "attested", href: "/plan-fictif.pdf" },
  } } as unknown as ItemDetailPlanResolution;

  function Detail({ estimate }: { estimate: string }) {
    const plan = useItemDetailPlan({ resolution: ready, page: 1, pagesOfInterest: [1], emptyMessage: "Aucun plan.", onPage: () => undefined });
    // What the estimate keys (the marks' scope) holds the frame; the hook lives above it.
    return <div key={estimate}><ItemDetailPlanFrame plan={plan} /></div>;
  }

  async function settle() {
    for (let index = 0; index < 6; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  it("draws its page on the new canvas and zooms with Ctrl + wheel, from the fitted view as a new frame starts", async () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(700);
    getDocument.mockImplementation(() => ({
      promise: Promise.resolve({ numPages: 1, getPage: () => Promise.resolve({
        getViewport: ({ scale }: { scale: number }) => ({ width: A3.width * scale, height: A3.height * scale }),
        render: ({ canvas }: { canvas: HTMLCanvasElement }) => {
          drawnOn.push(canvas);
          return { promise: Promise.resolve(), cancel: () => undefined };
        },
      }) }),
      destroy: () => Promise.resolve(),
    }));
    const page = () => screen.getByRole("img", { name: "Plan fictif R+1, page 1" }) as HTMLCanvasElement;
    const shownWidth = () => Number.parseFloat(page().style.width);
    const zoomIn = () => fireEvent.wheel(screen.getByTestId("poste-detail-plan"), { ctrlKey: true, deltaY: -100 });

    const { rerender } = render(<Detail estimate="devis-1" />);
    await settle();
    expect(drawnOn).toContain(page());
    const fitted = shownWidth();
    zoomIn();
    await settle();
    expect(shownWidth()).toBeGreaterThan(fitted);

    // Another estimate: the frame and its canvases are new.
    const first = page();
    rerender(<Detail estimate="devis-2" />);
    await settle();
    expect(page()).not.toBe(first);
    expect(drawnOn).toContain(page());
    // A new frame starts fitted, as it did when the hook was mounted again with it.
    expect(shownWidth()).toBe(fitted);
    zoomIn();
    await settle();
    expect(shownWidth()).toBeGreaterThan(fitted);
    expect(drawnOn.at(-1)).toBe(page());
  });
});
