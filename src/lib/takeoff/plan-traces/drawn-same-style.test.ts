import { describe, expect, it } from "vitest";

import { DRAWN_RUN_RULES } from "@/lib/takeoff/plan-traces/drawn-run";
import { createDrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";
import { DRAWN_SELECTION_REFUSALS } from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import { RED, arc, dashes, lengthOf, p, strokesOf, type Pt } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";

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
  it("refuses overlapping dash series when the first blank depends on the click", () => {
    // At one end four dashes agree. At the other the 5 pt pitch also accepts the 4 pt gap.
    const ink = strokesOf({ lines: [96, 110, 124.5, 139, 154].map(x => [[x, 50], [x + 10, 50]]) });
    const index = createDrawnSelectionIndex(ink);
    const seed = index.pick(p(100, 50), 0.1)!;
    expect(index.sameStyleNow(seed)).toMatchObject({ status: "incomplete", refusal: expect.stringContaining("chevauchent") });
    for (const x of [100, 114, 129, 143, 158]) {
      const result = index.sameStyleNow(index.pick(p(x, 50), 0.1)!);
      if (result.status === "selected") expect(result.length).toBeLessThanOrEqual(68);
    }
  });

  it("never adds overlapping partial walks of a serpentine that exceeds the walk limit", async () => {
    const line: Pt[] = [];
    for (let row = 0; line.length <= DRAWN_RUN_RULES.runSegments + 500; row += 1) {
      for (let step = 0; step <= 1100; step += 1) line.push([row % 2 === 0 ? 40 + step : 1140 - step, 40 + row * 12]);
    }
    const short: Pt[] = [[600, 500], [900, 500]];
    const index = createDrawnSelectionIndex(strokesOf({ lines: [line, short] }));
    const seed = index.pick(p(40.5, 40), 1)!;
    const group = index.sameStyleNow(seed);
    if (group.status === "selected") expect(group.length).toBeLessThanOrEqual(lengthOf(line) + lengthOf(short));
    expect(group.status).toBe("incomplete");
    expect(seed.unfit).toBe(true);
    expect(index.pickAxis(p(40.5, 40), 1)?.unfit).toBe(true);
    expect(index.pickAxis(p(650, 46), 3)?.unfit).toBe(true);
    expect(index.axisOf(seed)).toBeNull();
    expect(index.path(p(40.5, 40), p(800, 40), 1)).toMatchObject({ status: "refused", reason: "too_far" });
    // A short, complete first run of the same pen does not make the rest safe to take.
    await expect(index.sameStyle(index.pick(p(750, 500), 1)!)).resolves.toMatchObject({ status: "incomplete" });
  });

  it("keeps both mirror routes through a crossing, even with equal ends, middle and length", () => {
    const upper: Pt[] = [[100, 100], [200, 50], [400, 150], [500, 100]];
    const lower: Pt[] = [[100, 100], [200, 150], [400, 50], [500, 100]];
    const lines: Pt[][] = [upper, lower, [[50, 100], [100, 100]], [[500, 100], [550, 100]]];
    const index = createDrawnSelectionIndex(strokesOf({ lines }));
    const result = index.sameStyleNow(index.pick(p(75, 100), 1)!);
    if (result.status !== "selected") throw new Error(result.refusal);
    expect(result.length).toBeCloseTo(lines.reduce((sum, points) => sum + lengthOf(points), 0), 3);
    expect(index.candidates(p(300, 100), 1)).toHaveLength(2);
    const path = index.path(p(75, 100), p(525, 100), 1);
    if (path.status !== "found") throw new Error(path.refusal);
    expect(path.alternatives).toHaveLength(1);
  });

  it("counts a bent route printed in both directions once", () => {
    const index = createDrawnSelectionIndex(strokesOf({ lines: [L, [...L].reverse()] }));
    const result = index.sameStyleNow(index.pick(p(200, 300), 2)!);
    expect(result).toMatchObject({ status: "selected", length: expect.closeTo(lengthOf(L), 3) });
  });

  it("counts an overprinted dense arc once regardless of where it is picked or how it was exported", () => {
    const bend = arc(300, 300, 200, 0, 90, 150);
    for (const duplicate of [bend, [...bend].reverse()]) {
      const index = createDrawnSelectionIndex(strokesOf({ lines: [bend, duplicate] }));
      const result = index.sameStyleNow(index.pick(p(500, 300), 3)!);
      if (result.status !== "selected") throw new Error(result.refusal);
      expect(result.runs).toHaveLength(1);
      expect(result.length).toBeCloseTo(lengthOf(bend), 1);
    }
  });

  it("recognises the same closed loop starting at another corner", () => {
    const loop: Pt[] = [[100, 100], [100, 200], [200, 200], [200, 100], [100, 100]];
    const index = createDrawnSelectionIndex(strokesOf({ lines: [loop, [...loop.slice(2), ...loop.slice(1, 3)].reverse()] }));
    const result = index.sameStyleNow(index.pick(p(150, 100), 1)!);
    expect(result).toMatchObject({ status: "selected", length: 400 });
  });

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
