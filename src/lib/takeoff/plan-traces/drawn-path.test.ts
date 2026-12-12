import { describe, expect, it } from "vitest";

import { planTraceShapeSchema } from "@/lib/takeoff/plan-traces/contracts";
import type { DrawnPathResult } from "@/lib/takeoff/plan-traces/drawn-path";
import { runToTrace } from "@/lib/takeoff/plan-traces/drawn-run";
import { createDrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";
import { DRAWN_SELECTION_REFUSALS, DRAWN_SELECTION_RULES } from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import { lengthInPoints } from "@/lib/takeoff/plan-traces/geometry";
import { PAGE, RED, dashes, p, pieces, rounded, strokesOf } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";

// Two clicks on the drawing, and the way along the drawn network between them.

function found(result: DrawnPathResult) {
  if (result.status !== "found") throw new Error(`No way found: ${result.refusal}`);
  return result;
}

describe("the way between two clicks", () => {
  // A main from (100, 300) to (500, 300), turning down to (500, 500); a branch leaves it at (250, 300) up to (250, 150).
  const network = strokesOf({ lines: [[[100, 300], [500, 300], [500, 500]], [[250, 300], [250, 150]]] });
  const index = createDrawnSelectionIndex(network);

  it("never welds a clipped tip to another stroke, even inside the junction tolerance", () => {
    const ink = strokesOf({ lines: [[[100, 100], [200, 100]], [[200.7, 100], [340, 100]]] });
    for (const cuts of [[2, 1], [2, 0], [0, 1]]) {
      const index = createDrawnSelectionIndex({ ...ink, clippedEnds: new Uint8Array(cuts) });
      expect(index.path(p(110, 100), p(330, 100), 0.1)).toMatchObject({ status: "refused", reason: "not_connected" });
      expect(index.path(p(200, 100), p(330, 100), 0.1)).toMatchObject({ status: "refused", reason: "not_connected" });
      expect(found(index.path(p(200, 100), p(110, 100), 0.1)).path.length).toBeCloseTo(90);
    }
  });

  it("goes from a branch across its tee and round the main's turn, as one polyline with its drawn length", () => {
    const { path, alternatives, snaps } = found(index.path(p(252, 200), p(498, 450), 3));
    expect(rounded(path.points)).toEqual([[250, 200], [250, 300], [500, 300], [500, 450]]);
    expect(path.length).toBeCloseTo(100 + 250 + 150, 3);
    expect(path.style).toMatchObject({ color: "#2176d2", width: 1.4 });
    expect(alternatives).toEqual([]);
    expect(snaps.map((snap) => snap.kind)).toEqual(["on-stroke", "on-stroke"]);
    const shape = runToTrace(path, PAGE);
    expect(planTraceShapeSchema.parse(shape)).toEqual(shape);
    expect(lengthInPoints(shape.points, PAGE)).toBeCloseTo(path.length, 3);
  });

  it("starts at the end, junction or turn a click lands near", () => {
    const { path, snaps } = found(index.path(p(251, 152), p(501, 302), 4));
    expect(snaps.map((snap) => snap.kind)).toEqual(["end", "turn"]);
    expect(rounded(path.points)).toEqual([[250, 150], [250, 300], [500, 300]]);
    expect(found(index.path(p(252, 302), p(102, 301), 4)).path.length).toBeCloseTo(150, 3);
  });

  it("goes either way along one run, and refuses two clicks on the same place", () => {
    expect(rounded(found(index.path(p(400, 301), p(150, 299), 3)).path.points)).toEqual([[400, 300], [150, 300]]);
    expect(index.path(p(400, 301), p(400, 299), 3)).toEqual({ status: "refused", reason: "same_point", refusal: DRAWN_SELECTION_REFUSALS.samePoint });
  });

  it("follows a dashed pipe across its blanks and round its bend", () => {
    const along = dashes(100, 300, 10);
    const corner = along.at(-1)![1][0];
    const down = Array.from({ length: 8 }, (_, index): Array<readonly [number, number]> => [[corner, 300 + index * 13.5], [corner, 300 + index * 13.5 + 9]]);
    const dashed = createDrawnSelectionIndex(strokesOf({ lines: [...along, ...down], style: { dashed: true } }));
    const { path } = found(dashed.path(p(130, 301), p(corner + 1, 385), 3));
    expect(rounded(path.points)).toEqual([[130, 300], [corner, 300], [corner, 385]]);
    expect(path.length).toBeCloseTo(corner - 130 + 85, 3);
  });

  it("refuses two points on lines that do not meet, or that meet in another pen", () => {
    const apart = createDrawnSelectionIndex(strokesOf({ lines: [[[100, 300], [300, 300]], [[100, 400], [300, 400]]] }));
    expect(apart.path(p(150, 300), p(150, 400), 3)).toEqual({ status: "refused", reason: "not_connected", refusal: DRAWN_SELECTION_REFUSALS.notConnected });
    const pens = createDrawnSelectionIndex(strokesOf({ lines: [[[100, 300], [300, 300]]] }, { lines: [[[300, 300], [300, 500]]], style: RED }));
    expect(pens.path(p(150, 300), p(300, 450), 3)).toMatchObject({ status: "refused", reason: "not_connected" });
    expect(apart.path(p(150, 320), p(150, 400), 3)).toMatchObject({ status: "refused", reason: "no_start" });
    expect(apart.path(p(150, 300), p(150, 420), 3)).toMatchObject({ status: "refused", reason: "no_end" });
    expect(apart.path(p(150, 300), p(250, 300), 3, { via: [p(200, 350)] })).toMatchObject({ status: "refused", reason: "no_via" });
  });

  it("takes the network of the pen both points share when two pens lie under the first", () => {
    const strokes = strokesOf({ lines: [[[100, 300], [400, 300]]], style: RED }, { lines: [[[100, 301], [300, 301], [300, 500]]] });
    const { path } = found(createDrawnSelectionIndex(strokes).path(p(150, 300.4), p(300, 450), 3));
    expect(path.style.color).toBe("#2176d2");
    expect(path.length).toBeCloseTo(150 + 149, 3);
  });
});

describe("the other ways, and points of passage", () => {
  // A ring: (100, 100) to (400, 100) to (400, 300) to (100, 300), closed.
  const ring = createDrawnSelectionIndex(strokesOf({ lines: [[[100, 100], [400, 100], [400, 300], [100, 300], [100, 100]]] }));

  it("goes the short way round a loop, and the other way when a point of passage lies on it", () => {
    const short = found(ring.path(p(150, 100), p(350, 100), 3));
    expect(short.path.length).toBeCloseTo(200, 3);
    // The long way is four times as long: no alternative.
    expect(short.alternatives).toEqual([]);
    const round = found(ring.path(p(150, 100), p(350, 100), 3, { via: [p(250, 301)] }));
    expect(round.path.length).toBeCloseTo(800, 3);
    expect(rounded(round.path.points)).toEqual([[150, 100], [100, 100], [100, 300], [400, 300], [400, 100], [350, 100]]);
    expect(round.snaps.map((snap) => snap.point)).toEqual([p(150, 100), p(250, 300), p(350, 100)]);
    expect(round.alternatives).toEqual([]);
  });

  it("lists the ways close in length after the shortest, in order, up to the bound", () => {
    // Two posts, x 100 and 400, joined by three rails at y 100, 180 and 250.
    const ladder = createDrawnSelectionIndex(strokesOf({
      lines: [[[100, 100], [100, 300]], [[400, 100], [400, 300]], [[100, 100], [400, 100]], [[100, 180], [400, 180]], [[100, 250], [400, 250]]],
    }));
    const result = found(ladder.path(p(100, 150), p(400, 150), 3));
    expect(result.path.length).toBeCloseTo(360, 3);
    expect(rounded(result.path.points)).toEqual([[100, 150], [100, 180], [400, 180], [400, 150]]);
    expect(result.alternatives.map((way) => Math.round(way.length))).toEqual([400, 500]);
    expect(rounded(result.alternatives[0].points)).toEqual([[100, 150], [100, 100], [400, 100], [400, 150]]);
    expect(result.alternatives.length).toBeLessThanOrEqual(DRAWN_SELECTION_RULES.path.alternatives);
    // Every way listed is at most the ratio longer than the shortest (the way by the bottom, 700, is not).
    expect(result.alternatives.every((way) => way.length <= result.path.length * DRAWN_SELECTION_RULES.path.alternativeRatio)).toBe(true);
  });

  it("is the same at every call", () => {
    const strokes = strokesOf({ lines: [[[100, 100], [100, 300]], [[400, 100], [400, 300]], [[100, 100], [400, 100]], [[100, 300], [400, 300]]] });
    const index = createDrawnSelectionIndex(strokes);
    const first = found(index.path(p(100, 200), p(400, 200), 3));
    expect(first.alternatives).toHaveLength(1);
    expect(found(index.path(p(100, 200), p(400, 200), 3))).toEqual(first);
    expect(found(createDrawnSelectionIndex(strokes).path(p(100, 200), p(400, 200), 3))).toEqual(first);
  });

  it("refuses a way it cannot look for within its bound rather than hand back a longer one", () => {
    // A comb: a main with 40 teeth, the two points at its two ends: the search crosses 40 junctions.
    const teeth = Array.from({ length: 40 }, (_, index): Array<readonly [number, number]> => [[110 + index * 20, 300], [110 + index * 20, 280]]);
    const comb = strokesOf({ lines: [...pieces([[100, 300], [920, 300]]), ...teeth] });
    const index = createDrawnSelectionIndex(comb);
    expect(found(index.path(p(100, 300), p(920, 300), 3)).path.length).toBeCloseTo(820, 2);
    expect(createDrawnSelectionIndex(comb).path(p(100, 300), p(920, 300), 3, { maxJunctions: 20 }))
      .toEqual({ status: "refused", reason: "too_far", refusal: DRAWN_SELECTION_REFUSALS.tooFar });
  });

  it("refuses a way too detailed to be kept within 1 % of its length, and follows a short stretch of it as drawn", () => {
    // A lead of 60 pt, then a zigzag of 1,500 strokes 0.7 pt along and 4 pt across (4.06 pt each): one run of 1,502 vertices.
    const zigzag = Array.from({ length: 1501 }, (_, index): readonly [number, number] => [100 + index * 0.7, 400 + (index % 2) * 4]);
    const index = createDrawnSelectionIndex(strokesOf({ lines: [[[40, 400], ...zigzag]] }));
    expect(index.path(p(40, 400), p(1150, 400), 3)).toEqual({ status: "refused", reason: "too_detailed", refusal: DRAWN_SELECTION_REFUSALS.tooDetailed });
    // Twenty strokes of it: its own vertices, its drawn length.
    const short = found(index.path(p(40, 400), p(114, 400), 3)).path;
    expect(short.points).toHaveLength(22);
    expect(short.length).toBeCloseTo(60 + 20 * Math.hypot(0.7, 4), 2);
  });
});
