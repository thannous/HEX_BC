import { describe, expect, it } from "vitest";

import { planTraceShapeSchema } from "@/lib/takeoff/plan-traces/contracts";
import type { DrawnAxis } from "@/lib/takeoff/plan-traces/drawn-axis";
import { createDrawnRunIndex, runToTrace, type DrawnRun } from "@/lib/takeoff/plan-traces/drawn-run";
import { createDrawnSelectionIndex, isDrawnAxis } from "@/lib/takeoff/plan-traces/drawn-selection";
import { GREY_WALL, PAGE, arc, dashes, lengthOf, p, rounded, strokesOf, type Pt } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";
import { lengthInPoints } from "@/lib/takeoff/plan-traces/geometry";

// A pipe drawn by its two faces, 6 pt apart (a DN 100 at 1:50 is 2 mm on paper, 5.7 pt): what it measures is its axis.

function axisOf(selection: DrawnAxis | DrawnRun | null): DrawnAxis {
  if (!isDrawnAxis(selection)) throw new Error("No axis taken.");
  return selection;
}

describe("the axis of a pipe drawn by two faces", () => {
  const straight = strokesOf({ lines: [[[100, 300], [500, 300]], [[100, 306], [500, 306]]] });

  it("stops a two-face axis at the clip, in either direction, without bridging the missing portion", () => {
    const ink = strokesOf({ lines: [
      [[100, 100], [200, 100]], [[204, 100], [340, 100]], [[100, 110], [200, 110]], [[204, 110], [340, 110]],
    ] });
    for (const cuts of [[2, 1, 2, 1], [2, 0, 2, 0], [0, 1, 0, 1]]) {
      const index = createDrawnSelectionIndex({ ...ink, clippedEnds: new Uint8Array(cuts) });
      expect(axisOf(index.pickAxis(p(119, 105), 6)).length).toBeCloseTo(100);
      expect(axisOf(index.pickAxis(p(305, 105), 6)).length).toBeCloseTo(136);
    }
  });

  it("is taken from a click on either face, or between them, on a straight stretch", () => {
    const index = createDrawnSelectionIndex(straight);
    for (const pointer of [p(200, 300.5), p(320, 306.4), p(200, 303)]) {
      const axis = axisOf(index.pickAxis(pointer, 2));
      expect(rounded(axis.points)).toEqual([[100, 303], [500, 303]]);
      expect(axis).toMatchObject({ axis: true, length: expect.closeTo(400, 3), width: expect.closeTo(6, 3), ends: { start: "open", end: "open" }, openings: 0, turns: 0 });
      expect(axis.picked.point.y).toBeCloseTo(303, 3);
    }
    // The axis is as long as the mean of the faces.
    expect(axisOf(index.pickAxis(p(200, 300.5), 2)).length).toBeCloseTo((lengthOf([[100, 300], [500, 300]]) + lengthOf([[100, 306], [500, 306]])) / 2, 3);
    const shape = runToTrace(axisOf(index.pickAxis(p(200, 300.5), 2)), PAGE);
    expect(planTraceShapeSchema.parse(shape)).toEqual(shape);
    expect(lengthInPoints(shape.points, PAGE)).toBeCloseTo(400, 3);
  });

  it("turns a run taken on a face into the pipe's axis", () => {
    const index = createDrawnSelectionIndex(straight);
    const run = index.pick(p(200, 300.5), 2)!;
    expect(run.length).toBeCloseTo(400, 3);
    expect(rounded(index.axisOf(run)!.points)).toEqual([[100, 303], [500, 303]]);
  });

  it("carries on across a branch's opening in one face, whichever face is clicked", () => {
    // The face at y 300 opens from x 250 to 256 for a branch going up, its own faces at x 250 and 256.
    const tee = strokesOf({ lines: [[[100, 300], [250, 300], [250, 200]], [[500, 300], [256, 300], [256, 200]], [[100, 306], [500, 306]]] });
    const index = createDrawnSelectionIndex(tee);
    for (const pointer of [p(400, 306.3), p(150, 300.3), p(400, 300.3)]) {
      const axis = axisOf(index.pickAxis(pointer, 2));
      // Walked the way the face clicked was drawn.
      expect(rounded(axis.points).sort((a, b) => a[0] - b[0])).toEqual([[100, 303], [500, 303]]);
      expect(axis).toMatchObject({ openings: 1, length: expect.closeTo(400, 3) });
    }
    // The branch's own axis stops at its opening in the main's face.
    const branch = axisOf(index.pickAxis(p(250.3, 250), 2));
    expect(rounded(branch.points)).toEqual([[253, 300], [253, 200]]);
  });

  it("turns round a mitred elbow at the meeting of the two middle lines, as long as the mean of the faces", () => {
    const outer: Pt[] = [[100, 300], [400, 300], [400, 600]];
    const inner: Pt[] = [[100, 306], [394, 306], [394, 600]];
    const index = createDrawnSelectionIndex(strokesOf({ lines: [outer, inner] }));
    const axis = axisOf(index.pickAxis(p(200, 300.4), 2));
    expect(rounded(axis.points)).toEqual([[100, 303], [397, 303], [397, 600]]);
    expect(axis.turns).toBe(1);
    expect(axis.length).toBeCloseTo((lengthOf(outer) + lengthOf(inner)) / 2, 3);
    expect(axisOf(index.pickAxis(p(394.4, 500), 2)).length).toBeCloseTo(axis.length, 3);
  });

  it("follows a bend drawn in chords, the two faces in different numbers of them, within 0.3 % of their mean", () => {
    // The axis: along y 303 to x 300, a quarter turn of radius 40 round (300, 343), then down x 340.
    const outer: Pt[] = [[100, 300], ...arc(300, 343, 43, -90, 0, 12), [343, 600]];
    const inner: Pt[] = [[100, 306], ...arc(300, 343, 37, -90, 0, 9), [337, 600]];
    const index = createDrawnSelectionIndex(strokesOf({ lines: [outer, inner] }));
    const axis = axisOf(index.pickAxis(p(200, 300.4), 2));
    const mean = (lengthOf(outer) + lengthOf(inner)) / 2;
    expect(Math.abs(axis.length - mean) / mean).toBeLessThan(0.003);
    expect(rounded([axis.points[0], axis.points.at(-1)!], 0)).toEqual([[100, 303], [340, 600]]);
    expect(axis.ends).toEqual({ start: "open", end: "open" });
  });

  it("stops at the caps of a pipe drawn as one closed outline", () => {
    const capped = strokesOf({ lines: [[[100, 300], [500, 300], [500, 306], [100, 306], [100, 300]]] });
    const index = createDrawnSelectionIndex(capped);
    expect(index.pick(p(200, 300.4), 2)!.closed).toBe(true);
    const axis = axisOf(index.pickAxis(p(200, 300.4), 2));
    expect(rounded(axis.points)).toEqual([[100, 303], [500, 303]]);
    expect(axis.ends).toEqual({ start: "cap", end: "cap" });
  });

  it("follows two dashed faces across their blanks", () => {
    const index = createDrawnSelectionIndex(strokesOf({ lines: [...dashes(100, 300, 20), ...dashes(100, 306, 20)], style: { dashed: true } }));
    const axis = axisOf(index.pickAxis(p(104, 300.3), 2));
    expect(rounded(axis.points)).toEqual([[100, 303], [365.5, 303]]);
    expect(axis.openings).toBe(0);
  });
});

