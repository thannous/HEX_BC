import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler, useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Reported by members (2026-12-08): moving or zooming the plan of a poste ended in « Maximum update depth exceeded », the
// screen broken. Each step of a gesture drew the view, then two layers copied the new frame into their scope's state from
// an effect: a second update per step, of a lower priority than the pointer's. On a plan slower to draw than the pointer
// moves, an update was always left waiting at each commit, and React counted them as nested updates until it threw.
// Written with the fix: the plan and its layers, on fictional marks and tracés, moved by bursts of events, each one handled
// on its own as a browser dispatches them; a step of a gesture is laid on the sheet once per animation frame, outside
// React, the screen drawn once when the gesture ends, and nothing it draws asks for another update.

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));

import { CountMarksLayer } from "@/components/takeoff/count-marks/CountMarksLayer";
import { CountMarksScope, useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { CountMarksPanel } from "@/components/takeoff/count-marks/CountMarksPanel";
import { ANSWER, answer, double as marksDouble, id, mark, PROJECT, summary, view } from "@/components/takeoff/count-marks/CountMarks.test-utils";
import { CountSymbolReviewReader } from "@/components/takeoff/count-marks/CountSymbolReview";
import { CountSymbolReviewProvider, useGuidingSymbols } from "@/components/takeoff/count-marks/CountSymbolReviewQueue";
import { CountSymbolSearchScope } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandMeasuresScope } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import { double as tracesDouble, page as tracesPage, target, trace } from "@/components/takeoff/hand-measures/HandMeasures.test-utils";
import { IdenticalSymbolsLayer } from "@/components/takeoff/identical-symbols/IdenticalSymbolsLayer";
import { ItemDetailPlanFrame, useItemDetailPlan, type ItemDetailPageFrame, type ItemDetailPlanResolution } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { ItemDetailPlanHost, WithItemPlan } from "./ItemDetailPlanHost";
import { PlanLayersOverlay } from "@/components/takeoff/plan-layers/PlanLayersOverlay";
import { PdfPagePreviews } from "@/components/takeoff/review/pdf-page-previews";
import { PlanLayersScope } from "@/components/takeoff/plan-layers/PlanLayersScope";
import { WHEEL_REST_MS } from "@/components/takeoff/item-detail/usePlanLiveView";
import type { TakeoffCountMark } from "@/lib/takeoff/count-marks";
import type { ItemDetailReading } from "@/lib/takeoff/item-detail";

const ready = { state: "ready", view: {
  plan: { key: "plan-fictif", name: "Plan fictif R+1", planFileId: "f0000000-0000-4000-8000-000000000001", generation: null,
    contentSha256: null, pageCount: 9, pagesRead: [7] },
  reading: null, document: { kind: "attested", href: "/plan-fictif.pdf" },
} } as unknown as ItemDetailPlanResolution;

// Four hundred marks spread over the page, and a poste's tracé: what the layers draw at every step.
const MARKS = Array.from({ length: 400 }, (_, n) => mark(n + 1, { x: ((n * 37) % 100) / 100 + 0.004, y: ((n * 53) % 100) / 100 + 0.004 }));

/** The frame the layers were last given, and the labels the marks' scope last handed its readers. */
let given: ItemDetailPageFrame | null = null;
let labels: Record<string, string> | undefined;
function KeepFrame({ frame }: { frame: ItemDetailPageFrame }) {
  useEffect(() => { given = frame; });
  return null;
}
function KeepLabels() {
  const kept = useCountMarks()?.itemLabels;
  useEffect(() => { labels = kept; });
  return null;
}

/** The detail as it holds the plan: the view's hook above the scopes, the layers over the page. */
function Detail({ children, page = 7 }: { children?: ReactNode; page?: number }) {
  const plan = useItemDetailPlan({ resolution: ready, page, pagesOfInterest: [2, 7], emptyMessage: "Aucun plan.", onPage: () => undefined,
    insets: { top: 40, right: 200, bottom: 60, left: 100 } });
  return (
    <CountMarksScope projectId={PROJECT} answer={answer} page={7} itemLabels={{}} reader={marks.reader}>
      <HandMeasuresScope projectId={PROJECT} target={target} page={7} client={traces.client} showPage={() => undefined}>
        <PlanLayersScope projectId={PROJECT} sheet={null} activeItemId={target.itemId} panelOpen={false}>
          <ItemDetailPlanFrame plan={plan} layer={(frame) => (
            <>
              <PlanLayersOverlay frame={frame} />
              <CountMarksLayer frame={frame} />
              <HandMeasuresLayer frame={frame} />
              <IdenticalSymbolsLayer frame={frame} projectId={PROJECT} />
              <KeepFrame frame={frame} />
            </>
          )} />
          <KeepLabels />
          {children}
        </PlanLayersScope>
      </HandMeasuresScope>
    </CountMarksScope>
  );
}

let marks: ReturnType<typeof marksDouble>;
let traces: ReturnType<typeof tracesDouble>;
/** The animation frames asked for, run by the test: a frame is the time between two of them. */
const frames: FrameRequestCallback[] = [];
let frame = 0;
/** Each commit of the tree, with the frame it happened in. */
const commits: number[] = [];

