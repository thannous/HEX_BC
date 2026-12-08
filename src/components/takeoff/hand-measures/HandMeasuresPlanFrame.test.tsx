import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The hand measures' layer in the plan's real frame (ItemDetailPlanFrame over a one-page document), with the frame's
// own tap: what « Symboles identiques » listens to on a plan at rest. Written with the review's finding: the inside of
// a saved surface took the tap and stopped it, so a symbol drawn in a measured room no longer started its search.
//
// jsdom has no hit-testing: a test here chooses the element an event starts from. So these tests prove the wiring on
// each side of that choice (a press that starts on the sheet is the plan's tap; one that starts on a surface's edge or
// label is the surface's and stops there). That a press inside a surface does start on the sheet, and that a mark laid
// inside it is the one pressed, is a browser's doing: the journey MAIN03 presses there for real.

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));

import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandMeasuresScope } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import {
  ItemDetailPlanFrame, useItemDetailPlan, type ItemDetailPageFrame, type ItemDetailPlanResolution, type PlanTapListener,
} from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import type { PlanTracesClient } from "@/lib/takeoff/plan-traces/client";

import { PLAN, PROJECT, SIZE, at, double, page, surfaceTarget, trace } from "./HandMeasures.test-utils";

// The room of the surface tests: 200 × 100 points of the 1000 × 500 page, its centre of area at (600, 150).
const ROOM = [at(500, 100), at(700, 100), at(700, 200), at(500, 200)];
const INSIDE = { x: 0.62, y: 0.33 };

const ready = { state: "ready", view: {
  plan: { key: "plan-fictif", name: "Plan fictif", planFileId: PLAN.planFileId, generation: null, contentSha256: PLAN.contentSha256,
    pageCount: 1, pagesRead: [1] },
  reading: null, document: { kind: "attested", href: "/plan-fictif.pdf" },
} } as unknown as ItemDetailPlanResolution;

/** The plan's listener of taps, as a layer registers it: at rest, it hears every tap the frame takes for the plan's. */
function TapProbe({ frame, onTap }: { frame: ItemDetailPageFrame; onTap: PlanTapListener["tap"] }) {
  const listen = frame.listenTaps;
  useEffect(() => listen({ idle: () => true, tap: onTap }), [listen, onTap]);
  return null;
}

function Detail({ client, onTap }: { client: PlanTracesClient; onTap: PlanTapListener["tap"] }) {
  const plan = useItemDetailPlan({ resolution: ready, page: 1, pagesOfInterest: [1], emptyMessage: "Aucun plan.", onPage: () => undefined });
  return (
    <HandMeasuresScope projectId={PROJECT} target={surfaceTarget} page={1} client={client} showPage={() => undefined}>
      <ItemDetailPlanFrame plan={plan} layer={(frame) => (
        <>
          <HandMeasuresLayer frame={frame} />
          <TapProbe frame={frame} onTap={onTap} />
        </>
      )} />
    </HandMeasuresScope>
  );
}

async function settle() {
  for (let index = 0; index < 6; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function mountOnPlan() {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(700);
  getDocument.mockImplementation(() => ({
    promise: Promise.resolve({ numPages: 1, getPage: () => Promise.resolve({
      getViewport: ({ scale }: { scale: number }) => ({ width: SIZE.width * scale, height: SIZE.height * scale }),
      render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
    }) }),
    destroy: () => Promise.resolve(),
  }));
  const onTap = vi.fn<PlanTapListener["tap"]>();
  const { client } = double({ pages: [page({ traces: [trace(1, ROOM, { kind: "surface" })] })] });
  render(<Detail client={client} onTap={onTap} />);
  await settle();
  const sheet = screen.getByRole("img", { name: "Plan fictif, page 1" }) as HTMLCanvasElement;
  // Where the sheet is drawn in the frame (jsdom lays nothing out: the frame is at the origin). A translation along x
  // alone is written without its y.
  const [, x, y = "0"] = /translate\(([^,)]+)px(?:, ([^)]+)px)?\)/.exec(sheet.parentElement!.style.transform)!;
  const width = Number.parseFloat(sheet.style.width);
  const toClient = (point: { x: number; y: number }) => ({ clientX: Number(x) + point.x * width,
    clientY: Number(y) + point.y * width * (SIZE.height / SIZE.width) });
  /** A press and a lift in place, starting on an element: what a mouse's click on it sends up to the frame. */
  const tapOn = (element: Element, point: { x: number; y: number }) => {
    const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, ...toClient(point) };
    fireEvent.pointerDown(element, mouse);
    fireEvent.pointerUp(element, mouse);
    fireEvent.click(element, { detail: 1, ...toClient(point) });
  };
  return { onTap, sheet, tapOn };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  getDocument.mockReset();
});

describe("a saved surface in the plan's frame", () => {
  it("leaves a press that starts on the sheet, where its inside is, to the plan: the frame's tap is heard, nothing is chosen", async () => {
    const { onTap, sheet, tapOn } = await mountOnPlan();
    // The layer is mounted over the sheet, its surface drawn and its targets there.
    expect(await screen.findByTestId("mesures-main-cible")).toBeInTheDocument();
    tapOn(sheet, INSIDE);
    expect(onTap).toHaveBeenCalledTimes(1);
    const [heard] = onTap.mock.calls[0]!;
    expect(heard.pointer).toBe("mouse");
    expect(heard.point.x).toBeCloseTo(INSIDE.x, 6);
    expect(heard.point.y).toBeCloseTo(INSIDE.y, 6);
    expect(screen.queryByTestId("mesures-main-trace-choisi")).not.toBeInTheDocument();
  });

  it("takes a press that starts on its edge: the surface is chosen, and the plan hears no tap", async () => {
    const { onTap, tapOn } = await mountOnPlan();
    tapOn(await screen.findByTestId("mesures-main-cible"), at(500, 150));
    expect(screen.getByRole("group", { name: "Tracé 1 sélectionné" })).toHaveTextContent("6,22 m² · à la main");
    expect(onTap).not.toHaveBeenCalled();
  });

  it("takes a press that starts on the label of its value: the surface is chosen, and the plan hears no tap", async () => {
    const { onTap, tapOn } = await mountOnPlan();
    const label = await screen.findByTestId("mesures-main-etiquette");
    expect(label).toHaveTextContent(/^6,22 m²$/);
    tapOn(label, at(600, 150));
    expect(screen.getByRole("group", { name: "Tracé 1 sélectionné" })).toHaveTextContent("6,22 m² · à la main");
    expect(onTap).not.toHaveBeenCalled();
  });

  it("is not chosen by a press on its edge that dragged the plan", async () => {
    const { onTap } = await mountOnPlan();
    const edge = await screen.findByTestId("mesures-main-cible");
    const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
    fireEvent.pointerDown(edge, { ...mouse, clientX: 300, clientY: 210 });
    fireEvent.pointerMove(edge, { ...mouse, clientX: 360, clientY: 240 });
    fireEvent.pointerUp(edge, { ...mouse, clientX: 360, clientY: 240 });
    fireEvent.click(edge, { detail: 1, clientX: 360, clientY: 240 });
    expect(screen.queryByTestId("mesures-main-trace-choisi")).not.toBeInTheDocument();
    expect(onTap).not.toHaveBeenCalled();
  });
});
