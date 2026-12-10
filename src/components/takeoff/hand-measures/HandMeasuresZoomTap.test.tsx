import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Found by reading (2026-12-09): since a gesture moves the plan on the sheet's transform and the screen is drawn once it
// ends (usePlanLiveView), the hand measures went on reading the screen's scale as it was drawn last. From the first step
// of a zoom by the wheel to its rest, the sheet is shown at another scale than the one drawn. A tap in that time was
// placed as if the sheet were still at the scale drawn (zoomed in three times, a click in the middle of the page was
// taken for one past its edge, and laid nothing). And its distance to the points laid was counted in pixels of the
// screen before the zoom: with the tap placed right and that alone left, a finger twice its reach away from the last
// point ended the stroke and saved it. The corners of a shared band, taken through the same arbitration of pointers,
// were placed as the taps were. Written with the fix, on the
// plan's real frame over a fictional page; jsdom lays nothing out, so the sheet's box is the one its transform gives (a
// browser's own doing).

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));

import { resetPlanPenSession } from "@/components/plan-traces/usePlanPointers";
import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandMeasuresPanel } from "@/components/takeoff/hand-measures/HandMeasuresPanel";
import { HandMeasuresScope } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import { HandMeasuresStrokeCard, HandMeasuresToolbarTools } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import { ItemDetailPlanFrame, useItemDetailPlan, type ItemDetailPlanResolution } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { ItemDetailActionsMenu } from "@/components/takeoff/item-detail/ItemDetailActionsMenu";
import { WHEEL_REST_MS } from "@/components/takeoff/item-detail/usePlanLiveView";
import { SharedBandsBar } from "@/components/takeoff/shared-bands/SharedBandsBar";
import { SharedBandsLayer } from "@/components/takeoff/shared-bands/SharedBandsLayer";
import { SharedBandsScope } from "@/components/takeoff/shared-bands/SharedBandsScope";
import { WorkspaceToolbar } from "@/components/workspace";
import { HAND_MEASURE_LAST_POINT_PX } from "@/lib/takeoff/plan-traces/hand-measures";
import type { PlanTracesClient } from "@/lib/takeoff/plan-traces/client";

import { PLAN, PROJECT, SIZE, at, card, double, openPanel, page, pointerEvent, target, trace, type Page } from "./HandMeasures.test-utils";

const FRAME = { width: 1000, height: 700 };
const ready = { state: "ready", view: {
  plan: { key: "plan-fictif", name: "Plan fictif", planFileId: PLAN.planFileId, generation: null, contentSha256: PLAN.contentSha256,
    pageCount: 1, pagesRead: [1] },
  reading: null, document: { kind: "attested", href: "/plan-fictif.pdf" },
} } as unknown as ItemDetailPlanResolution;

/**
 * The detail as it holds the plan: the view's hook above the scopes, the tools in the toolbar, the layers over the page,
 * the measures' panel and the shared bands' bar beside it.
 */
function Detail({ client }: { client: PlanTracesClient }) {
  const plan = useItemDetailPlan({ resolution: ready, page: 1, pagesOfInterest: [1], emptyMessage: "Aucun plan.", onPage: () => undefined,
    insets: { top: 40, right: 200, bottom: 60, left: 100 } });
  return (
    <div data-workspace="">
      <SharedBandsScope projectId={PROJECT} sheet={{ planContentSha256: PLAN.contentSha256, page: 1 }} suggestedName="Plan fictif zone 2" canEdit>
        <HandMeasuresScope projectId={PROJECT} target={target} page={1} client={client} showPage={() => undefined}>
          <WorkspaceToolbar label="Outils du plan"><HandMeasuresToolbarTools /><ItemDetailActionsMenu shown /></WorkspaceToolbar>
          <HandMeasuresStrokeCard />
          <ItemDetailPlanFrame plan={plan} layer={(frame) => (
            <>
              <HandMeasuresLayer frame={frame} />
              <SharedBandsLayer frame={frame} />
            </>
          )} />
          <HandMeasuresPanel />
          <SharedBandsBar />
        </HandMeasuresScope>
      </SharedBandsScope>
    </div>
  );
}

