import { describe, expect, it } from "vitest";

import { createDrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";
import { DRAWN_SELECTION_REFUSALS } from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import { RED, dashes, lengthOf, p, strokesOf, type Pt } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";

// « Tout ce qui est dessiné ainsi » : every run of the page drawn with the pen of a run.

// Blue 1.4 pt solid: an L with a branch (three runs: the branch and the main's two pieces), and a pipe apart.
const L: Pt[] = [[100, 300], [400, 300], [400, 500]];
const BRANCH: Pt[] = [[250, 300], [250, 150]];
const APART: Pt[] = [[600, 100], [900, 100]];

const page = strokesOf(
  { lines: [L, BRANCH, APART] },
  { lines: [[[100, 600], [500, 600]]], style: RED },
  { lines: [[[100, 650], [500, 650]]], style: { width: 0.7 } },
  { lines: dashes(100, 700, 20), style: { dashed: true } },
  { lines: [[[100, 750], [500, 750]]], style: { layer: "12R" } },
);

describe("every run drawn with the same pen", () => {
  it("takes the runs of the pen, the one given first and the others longest first, with their total length", () => {
    const index = createDrawnSelectionIndex(page);
    const seed = index.pick(p(250, 200), 3)!;
    const result = index.sameStyleNow(seed);
    if (result.status !== "selected") throw new Error(result.refusal);
    expect(result.runs[0]).toEqual(seed);
    expect(result.runs.map((run) => Math.round(run.length))).toEqual([150, 350, 300, 150]);
    expect(result.length).toBeCloseTo(lengthOf(L) + lengthOf(BRANCH) + lengthOf(APART), 3);
    expect(result.style).toEqual({ color: "#2176d2", width: 1.4, dashed: false, layer: null });
  });

  it("leaves out a line of another colour, width, dash or layer", () => {
    const index = createDrawnSelectionIndex(page);
    const ys = (y: number) => {
      const result = index.sameStyleNow(index.pick(p(300, y), 2)!);
      if (result.status !== "selected") throw new Error(result.refusal);
      return result.runs.map((run) => Math.round(run.points[0].y));
    };
    expect(ys(600)).toEqual([600]);
    expect(ys(650)).toEqual([650]);
    expect(ys(700)).toEqual([700]);
    expect(ys(750)).toEqual([750]);
  });

  it("lists a line drawn twice once", () => {
    const twice = strokesOf({ lines: [[[100, 100], [300, 100]], [[100, 100], [300, 100]], [[100, 200], [300, 200]]] });
    const index = createDrawnSelectionIndex(twice);
    const result = index.sameStyleNow(index.pick(p(200, 100), 2)!);
    expect(result).toMatchObject({ status: "selected", length: expect.closeTo(400, 3) });
  });

  it("leaves out a run too detailed to be kept within 1 % of its length, and counts it", () => {
    // Two pipes and a zigzag of 1,500 strokes (0.7 pt along, 4 pt across) in one pen.
    const zigzag = Array.from({ length: 1501 }, (_, index): Pt => [100 + index * 0.7, 400 + (index % 2) * 4]);
    const index = createDrawnSelectionIndex(strokesOf({ lines: [[[100, 100], [400, 100]], [[100, 200], [300, 200]], zigzag] }));
    const result = index.sameStyleNow(index.pick(p(200, 100), 2)!);
    if (result.status !== "selected") throw new Error(result.refusal);
    expect(result.runs.map((run) => Math.round(run.length))).toEqual([300, 200]);
    expect(result.length).toBeCloseTo(500, 3);
    expect(result.tooDetailed).toBe(1);
    expect(index.pick(p(100, 400), 2)!.unfit).toBe(true);
  });

  it("refuses past its bound of runs, keeping nothing", () => {
    const hatch = strokesOf({ lines: Array.from({ length: 30 }, (_, index): Pt[] => [[100 + index * 10, 100], [130 + index * 10, 130]]) });
    const index = createDrawnSelectionIndex(hatch);
    expect(index.sameStyleNow(index.pick(p(115, 115), 2)!, { maxRuns: 10 })).toEqual({ status: "too_many", refusal: DRAWN_SELECTION_REFUSALS.tooManyRuns, limit: 10 });
    expect(index.sameStyleNow(index.pick(p(115, 115), 2)!, { maxRuns: 30 })).toMatchObject({ status: "selected", runs: expect.any(Array) });
  });

  it("gives the event loop back between slices, and stops when the estimator leaves", async () => {
    // 30 rows of 100 strokes 8 pt long, 3 pt apart: each row is one dashed run.
    const lines = Array.from({ length: 3000 }, (_, index): Pt[] => [[20 + (index % 100) * 11, 20 + Math.floor(index / 100) * 25], [28 + (index % 100) * 11, 20 + Math.floor(index / 100) * 25]]);
    const index = createDrawnSelectionIndex(strokesOf({ lines }));
    const seed = index.pick(p(24, 20), 2)!;
    let clock = 0, pauses = 0;
    const result = await index.sameStyle(seed, { sliceMs: 5, now: () => (clock += 1), pause: async () => { pauses += 1; } });
    expect(result).toMatchObject({ status: "selected", runs: expect.any(Array) });
    expect(result.status === "selected" && result.runs).toHaveLength(30);
    expect(pauses).toBeGreaterThan(0);
    const controller = new AbortController();
    controller.abort(new Error("left the page"));
    await expect(index.sameStyle(seed, { signal: controller.signal })).rejects.toThrow("left the page");
  });
});
