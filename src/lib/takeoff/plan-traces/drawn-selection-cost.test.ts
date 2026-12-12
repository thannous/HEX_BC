import { describe, expect, it } from "vitest";

import { readLabelBlocks } from "../vectors/labels";
import { createDrawnSelectionIndex, isDrawnAxis } from "@/lib/takeoff/plan-traces/drawn-selection";
import { DRAWN_SELECTION_RULES } from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import { DRAWN_STROKES_LIMITS } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { p, pieces, strokesOf, type Pt } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";

// What each selection tool costs on a dense fictional A3 sheet of about 45,000 segments, against budgets in milliseconds.
// Measured in Node on the Mac mini (M5 Pro), 8 December 2026: the index 10 ms, the runs under the pointer 2 ms, a snap
// at most 0.6 ms a move, the way across the network with its alternatives 60 to 80 ms, every run of the network's pen
// 30 to 36 ms in all (no slice past 12.7 ms), the refusal of the hatch's pen 10 ms, an axis 2.5 ms. The budgets leave
// room for a loaded CI runner and a tablet 2 to 3 times slower; a slice stays under a frame and a half at 60 Hz.
// A budget guards the order of the cost, not a clock: on a loaded machine one sample can wait on the scheduler for
// longer than the work takes (a 0.6 ms snap measured at 23 ms under a load of 16). So a single piece of work is timed
// as the fastest of three, and repeated work (the snap of each move, each slice) by its median.
//
// - a network of one pen: 38 mains across the sheet exported in 2 pt pieces, joined by 11 risers (418 junctions);
// - 10 pipes of another pen drawn by two faces 6 pt apart, in 4 pt pieces;
// - a hatch of 20,000 short strokes of a third pen over the whole sheet.

const BUDGET_MS = {
  index: 150,
  candidates: 30,
  snapMove: 10,
  // 60 to 80 ms on the Mac; a CI runner up to 6.5 times slower (the Army selection measures) takes up to 520 ms.
  path: 800,
  sameStyle: 1000,
  sameStyleSlice: 60,
  sameStyleRefusal: 150,
  axis: 50,
};

const rows = Array.from({ length: 38 }, (_, row) => 40 + row * 20);
const risers = Array.from({ length: 11 }, (_, column) => 40 + column * 110);
const mains = rows.flatMap((y) => pieces(Array.from({ length: 551 }, (_, step): Pt => [40 + step * 2, y])));
const riserLines = risers.map((x) => rows.map((y): Pt => [x, y]));
const faces = Array.from({ length: 10 }, (_, column) => 95 + column * 110).flatMap((x) =>
  [x - 3, x + 3].flatMap((face) => pieces(Array.from({ length: 186 }, (_, step): Pt => [face, 40 + step * 4]))));
const hatch = Array.from({ length: 20_000 }, (_, index): Pt[] => {
  const x = 30 + (index % 200) * 5.6, y = 30 + Math.floor(index / 200) * 7.8;
  return [[x, y], [x + 3, y + 3]];
});
const dense = strokesOf(
  { lines: [...mains, ...riserLines] },
  { lines: faces, style: { color: "#d93a2b", width: 0.5 } },
  { lines: hatch, style: { color: "#9a9a9a", width: 0.18 } },
);

const once = <T>(work: () => T): [T, number] => {
  const start = performance.now();
  const result = work();
  return [result, performance.now() - start];
};
/** The work's result and its fastest time of three runs. */
const time = <T>(work: () => T): [T, number] => {
  const runs = [once(work), once(work), once(work)];
  return [runs[0][0], Math.min(...runs.map(([, ms]) => ms))];
};
const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