/** The animation frames asked for, run by the test. */
const frames: FrameRequestCallback[] = [];
async function nextFrame() {
  await act(async () => { for (const callback of frames.splice(0)) callback(performance.now()); });
}
async function settle() {
  for (let index = 0; index < 6; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const drawnPage = () => screen.getByRole("img", { name: "Plan fictif, page 1" });
/** Where the page is seen in the frame: drawn at the canvas's size, moved and scaled by its sheet's transform. */
function seen() {
  const canvas = drawnPage();
  const transform = canvas.parentElement!.style.transform;
  const [, x = "0", y = "0"] = /translate\(([^,)]+)px(?:, ([^)]+)px)?\)/.exec(transform) ?? [];
  const zoom = Number(/scale\(([^)]+)\)/.exec(transform)?.[1] ?? 1);
  return { left: Number(x), top: Number(y), zoom, width: Number.parseFloat(canvas.style.width) * zoom,
    height: Number.parseFloat(canvas.style.height) * zoom };
}
/** Where a point of the page is on the screen now. */
function onScreen(point: { x: number; y: number }) {
  const box = seen();
  return { clientX: box.left + point.x * box.width, clientY: box.top + point.y * box.height };
}
/** What takes the pointer over the page: the surface of the hand tool turned on, or of the shared band being drawn. */
const surface = () => screen.queryByTestId("mesures-main-surface") ?? screen.getByTestId("bande-commune-surface");
let pointers = 20;
/** A press and a lift in place, where the member sees that point of the screen. */
function tapAt(client: { clientX: number; clientY: number }, pointerType: "mouse" | "touch") {
  const pointerId = pointerType === "mouse" ? 1 : ++pointers;
  pointerEvent(surface(), "pointerdown", { pointerId, pointerType, ...client });
  pointerEvent(surface(), "pointerup", { pointerId, pointerType, ...client });
}
/**
 * Ctrl + wheel at a place of the frame (its middle unless given), a notch a frame: the sheet follows, and the screen is
 * not drawn again until the wheel rests, which is the test's to say (`rest`).
 */
async function zoomIn(notches: number, { clientX, clientY } = { clientX: FRAME.width / 2, clientY: FRAME.height / 2 }) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  for (let notch = 0; notch < notches; notch += 1) {
    await act(async () => { fireEvent.wheel(surface(), { ctrlKey: true, deltaY: -10, clientX, clientY }); });
    await nextFrame();
  }
  // The sheet is shown more than twice larger, and the screen has not drawn it again.
  expect(seen().zoom).toBeGreaterThan(2);
}
/** The wheel rests: its zoom is drawn. */
async function rest() {
  await act(async () => { vi.advanceTimersByTime(WHEEL_REST_MS + 20); });
  vi.useRealTimers();
  await settle();
  await nextFrame();
  expect(seen().zoom).toBe(1);
}

let traces: ReturnType<typeof double>;
async function mountOnPlan(pages: Page[] = [page()]) {
  traces = double({ pages });
  render(<Detail client={traces.client} />);
  await settle();
  await nextFrame();
  await settle();
}
async function mountTracing() {
  await mountOnPlan();
  fireEvent.click(await within(screen.getByRole("toolbar", { name: "Outils du plan" })).findByRole("button", { name: "Tracer une longueur" }));
  await settle();
}

beforeEach(() => {
  resetPlanPenSession();
  frames.length = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(FRAME.width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(FRAME.height);
  // The frame at the origin; what lies on the sheet, where the sheet's transform shows the page.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function box(this: HTMLElement) {
    const sheet = screen.queryByRole("img", { name: "Plan fictif, page 1" })?.parentElement;
    const { left, top, width, height } = sheet?.contains(this) ? seen() : { left: 0, top: 0, ...FRAME };
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) };
  });
  getDocument.mockImplementation(() => ({
    promise: Promise.resolve({ numPages: 1, getPage: () => Promise.resolve({
      getViewport: ({ scale }: { scale: number }) => ({ width: SIZE.width * scale, height: SIZE.height * scale }),
      render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
    }) }),
    destroy: () => Promise.resolve(),
  }));
});

