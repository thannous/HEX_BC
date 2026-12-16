import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useRef, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// pdfjs is replaced by a one-page document whose renders say which canvas they drew on.
const { getDocument, drawnOn } = vi.hoisted(() => ({ getDocument: vi.fn(), drawnOn: [] as HTMLCanvasElement[] }));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));

import { ItemDetailPlanFrame, ItemDetailPlanPane, useItemDetailPlan, type ItemDetailPlanInsets } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import type { ItemDetailPlanResolution } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { createTakeoffToolViewStore, TakeoffToolViewContext } from "@/components/takeoff/takeoff-tool-view";
import { PALM_AFTER_PEN_MS, PALM_CONTACT_PX } from "@/lib/takeoff/plan-pointer-arbitration";
import { WHEEL_REST_MS } from "@/components/takeoff/item-detail/usePlanLiveView";
import { planZoomWords } from "@/lib/takeoff/item-detail-labels";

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

  function Detail({ estimate, insets, onMark, tool }: { estimate: string; insets?: ItemDetailPlanInsets; onMark?: () => void; tool?: ReactNode }) {
    const plan = useItemDetailPlan({ resolution: ready, page: 1, pagesOfInterest: [1], emptyMessage: "Aucun plan.", onPage: () => undefined, insets });
    // What the estimate keys (the marks' scope) holds the frame; the hook lives above it.
    return <div key={estimate}><ItemDetailPlanFrame plan={plan} layer={() => tool ?? (onMark && <button type="button" onClick={onMark}>Repère fictif</button>)} /></div>;
  }

  async function settle() {
    for (let index = 0; index < 6; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
  /** The wheel at rest: its zoom is drawn (usePlanLiveView). */
  async function wheelRest() {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, WHEEL_REST_MS + 20)); });
    await settle();
  }

  function stubPdf() {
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
  }

  const page = () => screen.getByRole("img", { name: "Plan fictif R+1, page 1" }) as HTMLCanvasElement;
  const shownWidth = () => Number.parseFloat(page().style.width);
  function sheetOffset() {
    const [, x, y] = /translate\(([^,]+)px, ([^)]+)px\)/.exec(page().parentElement!.style.transform)!;
    return { x: Number(x), y: Number(y) };
  }

  it("keeps a temporary mark anchored while framing the active PDF in the item detail", async () => {
    stubPdf();
    const tools = createTakeoffToolViewStore();
    const identity = { itemId: "poste", planRequest: "plan", documentKey: "attested:/plan-fictif.pdf", page: 1, answerRevision: "V1" };
    function ActiveDetail() {
      const plan = useItemDetailPlan({ resolution: ready, page: 1, pagesOfInterest: [1], emptyMessage: "Aucun plan.",
        insets: { top: 0, right: 0, bottom: 0, left: 200 }, toolQuery: "poste=1", toolIdentity: identity });
      return <ItemDetailPlanFrame plan={plan} />;
    }
    render(<TakeoffToolViewContext.Provider value={tools}><ActiveDetail /></TakeoffToolViewContext.Provider>);
    await settle();
    const { plan, planMark, atelierFrame } = tools.read();
    expect(plan?.painted).toBe(true);
    expect(planMark?.owner).toBe(plan);
    expect(atelierFrame?.owner).toBe(plan);
    const mark = { kind: "rectangle", label: "WC", box: { x0: 0.2, y0: 0.5, x1: 0.3, y1: 0.7 } } as const;
    act(() => { expect(planMark?.preview(mark)).toBe(true); });
    const overlay = () => screen.getByRole("img", { name: "Repère temporaire · WC" });
    expect(overlay().parentElement).toBe(page().parentElement);
    const fitted = shownWidth();
    act(() => { expect(tools.read().atelierFrame?.move({ x: 25, y: 60, zoom: 3 })).toBe(true); });
    await waitFor(() => expect(tools.read().atelierFrame?.position.zoom).toBe(3));
    expect(tools.read().planMark?.current()).toEqual(mark);
    expect(Number(overlay().getAttribute("width"))).toBeCloseTo(fitted * 3);
    expect(sheetOffset().x + shownWidth() * 0.25).toBeCloseTo(600);
    expect(sheetOffset().y + Number(overlay().getAttribute("height")) * 0.6).toBeCloseTo(350);
    act(() => { expect(tools.read().atelierFrame?.move({ x: 50, y: 50, zoom: 1 })).toBe(true); });
    await waitFor(() => expect(tools.read().atelierFrame?.position.zoom).toBe(1));
    expect(Number(overlay().getAttribute("width"))).toBeCloseTo(fitted);
    fireEvent.click(screen.getByRole("button", { name: "Effacer" }));
    expect(tools.read().planMark?.current()).toBeNull();
  });

  it("draws its page on the new canvas and zooms with Ctrl + wheel, from the fitted view as a new frame starts", async () => {
    stubPdf();
    const zoomIn = () => fireEvent.wheel(screen.getByTestId("poste-detail-plan"), { ctrlKey: true, deltaY: -100 });

    const { rerender } = render(<Detail estimate="devis-1" />);
    await settle();
    expect(drawnOn).toContain(page());
    const fitted = shownWidth();
    zoomIn();
    await wheelRest();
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
    await wheelRest();
    expect(shownWidth()).toBeGreaterThan(fitted);
    expect(drawnOn.at(-1)).toBe(page());
  });

  it("zooms the sheet around the pointer, even over a mark, without taking ordinary scrolling", async () => {
    stubPdf();
    render(<Detail estimate="devis-1" insets={{ top: 50, right: 250, bottom: 20, left: 100 }} onMark={vi.fn()} />);
    await settle();
    const mark = screen.getByRole("button", { name: "Repère fictif" });
    const before = { width: shownWidth(), offset: sheetOffset() };
    const anchor = { clientX: 380, clientY: 210, deltaY: -100 };

    expect(fireEvent.wheel(mark, anchor)).toBe(true);
    expect(shownWidth()).toBe(before.width);
    expect(fireEvent.wheel(mark, { ...anchor, metaKey: true })).toBe(false);
    await wheelRest();
    const after = { width: shownWidth(), offset: sheetOffset() };
    expect(after.width / before.width).toBeCloseTo(1.15);
    expect((anchor.clientX - after.offset.x) / after.width).toBeCloseTo((anchor.clientX - before.offset.x) / before.width);
    expect((anchor.clientY - after.offset.y) / after.width).toBeCloseTo((anchor.clientY - before.offset.y) / before.width);
  });

  // The owner's remark (2026-12-08): the workspace stopped the member's zoom at 16 × the fitted sheet, too far to read
  // the small labels of a large plan. The buttons and Ctrl/⌘ + wheel now go to 64 ×, and no further.
  it("lets the member zoom in past 16 × the fitted sheet, up to 64 ×, with the buttons or Ctrl + wheel", async () => {
    stubPdf();
    function Zoomable() {
      const plan = useItemDetailPlan({ resolution: ready, page: 1, pagesOfInterest: [1], emptyMessage: "Aucun plan.", onPage: () => undefined,
        insets: { top: 40, right: 200, bottom: 60, left: 100 } });
      return <><button type="button" onClick={plan.zoomIn}>Zoom avant</button><button type="button" onClick={plan.zoomOut}>Zoom arrière</button>
        <ItemDetailPlanFrame plan={plan} /></>;
    }
    render(<Zoomable />);
    await settle();
    const fitted = shownWidth();
    const zoomIn = screen.getByRole("button", { name: "Zoom avant" });

    for (let click = 0; click < 13; click += 1) fireEvent.click(zoomIn);
    await settle();
    expect(shownWidth() / fitted).toBeGreaterThan(16);
    for (let click = 0; click < 20; click += 1) fireEvent.click(zoomIn);
    await settle();
    expect(shownWidth() / fitted).toBeCloseTo(64);
    fireEvent.click(zoomIn);
    fireEvent.wheel(screen.getByTestId("poste-detail-plan"), { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 300 });
    await settle();
    expect(shownWidth() / fitted).toBeCloseTo(64);

    fireEvent.click(screen.getByRole("button", { name: "Zoom arrière" }));
    await settle();
    expect(shownWidth() / fitted).toBeCloseTo(64 / 1.25);
  });

  // Dogfood N67 (re-checked on main, 2026-12-08): the zoom's label stayed at « 100 % » while the plan was zoomed in and
  // out. It says the zoom shown over the fitted sheet, whatever changed it: the buttons, the wheel, a pinch, « Ajuster ».
  it("says the zoom shown in its label, after the buttons, the wheel and « Ajuster »", async () => {
    stubPdf();
    render(<ItemDetailPlanPane resolution={ready} page={1} pagesOfInterest={[1]} emptyMessage="Aucun plan." onPage={() => undefined}
      requestedMissing={false} fitFrame />);
    await settle();
    const zoom = within(screen.getByRole("toolbar", { name: "Zoom du plan" }));
    const label = () => zoom.getByRole("button", { name: /Rétablir le zoom à 100 %$/ });
    const frame = screen.getByTestId("poste-detail-plan");
    expect(label()).toHaveTextContent(/^100 %$/);
    expect(label()).toHaveAccessibleName("100 % · Rétablir le zoom à 100 %");

    fireEvent.click(zoom.getByRole("button", { name: "Zoom avant" }));
    await settle();
    expect(label()).toHaveTextContent(/^125 %$/);
    expect(label()).toHaveAccessibleName("125 % · Rétablir le zoom à 100 %");

    fireEvent.wheel(frame, { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 300 });
    await wheelRest();
    expect(label()).toHaveTextContent(/^144 %$/);

    fireEvent.click(zoom.getByRole("button", { name: "Ajuster" }));
    await settle();
    expect(label()).toHaveTextContent(/^100 %$/);
    fireEvent.click(zoom.getByRole("button", { name: "Zoom arrière" }));
    await settle();
    expect(label()).toHaveTextContent(/^80 %$/);
    fireEvent.click(label());
    await settle();
    expect(label()).toHaveTextContent(/^100 %$/);
  });

  // The workspace's toolbars (ItemDetailPlanRail, ItemDetailPlanToolbar) say the hook's zoom: a pinch, which only a
  // workspace takes, gives it once the fingers lift.
  it("gives the zoom a pinch leaves in a workspace", async () => {
    stubPdf();
    function Pinched() {
      const plan = useItemDetailPlan({ resolution: ready, page: 1, pagesOfInterest: [1], emptyMessage: "Aucun plan.", onPage: () => undefined,
        insets: { top: 20, right: 200, bottom: 30, left: 100 } });
      return <><output aria-label="Zoom du plan">{planZoomWords(plan.zoom).shown}</output><ItemDetailPlanFrame plan={plan} /></>;
    }
    render(<Pinched />);
    await settle();
    const zoom = screen.getByRole("status", { name: "Zoom du plan" });
    const frame = screen.getByTestId("poste-detail-plan");
    expect(zoom).toHaveTextContent(/^100 %$/);
    const first = { pointerId: 2, pointerType: "touch", isPrimary: true, button: 0 };
    const second = { pointerId: 3, pointerType: "touch", isPrimary: false, button: 0 };
    fireEvent.pointerDown(frame, { ...first, clientX: 300, clientY: 220 });
    fireEvent.pointerDown(frame, { ...second, clientX: 400, clientY: 220 });
    fireEvent.pointerMove(frame, { ...second, clientX: 450, clientY: 220 });
    fireEvent.pointerUp(frame, { ...second, clientX: 450, clientY: 220 });
    fireEvent.pointerUp(frame, { ...first, clientX: 300, clientY: 220 });
    await settle();
    expect(zoom).toHaveTextContent(/^150 %$/);
  });

  it("pans after a drag, keeps a simple mark click, and zooms a two-finger pinch without placing a mark", async () => {
    stubPdf();
    const onMark = vi.fn();
    render(<Detail estimate="devis-1" insets={{ top: 20, right: 200, bottom: 30, left: 100 }} onMark={onMark} />);
    await settle();
    const mark = screen.getByRole("button", { name: "Repère fictif" });
    const frame = screen.getByTestId("poste-detail-plan");
    const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
    const first = { pointerId: 2, pointerType: "touch", isPrimary: true, button: 0 };
    const second = { pointerId: 3, pointerType: "touch", isPrimary: false, button: 0 };
    const offset = sheetOffset();

    fireEvent.pointerDown(mark, { ...mouse, clientX: 300, clientY: 210 });
    fireEvent.pointerUp(mark, { ...mouse, clientX: 300, clientY: 210 });
    fireEvent.click(mark, { detail: 1 });
    expect(onMark).toHaveBeenCalledTimes(1);
    expect(sheetOffset()).toEqual(offset);

    fireEvent.pointerDown(mark, { ...mouse, clientX: 300, clientY: 210 });
    fireEvent.pointerMove(mark, { ...mouse, clientX: 303, clientY: 210 });
    expect(sheetOffset()).toEqual(offset);
    fireEvent.pointerMove(mark, { ...mouse, clientX: 360, clientY: 240 });
    fireEvent.pointerUp(mark, { ...mouse, clientX: 360, clientY: 240 });
    fireEvent.click(mark, { detail: 1 });
    expect(onMark).toHaveBeenCalledTimes(1);
    expect(sheetOffset().x).toBeCloseTo(offset.x + 60);
    expect(sheetOffset().y).toBeCloseTo(offset.y + 30);

    const before = { width: shownWidth(), offset: sheetOffset() };
    fireEvent.pointerDown(mark, { ...first, clientX: 300, clientY: 220 });
    fireEvent.pointerDown(frame, { ...second, clientX: 400, clientY: 220 });
    fireEvent.pointerMove(frame, { ...second, clientX: 450, clientY: 220 });
    fireEvent.pointerUp(frame, { ...second, clientX: 450, clientY: 220 });
    fireEvent.pointerUp(mark, { ...first, clientX: 300, clientY: 220 });
    fireEvent.click(mark, { detail: 1 });
    expect(onMark).toHaveBeenCalledTimes(1);
    const after = { width: shownWidth(), offset: sheetOffset() };
    expect(after.width / before.width).toBeCloseTo(1.5);
    expect((375 - after.offset.x) / after.width).toBeCloseTo((350 - before.offset.x) / before.width);
    expect((220 - after.offset.y) / after.width).toBeCloseTo((220 - before.offset.y) / before.width);
  });

  // Recorded on the owner's session: he pans by holding the wheel (the middle button), as in CAD software, and every such
  // drag left the plan still. Whatever tool lies over the plan, the middle button pans and reaches no tool.
  it("pans with the middle button at once, whatever tool lies over the plan, and gives that tool nothing", async () => {
    stubPdf();
    const seen = { press: vi.fn(), capture: vi.fn(), click: vi.fn(), aux: vi.fn() };
    const tool = <div data-testid="outil-fictif" onPointerDownCapture={seen.capture} onPointerDown={seen.press} onClick={seen.click}
      onAuxClick={seen.aux}>Outil fictif</div>;
    render(<div onAuxClick={seen.aux}><Detail estimate="devis-1" insets={{ top: 20, right: 200, bottom: 30, left: 100 }} tool={tool} /></div>);
    await settle();
    const target = screen.getByTestId("outil-fictif");
    const frame = screen.getByTestId("poste-detail-plan");
    const middle = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 1, buttons: 4 };
    const offset = sheetOffset();

    // The browser's own use of the press (autoscroll on Windows and Linux) is taken; the frame keeps the pointer.
    expect(fireEvent.pointerDown(target, { ...middle, clientX: 300, clientY: 210 })).toBe(false);
    expect(fireEvent.mouseDown(target, { button: 1 })).toBe(false);
    fireEvent.pointerMove(frame, { ...middle, clientX: 302, clientY: 211 });
    expect(sheetOffset()).toEqual({ x: offset.x + 2, y: offset.y + 1 });
    fireEvent.pointerMove(frame, { ...middle, clientX: 360, clientY: 240 });
    fireEvent.pointerUp(frame, { ...middle, buttons: 0, clientX: 360, clientY: 240 });
    expect(fireEvent(frame, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }))).toBe(false);
    expect(sheetOffset().x).toBeCloseTo(offset.x + 60);
    expect(sheetOffset().y).toBeCloseTo(offset.y + 30);
    expect(seen.capture).not.toHaveBeenCalled();
    expect(seen.press).not.toHaveBeenCalled();
    expect(seen.click).not.toHaveBeenCalled();
    expect(seen.aux).not.toHaveBeenCalled();

    // Released, the plan stays where it was taken; the next primary press is the tool's again.
    fireEvent.pointerMove(frame, { ...middle, buttons: 0, clientX: 400, clientY: 260 });
    expect(sheetOffset().x).toBeCloseTo(offset.x + 60);
    fireEvent.pointerDown(target, { ...middle, button: 0, buttons: 1, clientX: 300, clientY: 210 });
    expect(seen.press).toHaveBeenCalledTimes(1);
  });

  it("reads a finger's press as a tap under its 8 px slop and as a pan past it", async () => {
    stubPdf();
    const onMark = vi.fn();
    render(<Detail estimate="devis-1" insets={{ top: 20, right: 200, bottom: 30, left: 100 }} onMark={onMark} />);
    await settle();
    const mark = screen.getByRole("button", { name: "Repère fictif" });
    const finger = { pointerId: 2, pointerType: "touch", isPrimary: true, button: 0 };
    const offset = sheetOffset();
    fireEvent.pointerDown(mark, { ...finger, clientX: 300, clientY: 210 });
    fireEvent.pointerMove(mark, { ...finger, clientX: 306, clientY: 213 });
    fireEvent.pointerUp(mark, { ...finger, clientX: 306, clientY: 213 });
    fireEvent.click(mark, { detail: 1 });
    expect(onMark).toHaveBeenCalledTimes(1);
    expect(sheetOffset()).toEqual(offset);
    fireEvent.pointerDown(mark, { ...finger, clientX: 300, clientY: 210 });
    fireEvent.pointerMove(mark, { ...finger, clientX: 320, clientY: 210 });
    fireEvent.pointerUp(mark, { ...finger, clientX: 320, clientY: 210 });
    expect(sheetOffset().x).toBeCloseTo(offset.x + 20);
  });

  it("lets a palm beside a pen move nothing, while the pen is down, just after it lifts, or wider than a fingertip", async () => {
    stubPdf();
    render(<Detail estimate="devis-1" insets={{ top: 20, right: 200, bottom: 30, left: 100 }} />);
    await settle();
    const frame = screen.getByTestId("poste-detail-plan");
    const at = (type: "pointerDown" | "pointerMove" | "pointerUp", init: Record<string, unknown>, timeStamp: number) => {
      const event = createEvent[type](frame, init);
      Object.defineProperty(event, "timeStamp", { value: timeStamp });
      fireEvent(frame, event);
    };
    const pen = { pointerId: 5, pointerType: "pen", isPrimary: true, button: 0 };
    const palm = (pointerId: number, width = 10) => ({ pointerId, pointerType: "touch", isPrimary: true, button: 0, width, height: width });
    const offset = sheetOffset();
    at("pointerDown", { ...pen, clientX: 500, clientY: 300 }, 1_000);
    at("pointerDown", { ...palm(20), clientX: 560, clientY: 380 }, 1_010);
    at("pointerMove", { ...palm(20), clientX: 620, clientY: 420 }, 1_020);
    at("pointerUp", { ...palm(20), clientX: 620, clientY: 420 }, 1_030);
    at("pointerUp", { ...pen, clientX: 500, clientY: 300 }, 1_040);
    at("pointerDown", { ...palm(21), clientX: 560, clientY: 380 }, 1_040 + PALM_AFTER_PEN_MS - 1);
    at("pointerMove", { ...palm(21), clientX: 620, clientY: 420 }, 1_600);
    at("pointerUp", { ...palm(21), clientX: 620, clientY: 420 }, 1_610);
    at("pointerDown", { ...palm(22, PALM_CONTACT_PX + 1), clientX: 560, clientY: 380 }, 5_000);
    at("pointerMove", { ...palm(22, PALM_CONTACT_PX + 1), clientX: 620, clientY: 420 }, 5_010);
    at("pointerUp", { ...palm(22, PALM_CONTACT_PX + 1), clientX: 620, clientY: 420 }, 5_020);
    expect(sheetOffset()).toEqual(offset);
    // A fingertip, the pen long lifted, pans.
    at("pointerDown", { ...palm(23), clientX: 560, clientY: 380 }, 6_000);
    at("pointerMove", { ...palm(23), clientX: 600, clientY: 380 }, 6_010);
    at("pointerUp", { ...palm(23), clientX: 600, clientY: 380 }, 6_020);
    expect(sheetOffset().x).toBeCloseTo(offset.x + 40);
  });

  it("keeps the plan where it is, once held, when what the panels leave free changes", async () => {
    stubPdf();
    let hold: (() => void) | undefined;
    function Held({ insets }: { insets: ItemDetailPlanInsets }) {
      const plan = useItemDetailPlan({ resolution: ready, page: 1, pagesOfInterest: [1], emptyMessage: "Aucun plan.", onPage: () => undefined, insets });
      return <ItemDetailPlanFrame plan={plan} layer={(frame) => { hold = frame.hold; return null; }} />;
    }
    const { rerender } = render(<Held insets={{ top: 20, right: 200, bottom: 30, left: 100 }} />);
    await settle();
    const fitted = sheetOffset();
    // Not held: a panel folding re-fits the plan.
    rerender(<Held insets={{ top: 20, right: 40, bottom: 30, left: 100 }} />);
    await settle();
    const refitted = sheetOffset();
    expect(refitted).not.toEqual(fitted);
    // Held (a hand tool turned on): the next fold leaves it where it is.
    act(() => hold?.());
    rerender(<Held insets={{ top: 20, right: 200, bottom: 120, left: 100 }} />);
    await settle();
    expect(sheetOffset()).toEqual(refitted);
  });

    it("keeps a mouse rectangle stable during wheel zoom and cancels a touch rectangle when a pinch begins", async () => {
    stubPdf();
    const finished = vi.fn();
    const captures = new Map<number, Element>();
    vi.spyOn(Element.prototype, "setPointerCapture").mockImplementation(function (this: Element, id) {
      const previous = captures.get(id);
      captures.set(id, this);
      if (previous && previous !== this) fireEvent.lostPointerCapture(previous, { pointerId: id });
    });
    vi.spyOn(Element.prototype, "hasPointerCapture").mockImplementation(function (this: Element, id) { return captures.get(id) === this; });

    function RectangleTool() {
      const pointer = useRef<number | null>(null);
      return <div role="group" aria-label="Rectangle fictif" onPointerDown={(event) => {
        if (!event.isPrimary) return;
        event.stopPropagation();
        pointer.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
      }} onLostPointerCapture={() => { pointer.current = null; }} onPointerUp={(event) => {
        if (pointer.current !== event.pointerId) return;
        event.stopPropagation();
        pointer.current = null;
        finished();
      }} />;
    }

    render(<Detail estimate="devis-1" insets={{ top: 20, right: 200, bottom: 30, left: 100 }} tool={<RectangleTool />} />);
    await settle();
    const rectangle = screen.getByRole("group", { name: "Rectangle fictif" });
    const frame = screen.getByTestId("poste-detail-plan");
    const before = shownWidth();
    const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
    fireEvent.pointerDown(rectangle, { ...mouse, clientX: 300, clientY: 220 });
    expect(fireEvent.wheel(rectangle, { ctrlKey: true, deltaY: -100, clientX: 310, clientY: 220 })).toBe(false);
    expect(shownWidth()).toBe(before);
    fireEvent.pointerUp(rectangle, { ...mouse, clientX: 360, clientY: 250 });
    expect(finished).toHaveBeenCalledTimes(1);

    const first = { pointerId: 2, pointerType: "touch", isPrimary: true, button: 0 };
    const second = { pointerId: 3, pointerType: "touch", isPrimary: false, button: 0 };
    fireEvent.pointerDown(rectangle, { ...first, clientX: 300, clientY: 220 });
    expect(captures.get(first.pointerId)).toBe(rectangle);
    fireEvent.pointerDown(rectangle, { ...second, clientX: 400, clientY: 220 });
    expect(captures.get(first.pointerId)).toBe(frame);
    expect(captures.get(second.pointerId)).toBe(frame);
    fireEvent.pointerMove(frame, { ...second, clientX: 450, clientY: 220 });
    fireEvent.pointerUp(frame, { ...second, clientX: 450, clientY: 220 });
    fireEvent.pointerUp(rectangle, { ...first, clientX: 300, clientY: 220 });
    expect(shownWidth() / before).toBeCloseTo(1.5);
    expect(finished).toHaveBeenCalledTimes(1);
  });
});