async function nextFrame() {
  frame += 1;
  await act(async () => {
    for (const callback of frames.splice(0)) callback(performance.now());
  });
}
async function settle() {
  for (let index = 0; index < 6; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function mount() {
  render(<Profiler id="plan" onRender={() => { commits.push(frame); }}><Detail /></Profiler>);
  await settle();
  await nextFrame();
  await settle();
  const plan = screen.getByTestId("poste-detail-plan");
  // The layers are there, on the page drawn: the marks of the part shown, the poste's tracé.
  expect(Number(screen.getByTestId("reperes-calque").getAttribute("data-drawn"))).toBeGreaterThan(100);
  return plan;
}

const sheetTransform = () => screen.getByRole("img", { name: /^Plan fictif R\+1, page \d$/ }).parentElement!.style.transform;
/** Where the sheet is laid now: its pan, and a gesture's zoom over the page drawn. */
function laid() {
  const transform = sheetTransform();
  const [, x, y] = /translate\(([^,]+)px, ([^)]+)px\)/.exec(transform)!.map(Number);
  const scale = /scale\(([^)]+)\)/.exec(transform);
  return { x: x!, y: y!, scale: scale ? Number(scale[1]) : 1 };
}
/** The marks the layer draws. */
const drawnMarks = () => new Set(within(screen.getByTestId("reperes-calque")).queryAllByTestId("repere")
  .map((element) => element.getAttribute("data-mark")));
/** The marks of `list` the frame (1000 × 700) shows of the page now, a hair inside its edges. */
function marksInSight(list: readonly TakeoffCountMark[] = MARKS) {
  const at = laid();
  const scale = given!.scale * at.scale;
  const [width, height] = [1190.55 * scale, 841.89 * scale];
  const seen = { x0: -at.x / width + 0.01, x1: (1000 - at.x) / width - 0.01, y0: -at.y / height + 0.01, y1: (700 - at.y) / height - 0.01 };
  return list.filter(({ x, y }) => x !== null && y !== null && x >= seen.x0 && x <= seen.x1 && y >= seen.y0 && y <= seen.y1)
    .map(({ markId }) => markId);
}
const sheetWidth = () => Number.parseFloat(screen.getByRole("img", { name: "Plan fictif R+1, page 7" }).style.width);
const sheetHeight = () => Number.parseFloat(screen.getByRole("img", { name: "Plan fictif R+1, page 7" }).style.height);