afterEach(() => {
  window.localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  getDocument.mockReset();
});

describe("a tap while a zoom by the wheel is not drawn yet", () => {
  it("lays the point where the member clicks on the plan as it is shown", async () => {
    await mountTracing();
    tapAt(onScreen(at(300, 250)), "mouse");
    expect(card()).toHaveTextContent("1 point");
    await zoomIn(8);
    // A click where the page's point 200 points to the right is now: 200 points of paper at 1/50, 3,53 m.
    tapAt(onScreen(at(500, 250)), "mouse");
    expect(card()).toHaveTextContent("2 points · 3,53 m");
    await rest();
    expect(card()).toHaveTextContent("2 points · 3,53 m");
    expect(traces.state.commands).toHaveLength(0);
  });

  it("lays a finger's point away from the last one on the screen as shown, though within its reach at the scale drawn before", async () => {
    await mountTracing();
    tapAt(onScreen(at(300, 250)), "touch");
    tapAt(onScreen(at(500, 250)), "touch");
    expect(card()).toHaveTextContent("2 points · 3,53 m");
    await zoomIn(8);
    // Twice a finger's reach from the last point on the screen as shown: less than its reach at the scale drawn before.
    const away = HAND_MEASURE_LAST_POINT_PX.touch * 2;
    expect(away / seen().zoom).toBeLessThan(HAND_MEASURE_LAST_POINT_PX.touch);
    const last = onScreen(at(500, 250));
    tapAt({ clientX: last.clientX + away, clientY: last.clientY }, "touch");
    // A third point, the stroke still open: nothing was saved.
    expect(card()).toHaveTextContent("3 points");
    expect(traces.state.commands).toHaveLength(0);
    await rest();
    expect(card()).toHaveTextContent("3 points");
    expect(traces.state.commands).toHaveLength(0);
  });

  it("ends the stroke on a finger's tap of its last point as shown", async () => {
    await mountTracing();
    tapAt(onScreen(at(300, 250)), "touch");
    tapAt(onScreen(at(500, 250)), "touch");
    await zoomIn(8);
    tapAt(onScreen(at(500, 250)), "touch");
    await rest();
    // The stroke of two points was saved as it stood.
    expect(traces.state.commands).toHaveLength(1);
    expect(traces.state.commands[0]!.gestures).toMatchObject([{ type: "add", kind: "length", points: [at(300, 250), at(500, 250)] }]);
  });
});

describe("a shared band's corner while a zoom by the wheel is not drawn yet", () => {
  // The poste's run from x = 100 to x = 900 at mid-height; a band from x = 400 to x = 600 holds 200 points of it: 3,53 m.
  it("is where the member clicks on the plan as it is shown: the band leaves out what it covers", async () => {
    await mountOnPlan([page({ traces: [trace(1, [at(100, 250), at(900, 250)])] })]);
    await openPanel();
    // « Déclarer une bande commune » is an item of the screen's « Actions ».
    fireEvent.click(await screen.findByRole("button", { name: "Actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Déclarer une bande commune" }));
    tapAt(onScreen(at(400, 5)), "mouse");
    // The wheel turned over the opposite corner, which stays under the pointer, then a click on it.
    await zoomIn(8, onScreen(at(600, 495)));
    tapAt(onScreen(at(600, 495)), "mouse");
    const form = screen.getByTestId("bande-commune-declaration");
    await rest();
    fireEvent.change(within(form).getByLabelText("Cette feuille"), { target: { value: "Z2" } });
    fireEvent.change(within(form).getByLabelText("Autre feuille du niveau qui dessine aussi cette partie"), { target: { value: "Z1" } });
    fireEvent.change(within(form).getByLabelText("La bande est comptée sur"), { target: { value: "other" } });
    fireEvent.click(within(form).getByRole("button", { name: "Enregistrer la bande" }));
    expect(await screen.findByTestId("mesures-main-bande-exclue")).toHaveTextContent("3,53 m exclus : bande commune comptée sur Z1.");
  });
});