// A click in a list beside the plan brings what it names into view (plan-bring.ts): zoomed in from the fitted sheet,
// in the middle of what the panels leave free, moving there in one short motion unless the system asks for less motion.
describe("the plan brought to what a list names", () => {
  const A3 = { width: 1190.55, height: 841.89 };
  const ready = { state: "ready", view: {
    plan: { key: "plan-fictif", name: "Plan fictif R+1", planFileId: "f0000000-0000-4000-8000-000000000001", generation: null,
      contentSha256: null, pageCount: 1, pagesRead: [1] },
    reading: null, document: { kind: "attested", href: "/plan-fictif.pdf" },
  } } as unknown as ItemDetailPlanResolution;
  const insets = { top: 40, right: 200, bottom: 60, left: 100 };
  const target = { x0: 0.7, y0: 0.2, x1: 0.72, y1: 0.23 };
  afterEach(() => {
    delete (Element.prototype as { animate?: unknown }).animate;
    vi.unstubAllGlobals();
  });

  function Detail({ box = target, zoomIfNeeded, free = insets }: { box?: typeof target; zoomIfNeeded?: boolean; free?: typeof insets }) {
    const plan = useItemDetailPlan({ resolution: ready, page: 1, pagesOfInterest: [1], emptyMessage: "Aucun plan.", onPage: () => undefined,
      insets: free });
    return <ItemDetailPlanFrame plan={plan} layer={(frame) => <button type="button"
      onClick={() => frame.bring(box, { outline: true, zoomIfNeeded })}>Repère dans la liste</button>} />;
  }

  async function settle() {
    for (let index = 0; index < 6; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  function stub(reduced: boolean) {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(700);
    getDocument.mockImplementation(() => ({
      promise: Promise.resolve({ numPages: 1, getPage: () => Promise.resolve({
        getViewport: ({ scale }: { scale: number }) => ({ width: A3.width * scale, height: A3.height * scale }),
        render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
      }) }),
      destroy: () => Promise.resolve(),
    }));
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduced && query.includes("reduce"), media: query,
      addEventListener: () => undefined, removeEventListener: () => undefined }));
    const animate = vi.fn(() => ({ cancel: vi.fn() }));
    Object.defineProperty(Element.prototype, "animate", { configurable: true, writable: true, value: animate });
    return animate;
  }

  const page = () => screen.getByRole("img", { name: "Plan fictif R+1, page 1" }) as HTMLCanvasElement;
  const sheet = () => {
    const [, x, y] = /translate\(([^,]+)px, ([^)]+)px\)/.exec(page().parentElement!.style.transform)!;
    return { x: Number(x), y: Number(y), width: Number.parseFloat(page().style.width) };
  };

  it("zooms in on the target and lays it in the middle of the free area, outlined for a moment", async () => {
    const animate = stub(false);
    render(<Detail />);
    await settle();
    const fitted = sheet();
    fireEvent.click(screen.getByRole("button", { name: "Repère dans la liste" }));
    await settle();
    const brought = sheet();
    expect(brought.width).toBeGreaterThan(fitted.width);
    const scale = brought.width / A3.width;
    const centre = { x: brought.x + (target.x0 + target.x1) / 2 * A3.width * scale, y: brought.y + (target.y0 + target.y1) / 2 * A3.height * scale };
    const free = { x0: insets.left, y0: insets.top, x1: 1000 - insets.right, y1: 700 - insets.bottom };
    expect(centre.x).toBeGreaterThan(free.x0);
    expect(centre.x).toBeLessThan(free.x1);
    expect(centre.y).toBeGreaterThan(free.y0);
    expect(centre.y).toBeLessThan(free.y1);
    expect(screen.getByTestId("plan-brought")).toBeInTheDocument();
    expect(animate).toHaveBeenCalled();
  });

  it("keeps the scale for a mark already readable on screen, asked so (a count mark): it is centred and outlined", async () => {
    stub(false);
    const readable = { x0: 0.6, y0: 0.2, x1: 0.66, y1: 0.26 };
    render(<Detail box={readable} zoomIfNeeded />);
    await settle();
    const fitted = sheet();
    fireEvent.click(screen.getByRole("button", { name: "Repère dans la liste" }));
    await settle();
    const brought = sheet();
    expect(brought.width).toBeCloseTo(fitted.width, 3);
    const scale = brought.width / A3.width;
    const centre = { x: brought.x + (readable.x0 + readable.x1) / 2 * A3.width * scale, y: brought.y + (readable.y0 + readable.y1) / 2 * A3.height * scale };
    expect(Math.abs(centre.x - (insets.left + (1000 - insets.left - insets.right) / 2))).toBeLessThan(2);
    expect(Math.abs(centre.y - (insets.top + (700 - insets.top - insets.bottom) / 2))).toBeLessThan(2);
    expect(screen.getByTestId("plan-brought")).toBeInTheDocument();
  });

  it("still zooms in on a mark drawn too small to make out, asked so", async () => {
    stub(false);
    render(<Detail zoomIfNeeded />);
    await settle();
    const fitted = sheet();
    fireEvent.click(screen.getByRole("button", { name: "Repère dans la liste" }));
    await settle();
    expect(sheet().width).toBeGreaterThan(fitted.width);
  });

  it("brings into the middle of what the panels leave free now, after a panel opened under the plan", async () => {
    stub(false);
    const view = render(<Detail />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Repère dans la liste" }));
    await settle();
    // A bottom sheet opens over the lower half of the frame.
    const opened = { ...insets, bottom: 400 };
    view.rerender(<Detail free={opened} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Repère dans la liste" }));
    await settle();
    const brought = sheet();
    const scale = brought.width / A3.width;
    const centre = { x: brought.x + (target.x0 + target.x1) / 2 * A3.width * scale, y: brought.y + (target.y0 + target.y1) / 2 * A3.height * scale };
    expect(Math.abs(centre.x - (opened.left + (1000 - opened.left - opened.right) / 2))).toBeLessThan(2);
    expect(Math.abs(centre.y - (opened.top + (700 - opened.top - opened.bottom) / 2))).toBeLessThan(2);
  });

  it("counts a bring as a navigation of the member's: an aim still waiting gives way to it", async () => {
    stub(false);
    const seen = { movedAt: () => 0 };
    function Watched() {
      const plan = useItemDetailPlan({ resolution: ready, page: 1, pagesOfInterest: [1], emptyMessage: "Aucun plan.", onPage: () => undefined, insets });
      useEffect(() => { seen.movedAt = plan.movedAt; });
      return <ItemDetailPlanFrame plan={plan} layer={(frame) => <button type="button" onClick={() => frame.bring(target)}>Repère dans la liste</button>} />;
    }
    render(<Watched />);
    await settle();
    const asked = performance.now();
    expect(seen.movedAt()).toBeLessThan(asked);
    fireEvent.click(screen.getByRole("button", { name: "Repère dans la liste" }));
    await settle();
    expect(seen.movedAt()).toBeGreaterThanOrEqual(asked);
  });

  it("moves without a motion for who asked the system for less", async () => {
    const animate = stub(true);
    render(<Detail />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Repère dans la liste" }));
    await settle();
    expect(animate).not.toHaveBeenCalled();
  });
});