beforeEach(() => {
  given = null;
  labels = undefined;
  frame = 0;
  commits.length = 0;
  frames.length = 0;
  marks = marksDouble(view(MARKS));
  traces = tracesDouble({ pages: [tracesPage({ page: 7, traces: [trace(1, [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.1 }])] })] });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(700);
  getDocument.mockImplementation(() => ({
    promise: Promise.resolve({ numPages: 9, getPage: () => Promise.resolve({
      getViewport: ({ scale }: { scale: number }) => ({ width: 1190.55 * scale, height: 841.89 * scale }),
      render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
    }) }),
    destroy: () => Promise.resolve(),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  getDocument.mockReset();
});

describe("the plan moved by bursts of events", () => {
  // Measured on a fictional A0 with a thousand marks (pdf-bench, 2026-12-09): drawn once per frame, a drag still redrew
  // every layer at each frame, and the plan lagged the finger. The view now follows the pointer on the sheet's transform
  // alone, and the screen is drawn once, when the gesture ends.
  it("follows a drag at every frame without drawing the screen again, and draws its last position once at the end", async () => {
    const plan = await mount();
    const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
    const [, x0, y0] = /translate\(([^,]+)px, ([^)]+)px\)/.exec(sheetTransform())!.map(Number);
    fireEvent.pointerDown(plan, { ...mouse, clientX: 500, clientY: 300 });
    const from = commits.length;
    // Sixty frames, four moves in each: a fast mouse on a plan slower to draw than its events.
    let x = 500;
    for (let step = 0; step < 60; step += 1) {
      for (let move = 0; move < 4; move += 1) await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: (x += 3), clientY: 300 + step }); });
      await nextFrame();
      // The sheet is where the pointer is at each frame.
      const [, xs, ys] = /translate\(([^,]+)px, ([^)]+)px\)/.exec(sheetTransform())!.map(Number);
      expect(xs! - x0!).toBeCloseTo(x - 500, 3);
      expect(ys! - y0!).toBeCloseTo(step, 3);
    }
    // One commit at most during the drag: the grabbing hand shown once the pointer passed its slop.
    expect(commits.length - from).toBeLessThanOrEqual(1);
    fireEvent.pointerUp(plan, { ...mouse, clientX: x, clientY: 359 });
    expect(commits.length - from).toBeLessThanOrEqual(2);
    // The plan went where the pointer went: 720 pixels across, 59 down, drawn there with nothing left of the gesture.
    expect(sheetTransform()).not.toContain("scale");
    const [, x1, y1] = /translate\(([^,]+)px, ([^)]+)px\)/.exec(sheetTransform())!.map(Number);
    expect(x1! - x0!).toBeCloseTo(720);
    expect(y1! - y0!).toBeCloseTo(59);
  });

  it("pans with one finger without measuring the frame or rendering a mouse cursor on each drag", async () => {
    const plan = await mount();
    const finger = { pointerId: 2, pointerType: "touch", isPrimary: true, button: 0 };
    const start = laid();
    fireEvent.pointerDown(plan, { ...finger, clientX: 400, clientY: 300 });
    const from = commits.length;
    const rect = vi.spyOn(plan, "getBoundingClientRect");
    for (let i = 1; i <= 10; i++) {
      fireEvent.pointerMove(plan, { ...finger, clientX: 400 + i * 10, clientY: 300 + i * 5 });
      await nextFrame();
    }
    expect(commits.length - from).toBe(0);
    expect(rect).not.toHaveBeenCalled();
    fireEvent.pointerUp(plan, { ...finger, clientX: 500, clientY: 350 });
    expect(laid().x - start.x).toBeCloseTo(100);
    expect(laid().y - start.y).toBeCloseTo(50);
  });

  it("measures a pinch once and keeps its anchor when an ancestor scrolls", async () => {
    const plan = await mount();
    const start = laid();
    let top = 40;
    const bounds = vi.spyOn(plan, "getBoundingClientRect").mockImplementation(() => new DOMRect(80, top, 1000, 700));
    const first = { pointerId: 2, pointerType: "touch", isPrimary: true, button: 0 };
    const second = { ...first, pointerId: 3, isPrimary: false };
    fireEvent.pointerDown(plan, { ...first, clientX: 480, clientY: 340 });
    fireEvent.pointerDown(plan, { ...second, clientX: 680, clientY: 340 });
    fireEvent.pointerMove(plan, { ...first, clientX: 430, clientY: 340 });
    fireEvent.pointerMove(plan, { ...second, clientX: 730, clientY: 340 });
    await nextFrame();
    expect(bounds).toHaveBeenCalledTimes(1);
    expect(laid().x).toBeCloseTo(500 - (500 - start.x) * 1.5, 2);
    top = 20;
    fireEvent.scroll(plan.parentElement!);
    fireEvent.pointerMove(plan, { ...second, clientX: 730, clientY: 340 });
    await nextFrame();
    expect(laid().y).toBeCloseTo(320 - (300 - start.y) * 1.5, 2);
    fireEvent.pointerUp(plan, { ...second, clientX: 730, clientY: 340 });
    fireEvent.pointerUp(plan, { ...first, clientX: 430, clientY: 340 });
  });

  it("follows a two-finger pinch at every frame without drawing the screen again, and draws the fingers' last places at the end", async () => {
    const plan = await mount();
    const first = { pointerId: 2, pointerType: "touch", isPrimary: true, button: 0 };
    const second = { pointerId: 3, pointerType: "touch", isPrimary: false, button: 0 };
    const width = sheetWidth();
    fireEvent.pointerDown(plan, { ...first, clientX: 400, clientY: 300 });
    fireEvent.pointerDown(plan, { ...second, clientX: 600, clientY: 300 });
    const from = commits.length;
    // Forty frames, each finger moving twice in each.
    let spread = 200;
    for (let step = 0; step < 40; step += 1) {
      for (let move = 0; move < 2; move += 1) {
        spread += 2;
        await act(async () => { fireEvent.pointerMove(plan, { ...first, clientX: 500 - spread / 2, clientY: 300 }); });
        await act(async () => { fireEvent.pointerMove(plan, { ...second, clientX: 500 + spread / 2, clientY: 300 }); });
      }
      await nextFrame();
      // The page drawn is scaled as the fingers spread, about its corner; it is not drawn again meanwhile.
      const scaled = Number(/scale\(([^)]+)\)/.exec(sheetTransform())![1]);
      expect(scaled).toBeCloseTo(spread / 200, 2);
      expect(sheetWidth()).toBe(width);
    }
    expect(commits.length - from).toBe(0);
    fireEvent.pointerUp(plan, { ...second, clientX: 500 + spread / 2, clientY: 300 });
    fireEvent.pointerUp(plan, { ...first, clientX: 500 - spread / 2, clientY: 300 });
    // The sheet drawn at the last step's scale, in one view; the page then drawn sharper at it.
    expect(sheetWidth() / width).toBeCloseTo(spread / 200, 2);
    expect(sheetTransform()).not.toContain("scale");
    expect(commits.length - from).toBeLessThanOrEqual(2);
    // The sharper page starts 160 ms later and shows once drawn, two commits more: a slow machine gets there meanwhile.
    await settle();
    expect(commits.length - from).toBeLessThanOrEqual(4);
  });

  it("settles spaced wheel notches and repaints the PDF without rendering the poste panels", async () => {
    const renderWorkspace = vi.fn(() => <WithItemPlan>{(plan) => <ItemDetailPlanFrame plan={plan} />}</WithItemPlan>);
    render(<ItemDetailPlanHost shown options={{ resolution: ready,
      page: 7, pagesOfInterest: [7], emptyMessage: "Aucun plan." }}>{renderWorkspace}</ItemDetailPlanHost>);
    await settle();
    await nextFrame();
    await settle();
    const frame = screen.getByTestId("poste-detail-plan");
    const originalWidth = sheetWidth();
    renderWorkspace.mockClear();
    for (const count of [1, 2]) {
      fireEvent.wheel(frame, { ctrlKey: true, deltaY: -10, clientX: 500, clientY: 300 });
      await nextFrame();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, WHEEL_REST_MS + 20)); });
      await settle();
      expect(sheetWidth() / originalWidth).toBeCloseTo(1.15 ** count, 2);
      expect(renderWorkspace).not.toHaveBeenCalled();
    }
  });

  it("follows Ctrl + wheel zooms at every frame, and draws the last one once the wheel rests", async () => {
    const plan = await mount();
    const width = sheetWidth();
    const from = commits.length;
    for (let step = 0; step < 8; step += 1) {
      for (let notch = 0; notch < 3; notch += 1) await act(async () => { fireEvent.wheel(plan, { ctrlKey: true, deltaY: -10, clientX: 500, clientY: 300 }); });
      await nextFrame();
      expect(Number(/scale\(([^)]+)\)/.exec(sheetTransform())![1])).toBeCloseTo(1.15 ** (3 * (step + 1)), 4);
    }
    expect(commits.length - from).toBe(0);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, WHEEL_REST_MS + 20)); });
    await settle();
    expect(sheetWidth() / width).toBeCloseTo(1.15 ** 24, 1);
    expect(sheetTransform()).not.toContain("scale");
    // As after a pinch: the last zoom drawn, then the sharper page where the machine is slow.
    expect(commits.length - from).toBeLessThanOrEqual(4);
  });

  it("centres a point at the zoom given last, when a step of the wheel still waits for its frame", async () => {
    const plan = await mount();
    // Two notches in one frame: the first is drawn at once, the second waits.
    await act(async () => { fireEvent.wheel(plan, { ctrlKey: true, deltaY: -10, clientX: 500, clientY: 300 }); });
    await act(async () => { fireEvent.wheel(plan, { ctrlKey: true, deltaY: -10, clientX: 500, clientY: 300 }); });
    // A key that nudges a pointer, a tracé chosen in the list: the point is brought to the middle of what the panels leave.
    await act(async () => { given!.centre({ x: 0.25, y: 0.75 }); });
    await nextFrame();
    await settle();
    const [, x, y] = /translate\(([^,]+)px, ([^)]+)px\)/.exec(sheetTransform())!.map(Number);
    // The frame is 1000 by 700 and the panels take 100 and 200 at the sides, 40 and 60 above and below: its middle.
    expect(x! + 0.25 * sheetWidth()).toBeCloseTo(450, 0);
    expect(y! + 0.75 * sheetHeight()).toBeCloseTo(340, 0);
  });

  it("hands the marks the same labels while their content is the same, whatever the screen builds at each step", async () => {
    const plan = await mount();
    const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
    const before = labels;
    expect(before).toBeDefined();
    fireEvent.pointerDown(plan, { ...mouse, clientX: 500, clientY: 300 });
    for (let step = 0; step < 5; step += 1) {
      await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: 520 + step * 10, clientY: 300 }); });
      await nextFrame();
    }
    fireEvent.pointerUp(plan, { ...mouse, clientX: 560, clientY: 300 });
    // The detail gave a new object at each of these steps (`itemLabels={{}}`): the marks drawn are not made again for it.
    expect(labels).toBe(before);
  });
});