describe("a line that is no face of a two-edge pipe", () => {
  const same = (strokes: ReturnType<typeof strokesOf>, x: number, y: number) => {
    const selection = createDrawnSelectionIndex(strokes).pickAxis(p(x, y), 2);
    expect(isDrawnAxis(selection)).toBe(false);
    expect(selection).toEqual(createDrawnRunIndex(strokes).pick(p(x, y), 2));
  };

  it("is taken as today beside a parallel wall of another pen", () => {
    const strokes = strokesOf({ lines: [[[100, 300], [500, 300]]] }, { lines: [[[80, 304], [520, 304]]], style: GREY_WALL });
    same(strokes, 200, 300.4);
    // Between them, on neither, nothing is taken.
    expect(createDrawnSelectionIndex(strokes).pickAxis(p(200, 302), 1)).toBeNull();
  });

  it("is taken as today beside a hatch of its own pen", () => {
    const hatch = Array.from({ length: 60 }, (_, index): Pt[] => [[100 + index * 5, 302], [106 + index * 5, 308]]);
    same(strokesOf({ lines: [[[100, 300], [500, 300]], ...hatch] }), 203, 300.3);
  });

  it("gives no axis for a click inside a hatch, its strokes staggered", () => {
    const hatch = Array.from({ length: 400 }, (_, index): Pt[] => {
      const x = 100 + (index % 20) * 5.6, y = 100 + Math.floor(index / 20) * 7.8;
      return [[x, y], [x + 3, y + 3]];
    });
    expect(createDrawnSelectionIndex(strokesOf({ lines: hatch })).pickAxis(p(150.3, 150.6), 0.5)).toBeNull();
  });

  it("is taken as today beside a parallel main of its own pen that a riser joins to it", () => {
    // Two mains 20 pt apart, as long as each other: only the riser between them says they are two pipes.
    const strokes = strokesOf({ lines: [[[100, 300], [500, 300]], [[100, 320], [500, 320]], [[300, 300], [300, 320]]] });
    same(strokes, 200, 300.3);
    // Without the riser, they read as the two faces of one pipe (a gap the report names).
    expect(isDrawnAxis(createDrawnSelectionIndex(strokesOf({ lines: [[[100, 300], [500, 300]], [[100, 320], [500, 320]]] })).pickAxis(p(200, 300.3), 2))).toBe(true);
  });

  it("is taken as today beside a pipe of its own pen that runs along part of it and turns away", () => {
    const strokes = strokesOf({ lines: [[[100, 300], [500, 300]], [[200, 304], [300, 304], [300, 404]]] });
    same(strokes, 250, 300.3);
    same(strokes, 250, 303.8);
  });
});
