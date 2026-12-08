import { act, fireEvent, render, screen } from "@testing-library/react";
import { Profiler, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Reported by members (2026-12-08): moving or zooming the plan of a poste ended in « Maximum update depth exceeded », the
// screen broken. Each step of a gesture drew the view, then two layers copied the new frame into their scope's state from
// an effect: a second update per step, of a lower priority than the pointer's. On a plan slower to draw than the pointer
// moves, an update was always left waiting at each commit, and React counted them as nested updates until it threw.
// Written with the fix: the plan and its layers, on fictional marks and tracés, moved by bursts of events, each one handled
// on its own as a browser dispatches them; a step of a gesture is drawn once per animation frame, and nothing it draws
// asks for another update (one would be a commit of its own in the same frame).

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));

import { CountMarksLayer } from "@/components/takeoff/count-marks/CountMarksLayer";
import { CountMarksScope, useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { answer, double as marksDouble, mark, PROJECT, view } from "@/components/takeoff/count-marks/CountMarks.test-utils";
import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandMeasuresScope } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import { double as tracesDouble, page as tracesPage, target, trace } from "@/components/takeoff/hand-measures/HandMeasures.test-utils";
import { IdenticalSymbolsLayer } from "@/components/takeoff/identical-symbols/IdenticalSymbolsLayer";
import { ItemDetailPlanFrame, useItemDetailPlan, type ItemDetailPageFrame, type ItemDetailPlanResolution } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { PlanLayersOverlay } from "@/components/takeoff/plan-layers/PlanLayersOverlay";
import { PlanLayersScope } from "@/components/takeoff/plan-layers/PlanLayersScope";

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
function Detail({ children }: { children?: ReactNode }) {
  const plan = useItemDetailPlan({ resolution: ready, page: 7, pagesOfInterest: [2, 7], emptyMessage: "Aucun plan.", onPage: () => undefined,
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
/** How many commits each frame since `from` had, frames without any left out. */
function commitsPerFrame(from: number) {
  const counts = new Map<number, number>();
  for (const at of commits.slice(from)) counts.set(at, (counts.get(at) ?? 0) + 1);
  return [...counts.values()];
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

const sheetTransform = () => screen.getByRole("img", { name: "Plan fictif R+1, page 7" }).parentElement!.style.transform;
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
  it("draws a drag once per frame, its last position at the end, and nothing asks for another update", async () => {
    const plan = await mount();
    const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
    const before = sheetTransform();
    fireEvent.pointerDown(plan, { ...mouse, clientX: 500, clientY: 300 });
    const from = commits.length;
    // Sixty frames, four moves in each: a fast mouse on a plan slower to draw than its events.
    let x = 500;
    for (let step = 0; step < 60; step += 1) {
      for (let move = 0; move < 4; move += 1) await act(async () => { fireEvent.pointerMove(plan, { ...mouse, clientX: (x += 3), clientY: 300 + step }); });
      await nextFrame();
    }
    const perFrame = commitsPerFrame(from);
    expect(perFrame.length).toBeGreaterThanOrEqual(59);
    expect(Math.max(...perFrame)).toBe(1);
    fireEvent.pointerUp(plan, { ...mouse, clientX: x, clientY: 359 });
    // The plan went where the pointer went: 720 pixels across, 59 down.
    const [, x0, y0] = /translate\(([^,]+)px, ([^)]+)px\)/.exec(before)!.map(Number);
    const [, x1, y1] = /translate\(([^,]+)px, ([^)]+)px\)/.exec(sheetTransform())!.map(Number);
    expect(x1! - x0!).toBeCloseTo(720);
    expect(y1! - y0!).toBeCloseTo(59);
  });

  it("draws a two-finger pinch once per frame, both fingers' last places at the end, and nothing asks for another update", async () => {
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
    }
    const perFrame = commitsPerFrame(from);
    // The first step also starts drawing the sheet at its new scale: its frame says so (the sheet is drawn again, no
    // longer painted at this scale), once for the gesture. Every other frame draws the view once.
    expect(perFrame.length).toBeGreaterThanOrEqual(39);
    expect(perFrame[0]).toBeLessThanOrEqual(3);
    expect(Math.max(...perFrame.slice(1))).toBe(1);
    fireEvent.pointerUp(plan, { ...second, clientX: 500 + spread / 2, clientY: 300 });
    fireEvent.pointerUp(plan, { ...first, clientX: 500 - spread / 2, clientY: 300 });
    // The sheet grew as the fingers spread, to the last step.
    expect(sheetWidth() / width).toBeCloseTo(spread / 200, 2);
  });

  it("draws Ctrl + wheel zooms once per frame, the last one included", async () => {
    const plan = await mount();
    const width = sheetWidth();
    const from = commits.length;
    for (let step = 0; step < 8; step += 1) {
      for (let notch = 0; notch < 3; notch += 1) await act(async () => { fireEvent.wheel(plan, { ctrlKey: true, deltaY: -10, clientX: 500, clientY: 300 }); });
      await nextFrame();
    }
    const perFrame = commitsPerFrame(from);
    expect(perFrame[0]).toBeLessThanOrEqual(3);
    expect(Math.max(...perFrame.slice(1))).toBe(1);
    expect(sheetWidth() / width).toBeCloseTo(1.15 ** 24, 1);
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