// The guided review of a search by example, on the same plan: its candidates, and the sheet they were found on.
const ITEM = "b0000000-0000-4000-8000-000000000009";
const PLAN = "b1000000-0000-4000-8000-000000000001";
const JOB = "f0000000-0000-4000-8000-000000000001";
const candidate = (n: number, x: number): TakeoffCountMark => mark(n, { x, y: 0.5, box: null, proposals: [{ answerId: ANSWER,
  method: "symbol_vector", methodVersion: "1", sourceKey: `symbole:${n}`, sourceRef: null, qualified: true, diameterMm: null, x, y: 0.5,
  box: [x - 0.01, 0.49, x + 0.01, 0.51], state: "proposed", itemId: ITEM }] as never });
const search = {
  report: { example: { answerId: ANSWER, page: 7, box: { x0: 0.1, y0: 0.1, x1: 0.12, y1: 0.12 }, isEquipment: true }, exclusions: [],
    elapsedMs: 1, omittedPlans: 0, plans: [{ answerId: ANSWER, planKey: PLAN, fileId: JOB, jobId: JOB, generation: null, planName: "Plan fictif",
      revision: null, sha256: "0".repeat(64), pages: [{ page: 7, status: "vector", matches: 2 }] }] },
  added: 2, answerIds: [ANSWER], stale: false, verifiedTotal: null,
};
const readings = [{ planKey: PLAN, sent: false, answer: { answerId: ANSWER, jobId: JOB, searchedPages: [2, 7], unreadablePages: [] } }] as
  unknown as ItemDetailReading[];