describe("the selection tools on a dense sheet", () => {
  it("reviews each conflicting dash once when taking the same pen", () => {
    const ink = strokesOf({ lines: Array.from({ length: 350 }, (_, i) =>
      [[20 + 9 * i, 100], [26 + 9 * i, 100]] as const) });
    ink.pageSize = { width: 3500, height: 500 };
    const labels = readLabelBlocks([
      { str: "EF DN 22", x: 32, y: 110, width: 36, height: 8, angle: 0 },
      { str: "ECS DN 32", x: 3122, y: 110, width: 36, height: 8, angle: 0 },
    ]);
    const page = createDrawnSelectionIndex(ink, labels);
    const [result, ms] = time(() => page.sameStyleNow(page.pick(p(22, 100), 0.1)!));
    expect(result).toMatchObject({ status: "selected", length: 2100 });
    expect(ms).toBeLessThan(BUDGET_MS.sameStyleSlice);
  });

  const [index, indexMs] = time(() => createDrawnSelectionIndex(dense));

  it("reads a sheet of tens of thousands of segments", () => {
    expect(dense.count).toBeGreaterThan(40_000);
    expect(indexMs).toBeLessThan(BUDGET_MS.index);
  });

  it("lists the runs under the pointer", () => {
    const [under, ms] = time(() => index.candidates(p(301, 341), 6));
    expect(under.length).toBeGreaterThan(1);
    expect(under.length).toBeLessThanOrEqual(DRAWN_SELECTION_RULES.candidates.runs);
    expect(ms).toBeLessThan(BUDGET_MS.candidates);
  });

  it("snaps a pointer moving along a main, each move within its budget", () => {
    const moves: number[] = [];
    for (let x = 41; x < 1139; x += 7) {
      const [snap, ms] = once(() => index.snap(p(x, 361), 3));
      expect(snap).not.toBeNull();
      moves.push(ms);
    }
    expect(median(moves)).toBeLessThan(BUDGET_MS.snapMove);
  });

  it("finds the way from one corner of the network to the other, with its alternatives", () => {
    const [result, ms] = time(() => index.path(p(41, 41), p(1139, 779), 3));
    expect(result).toMatchObject({ status: "found", path: { length: expect.closeTo(1100 + 740, 1) } });
    expect(ms).toBeLessThan(BUDGET_MS.path);
  });

  it("takes every run of the network's pen in slices, and refuses the hatch's pen quickly", async () => {
    const seed = index.pick(p(45, 40), 1)!;
    const slices: number[] = [];
    let last = performance.now();
    const start = last;
    const result = await index.sameStyle(seed, {
      pause: async () => {
        const now = performance.now();
        slices.push(now - last);
        last = now;
      },
    });
    slices.push(performance.now() - last);
    expect(result).toMatchObject({ status: "selected", length: expect.closeTo(38 * 1100 + 11 * 740, 0) });
    expect(performance.now() - start).toBeLessThan(BUDGET_MS.sameStyle);
    // Sliced by time (DRAWN_STROKES_LIMITS.sliceMs): a faster machine may do it all in one slice, which is no fault.
    expect(median(slices)).toBeLessThan(BUDGET_MS.sameStyleSlice);
    const [refused, ms] = time(() => index.sameStyleNow(index.pick(p(31.5, 31.5), 1)!));
    expect(refused).toMatchObject({ status: "too_many" });
    expect(ms).toBeLessThan(BUDGET_MS.sameStyleRefusal);
    expect(DRAWN_STROKES_LIMITS.sliceMs).toBeLessThan(BUDGET_MS.sameStyleSlice);
  });

  it("reads the axis of a two-face pipe among the hatch", () => {
    const [axis, ms] = time(() => index.pickAxis(p(92.2, 410), 1));
    expect(isDrawnAxis(axis) && axis.length).toBeCloseTo(740, 0);
    expect(ms).toBeLessThan(BUDGET_MS.axis);
    // Between the faces, on neither: every stroke within the widest pipe's width is looked at.
    const [between, betweenMs] = time(() => index.pickAxis(p(95, 410), 0.5));
    expect(isDrawnAxis(between) && between.length).toBeCloseTo(740, 0);
    expect(betweenMs).toBeLessThan(BUDGET_MS.axis);
  });
});