const reviewed = { state: "ready", view: { ...(ready as Extract<ItemDetailPlanResolution, { state: "ready" }>).view,
  reading: { answer: { answerId: ANSWER } } } } as unknown as ItemDetailPlanResolution;

function GuidedPlan() {
  const plan = useItemDetailPlan({ resolution: reviewed, page: 7, pagesOfInterest: [2, 7], emptyMessage: "Aucun plan.", onPage: () => undefined,
    insets: { top: 40, right: 200, bottom: 60, left: 100 } });
  return (
    <CountMarksScope projectId={PROJECT} answer={{ ...answer, scopePages: [7] }} page={7} itemLabels={{}} reader={marks.reader}>
      <CountSymbolSearchScope projectId={PROJECT} itemId={ITEM} source={{ answerId: ANSWER, page: 7 }} readings={readings}
        onSaved={() => undefined} onPage={() => undefined}>
        <CountSymbolReviewReader className="">
          <ItemDetailPlanFrame plan={plan} layer={(frame) => <CountMarksLayer frame={frame} />} />
          <CountMarksPanel />
          <button type="button" onClick={plan.zoomIn}>Zoom avant</button>
          <button type="button" onClick={plan.fit}>Ajuster</button>
        </CountSymbolReviewReader>
      </CountSymbolSearchScope>
    </CountMarksScope>
  );
}

// Review of the plan viewer's branch (2026-12-09): a gesture was ended by any input's release, a held drag went on moving
// the next page or undid a mark brought, and what a long pan showed had no marks until the pointer lifted.
describe("a gesture and its owner", () => {
  const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };

  it("leaves the next page where it is shown when a drag held across the turn moves on", async () => {
    const turner: { turn?: (page: number) => void } = {};
    function Turning() {
      const [page, setPage] = useState(7);
      useEffect(() => { turner.turn = setPage; }, []);
      return <Detail page={page} />;
    }
    render(<Turning />);
    await settle();
    await nextFrame();
    await settle();
    const plan = screen.getByTestId("poste-detail-plan");
    fireEvent.pointerDown(plan, { ...mouse, clientX: 500, clientY: 300 });
    await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: 560, clientY: 300 }); });
    await nextFrame();
    await act(async () => turner.turn!(8));
    await settle();
    const shown = laid();
    await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: 561, clientY: 300 }); });
    await nextFrame();
    expect(laid()).toEqual(shown);
    fireEvent.pointerUp(plan, { ...mouse, clientX: 561, clientY: 300 });
    await settle();
    expect(laid()).toEqual(shown);
  });

  it("goes on with a held drag from the place a bring gave, without going back", async () => {
    const plan = await mount();
    fireEvent.pointerDown(plan, { ...mouse, clientX: 500, clientY: 300 });
    await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: 560, clientY: 300 }); });
    await nextFrame();
    await act(async () => { given!.bring({ x0: 0.8, y0: 0.8, x1: 0.82, y1: 0.82 }); });
    await settle();
    const brought = laid();
    await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: 561, clientY: 300 }); });
    await nextFrame();
    expect(laid().x - brought.x).toBeCloseTo(1, 3);
    expect(laid().y).toBeCloseTo(brought.y, 3);
    fireEvent.pointerUp(plan, { ...mouse, clientX: 561, clientY: 300 });
    await settle();
    expect(laid().x - brought.x).toBeCloseTo(1, 3);
  });

  it("ends a pen's drag on the pen's release, never on a palm's", async () => {
    const plan = await mount();
    const pen = { pointerId: 7, pointerType: "pen", isPrimary: true, button: 0 };
    const palm = { pointerId: 9, pointerType: "touch", isPrimary: false, button: 0, width: 40, height: 40 };
    const start = laid();
    fireEvent.pointerDown(plan, { ...pen, clientX: 500, clientY: 300 });
    await act(async () => { fireEvent.pointerMove(plan, { ...pen, clientX: 540, clientY: 300 }); });
    await nextFrame();
    const from = commits.length;
    fireEvent.pointerDown(plan, { ...palm, clientX: 700, clientY: 500 });
    fireEvent.pointerUp(plan, { ...palm, clientX: 700, clientY: 500 });
    await settle();
    // The palm's lift drew nothing: the pen's drag is still under way, laid on the sheet alone.
    expect(commits.length - from).toBe(0);
    expect(sheetTransform()).toContain("scale");
    await act(async () => { fireEvent.pointerMove(plan, { ...pen, clientX: 580, clientY: 300 }); });
    await nextFrame();
    expect(laid().x - start.x).toBeCloseTo(80, 3);
    fireEvent.pointerUp(plan, { ...pen, clientX: 580, clientY: 300 });
    await settle();
    expect(laid()).toMatchObject({ x: start.x + 80, scale: 1 });
  });

  it("lets a drag that follows the wheel go on past the wheel's rest, and draws both at its end", async () => {
    const plan = await mount();
    const width = sheetWidth();
    await act(async () => { fireEvent.wheel(plan, { ctrlKey: true, deltaY: -10, clientX: 500, clientY: 300 }); });
    await nextFrame();
    fireEvent.pointerDown(plan, { ...mouse, clientX: 500, clientY: 300 });
    await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: 540, clientY: 300 }); });
    await nextFrame();
    const from = commits.length;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, WHEEL_REST_MS + 40)); });
    await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: 560, clientY: 300 }); });
    await nextFrame();
    // The wheel's rest came during the drag: nothing was drawn, the sheet is still scaled by the gesture.
    expect(commits.length - from).toBeLessThanOrEqual(1);
    expect(laid().scale).toBeCloseTo(1.15, 4);
    const moved = laid();
    fireEvent.pointerUp(plan, { ...mouse, clientX: 560, clientY: 300 });
    await settle();
    expect(laid()).toMatchObject({ scale: 1 });
    expect(laid().x).toBeCloseTo(moved.x, 3);
    expect(sheetWidth() / width).toBeCloseTo(1.15, 3);
  });

  it("pans with the finger left on the plan once the other finger of a pinch lifts", async () => {
    const plan = await mount();
    const first = { pointerId: 2, pointerType: "touch", isPrimary: true, button: 0 };
    const second = { pointerId: 3, pointerType: "touch", isPrimary: false, button: 0 };
    fireEvent.pointerDown(plan, { ...first, clientX: 400, clientY: 300 });
    fireEvent.pointerDown(plan, { ...second, clientX: 600, clientY: 300 });
    await act(async () => { fireEvent.pointerMove(plan, { ...second, clientX: 640, clientY: 300 }); });
    await nextFrame();
    fireEvent.pointerUp(plan, { ...second, clientX: 640, clientY: 300 });
    await settle();
    const pinched = laid();
    await act(async () => { fireEvent.pointerMove(plan, { ...first, clientX: 460, clientY: 300 }); });
    await nextFrame();
    expect(laid().x - pinched.x).toBeCloseTo(60, 3);
    fireEvent.pointerUp(plan, { ...first, clientX: 460, clientY: 300 });
    await settle();
    expect(laid().scale).toBe(1);
    expect(laid().x - pinched.x).toBeCloseTo(60, 3);
  });

  it("draws the marks a long pan shows before the pointer lifts", async () => {
    const plan = await mount();
    // Zoomed in: the frame shows about a quarter of the page's width.
    for (let notch = 0; notch < 12; notch += 1) await act(async () => { fireEvent.wheel(plan, { ctrlKey: true, deltaY: -10, clientX: 500, clientY: 300 }); });
    await nextFrame();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, WHEEL_REST_MS + 20)); });
    await settle();
    const before = drawnMarks();
    // A pan of a frame and a half to the right, by steps: past what was drawn around the frame.
    fireEvent.pointerDown(plan, { ...mouse, clientX: 100, clientY: 300 });
    for (let x = 140; x <= 1600; x += 40) {
      await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: x, clientY: 300 }); });
      await nextFrame();
    }
    await settle();
    // What the frame shows now, of the page: every mark there is drawn, some of them new, the pointer still down.
    const inSight = marksInSight();
    const drawn = drawnMarks();
    expect(inSight.length).toBeGreaterThan(5);
    expect(inSight.filter((markId) => !drawn.has(markId))).toEqual([]);
    expect(inSight.some((markId) => !before.has(markId))).toBe(true);
    fireEvent.pointerUp(plan, { ...mouse, clientX: 1600, clientY: 300 });
  });
});

// Re-check of the plan viewer's branch (2026-12-09): a drag stranded by a second finger, a resize or the wheel during a
// pinch moved the plan on their own, and marks a pan showed were missing until the pointer lifted.
describe("a gesture and its end", () => {
  const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
  const first = { pointerId: 2, pointerType: "touch", isPrimary: true, button: 0 };
  const second = { pointerId: 3, pointerType: "touch", isPrimary: false, button: 0 };

  it.each([
    ["lifts", (plan: HTMLElement) => fireEvent.pointerUp(plan, { ...first, clientX: 480, clientY: 300 })],
    ["is cancelled", (plan: HTMLElement) => fireEvent.pointerCancel(plan, { ...first, clientX: 480, clientY: 300 })],
    ["loses its capture", (plan: HTMLElement) => fireEvent.lostPointerCapture(plan, { ...first, clientX: 480, clientY: 300 })],
  ])("draws a finger's drag, and lets the pages ahead be drawn, when it %s before a second finger that held still", async (_, end) => {
    const hold = vi.spyOn(PdfPagePreviews.prototype, "hold");
    const plan = await mount();
    const start = laid();
    fireEvent.pointerDown(plan, { ...first, clientX: 400, clientY: 300 });
    await act(async () => { fireEvent.pointerMove(plan, { ...first, clientX: 480, clientY: 300 }); });
    await nextFrame();
    fireEvent.pointerDown(plan, { ...second, clientX: 600, clientY: 300 });
    await act(async () => { end(plan); });
    fireEvent.pointerUp(plan, { ...second, clientX: 600, clientY: 300 });
    await settle();
    expect(laid()).toMatchObject({ scale: 1 });
    expect(laid().x - start.x).toBeCloseTo(80, 3);
    expect(hold).toHaveBeenLastCalledWith(false);
  });

  it("lets go of a drag held while the frame is resized: the pointer's next moves move nothing", async () => {
    const resized: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resized.push(callback); }
      observe() {}
      disconnect() {}
    });
    const plan = await mount();
    fireEvent.pointerDown(plan, { ...mouse, clientX: 500, clientY: 300 });
    await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: 540, clientY: 300 }); });
    await nextFrame();
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
    await act(async () => { for (const measure of resized) measure(); });
    await settle();
    const after = laid();
    expect(after.scale).toBe(1);
    await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: 580, clientY: 300 }); });
    await nextFrame();
    expect(laid()).toEqual(after);
    fireEvent.pointerUp(plan, { ...mouse, clientX: 580, clientY: 300 });
    await settle();
    expect(laid()).toEqual(after);
  });

  it("keeps a pinch under way when Ctrl + wheel turns meanwhile, and draws it once the fingers lift", async () => {
    const plan = await mount();
    const width = sheetWidth();
    fireEvent.pointerDown(plan, { ...first, clientX: 400, clientY: 300 });
    fireEvent.pointerDown(plan, { ...second, clientX: 600, clientY: 300 });
    await act(async () => { fireEvent.pointerMove(plan, { ...second, clientX: 640, clientY: 300 }); });
    await nextFrame();
    const pinched = laid();
    const from = commits.length;
    await act(async () => { fireEvent.wheel(plan, { ctrlKey: true, deltaY: -10, clientX: 500, clientY: 300 }); });
    await nextFrame();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, WHEEL_REST_MS + 40)); });
    await settle();
    expect(commits.length - from).toBe(0);
    expect(laid()).toEqual(pinched);
    fireEvent.pointerUp(plan, { ...second, clientX: 640, clientY: 300 });
    fireEvent.pointerUp(plan, { ...first, clientX: 400, clientY: 300 });
    await settle();
    expect(laid().scale).toBe(1);
    expect(sheetWidth() / width).toBeCloseTo(1.2, 2);
  });

  it("draws the marks of a page brought back from off the frame before the pointer lifts", async () => {
    const plan = await mount();
    // The page dragged off the frame, to the right, and left there: no mark in sight.
    const off = 1050 - laid().x;
    fireEvent.pointerDown(plan, { ...mouse, clientX: 100, clientY: 300 });
    await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: 100 + off, clientY: 300 }); });
    await nextFrame();
    fireEvent.pointerUp(plan, { ...mouse, clientX: 100 + off, clientY: 300 });
    await settle();
    expect(screen.getByTestId("reperes-calque")).toHaveAttribute("data-drawn", "0");
    // Brought back by 300 pixels, within what was drawn around the frame: the screen is not drawn again meanwhile.
    fireEvent.pointerDown(plan, { ...mouse, clientX: 900, clientY: 300 });
    for (let x = 860; x >= 600; x -= 40) {
      await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: x, clientY: 300 }); });
      await nextFrame();
    }
    const inSight = marksInSight();
    const drawn = drawnMarks();
    expect(inSight.length).toBeGreaterThan(5);
    expect(inSight.filter((markId) => !drawn.has(markId))).toEqual([]);
    fireEvent.pointerUp(plan, { ...mouse, clientX: 600, clientY: 300 });
  });

  it("draws, before the pointer lifts, a mark the ceiling left out once a pan brings it in sight", async () => {
    // Zoomed in about (500, 300), the frame shows the page from about 0.44 to 0.70 across and 0.31 to 0.57 down: two
    // thousand marks there, the ceiling, and one more a quarter of a frame to the right.
    const crowd = Array.from({ length: 2000 }, (_, n) => mark(n + 1, { x: 0.46 + (0.22 * (n % 50)) / 49, y: 0.33 + (0.22 * Math.floor(n / 50)) / 39 }));
    const beyond = mark(2001, { x: 0.77, y: 0.42 });
    marks = marksDouble(view([...crowd, beyond]));
    const plan = await mount();
    for (let notch = 0; notch < 12; notch += 1) await act(async () => { fireEvent.wheel(plan, { ctrlKey: true, deltaY: -10, clientX: 500, clientY: 300 }); });
    await nextFrame();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, WHEEL_REST_MS + 20)); });
    await settle();
    expect(marksInSight(crowd)).toHaveLength(2000);
    expect(drawnMarks().has(id(2001))).toBe(false);
    const from = commits.length;
    // A pan of 560 pixels to the left, by steps: the mark comes to about 700 across, within what was drawn around the frame.
    fireEvent.pointerDown(plan, { ...mouse, clientX: 900, clientY: 300 });
    for (let x = 860; x >= 340; x -= 40) {
      await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: x, clientY: 300 }); });
      await nextFrame();
    }
    expect(marksInSight([beyond])).toEqual([id(2001)]);
    expect(drawnMarks().has(id(2001))).toBe(true);
    // Drawn again when the pan reached it, and once more at most: never at every step.
    expect(commits.length - from).toBeLessThanOrEqual(4);
    fireEvent.pointerUp(plan, { ...mouse, clientX: 340, clientY: 300 });
  });

  it("draws, before the pointer lifts, the marks a pan brings in sight when the frame held more than the ceiling", async () => {
    // Two thousand four hundred marks in the part shown, past the ceiling, and one more a quarter of a frame to the right.
    const crowd = Array.from({ length: 2400 }, (_, n) => mark(n + 1, { x: 0.46 + (0.22 * (n % 50)) / 49, y: 0.33 + (0.22 * Math.floor(n / 50)) / 47 }));
    const beyond = mark(2401, { x: 0.77, y: 0.42 });
    marks = marksDouble(view([...crowd, beyond]));
    const plan = await mount();
    for (let notch = 0; notch < 12; notch += 1) await act(async () => { fireEvent.wheel(plan, { ctrlKey: true, deltaY: -10, clientX: 500, clientY: 300 }); });
    await nextFrame();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, WHEEL_REST_MS + 20)); });
    await settle();
    expect(marksInSight(crowd)).toHaveLength(2400);
    expect(screen.getByTestId("reperes-calque")).toHaveAttribute("data-drawn", "2000");
    expect(drawnMarks().has(id(2401))).toBe(false);
    const from = commits.length;
    // A pan of 560 pixels to the left, by steps: about a thousand of the marks stay in sight, and the one to the right comes.
    fireEvent.pointerDown(plan, { ...mouse, clientX: 900, clientY: 300 });
    for (let x = 860; x >= 340; x -= 40) {
      await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: x, clientY: 300 }); });
      await nextFrame();
    }
    const inSight = marksInSight([...crowd, beyond]);
    const drawn = drawnMarks();
    expect(inSight.length).toBeGreaterThan(800);
    expect(inSight.length).toBeLessThan(2000);
    expect(inSight).toContain(id(2401));
    expect(inSight.filter((markId) => !drawn.has(markId))).toEqual([]);
    // Drawn again at each step while the part shown held more than the ceiling (about the first 280 pixels), then as a pan
    // under it is: past what was drawn around the frame only.
    expect(commits.length - from).toBeLessThanOrEqual(10);
    fireEvent.pointerUp(plan, { ...mouse, clientX: 340, clientY: 300 });
  });
});

describe("the plan fitted during the guided review", () => {
  it("stays fitted after « Ajuster »: the candidate, centred at each zoom until then, is not centred again", async () => {
    window.sessionStorage.clear();
    // The page the candidates were found on: the size their marks were recorded with.
    getDocument.mockImplementation(() => ({
      promise: Promise.resolve({ numPages: 9, getPage: () => Promise.resolve({
        getViewport: ({ scale }: { scale: number }) => ({ width: 1000 * scale, height: 500 * scale }),
        render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
      }) }),
      destroy: () => Promise.resolve(),
    }));
    marks = marksDouble(view([candidate(1, 0.3), candidate(2, 0.7)], { symbolSearch: search as never,
      summary: summary({ proposed: 2, scopePages: 1 }) }));
    const screenUpdates = vi.fn();
    function ReviewStatus() {
      const guiding = useGuidingSymbols();
      useEffect(() => { screenUpdates(guiding); });
      return null;
    }
    render(<CountSymbolReviewProvider itemId={ITEM}><ReviewStatus /><GuidedPlan /></CountSymbolReviewProvider>);
    await settle();
    await nextFrame();
    await settle();
    const fitted = { transform: sheetTransform(), width: sheetWidth() };
    const guided = await screen.findByRole("region", { name: "Revue guidée des symboles" });
    fireEvent.click(within(guided).getByRole("button", { name: "Revoir les candidats" }));
    await settle();
    // The review has its candidate once the sheet is drawn at the zoom shown, a moment after the last change (usePdfPage).
    const candidateShown = () => waitFor(() => {
      expect(screen.getByRole<HTMLCanvasElement>("img", { name: "Plan fictif R+1, page 7" }).width).toBe(Math.round(sheetWidth()));
      expect(screen.getByTestId("symbol-review-current")).toHaveAttribute("data-mark", id(1));
    });
    await candidateShown();
    expect(screenUpdates).toHaveBeenLastCalledWith(true);
    screenUpdates.mockClear();
    // The candidate, left of the page's middle, is brought to the middle of what the panels leave; so it is at each zoom.
    const middle = () => {
      const [, x] = /translate\(([^,]+)px, ([^)]+)px\)/.exec(sheetTransform())!.map(Number);
      return x! + 0.3 * sheetWidth();
    };
    expect(middle()).toBeCloseTo(450, 0);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Zoom avant" })); });
    await candidateShown();
    expect(sheetWidth() / fitted.width).toBeCloseTo(1.25, 2);
    expect(middle()).toBeCloseTo(450, 0);
    // « Ajuster » gives the review the zoom of the fitted page in the same update as the view: the page stays where the
    // member put it.
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ajuster" })); });
    await nextFrame();
    await candidateShown();
    expect(sheetWidth()).toBeCloseTo(fitted.width, 1);
    expect(sheetTransform()).toBe(fitted.transform);
    expect(screenUpdates).not.toHaveBeenCalled();
  });
});
