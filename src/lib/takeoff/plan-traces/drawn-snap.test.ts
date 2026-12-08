import { describe, expect, it } from "vitest";

import { createDrawnRunIndex } from "@/lib/takeoff/plan-traces/drawn-run";
import { createDrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";
import { DRAWN_SELECTION_RULES } from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import { RED, dashes, p, rounded, strokesOf } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";

// Where the pointer lands on the drawing, and the runs under it one after the other.

const GREEN = { color: "#2f9e44" };

describe("the runs under the pointer", () => {
  it("lists three overlapping lines nearest first, the first being what a click takes, the same at every call", () => {
    const strokes = strokesOf(
      { lines: [[[100, 300], [500, 300]]] },
      { lines: [[[100, 301], [400, 301]]], style: RED },
      { lines: [[[150, 302.5], [450, 302.5]]], style: GREEN },
    );
    const index = createDrawnSelectionIndex(strokes);
    const under = index.candidates(p(200, 300.8), 3);
    expect(under.map((run) => run.style.color)).toEqual([RED.color, "#2176d2", GREEN.color]);
    expect(under[0]).toEqual(createDrawnRunIndex(strokes).pick(p(200, 300.8), 3));
    expect(index.candidates(p(200, 300.8), 3)).toEqual(under);
    // Only what lies within the tolerance.
    expect(index.candidates(p(200, 300.8), 1).map((run) => run.style.color)).toEqual([RED.color, "#2176d2"]);
    expect(index.candidates(p(200, 320), 3)).toEqual([]);
  });

  it("puts on top the line painted last when three lines lie exactly on one another", () => {
    const strokes = strokesOf(
      { lines: [[[100, 300], [500, 300]]] },
      { lines: [[[100, 300], [500, 300]]], style: RED },
      { lines: [[[100, 300], [500, 300]]], style: GREEN },
    );
    const under = createDrawnSelectionIndex(strokes).candidates(p(250, 300), 2);
    expect(under.map((run) => run.style.color)).toEqual([GREEN.color, RED.color, "#2176d2"]);
    expect(under.every((run) => run.length === 400)).toBe(true);
  });

  it("lists a run once, whether the pointer is on two of its segments or on a line drawn twice", () => {
    const strokes = strokesOf({ lines: [[[100, 300], [300, 300], [300, 500]], [[100, 300], [300, 300]]] });
    const under = createDrawnSelectionIndex(strokes).candidates(p(299, 301), 3);
    expect(under).toHaveLength(1);
    expect(under[0].length).toBeCloseTo(400, 3);
  });

  it("gives each piece of a tee under the pointer, and the crossing pipe", () => {
    const strokes = strokesOf({ lines: [[[100, 300], [500, 300]], [[250, 300], [250, 450]], [[260, 200], [260, 400]]] });
    const under = createDrawnSelectionIndex(strokes).candidates(p(252, 302), 10);
    expect(under.map((run) => Math.round(run.length))).toEqual([250, 150, 150, 200]);
    expect(under.length).toBeLessThanOrEqual(DRAWN_SELECTION_RULES.candidates.runs);
  });
});

describe("the point the pointer snaps to", () => {
  const network = strokesOf({ lines: [[[100, 300], [400, 300], [400, 500]], [[250, 300], [250, 150]]] });
  const index = createDrawnSelectionIndex(network);

  it("is a free end, a junction or a turn of the run under the pointer when one lies within the tolerance", () => {
    expect(index.snap(p(102, 302), 4)).toMatchObject({ point: { x: 100, y: 300 }, kind: "end", distance: expect.closeTo(Math.SQRT2 * 2, 6) });
    expect(index.snap(p(252, 303), 4)).toMatchObject({ point: { x: 250, y: 300 }, kind: "junction" });
    expect(index.snap(p(253, 160), 4)).toMatchObject({ point: { x: 250, y: 160 }, kind: "on-stroke", distance: expect.closeTo(3, 6) });
    expect(index.snap(p(398, 298), 4)).toMatchObject({ point: { x: 400, y: 300 }, kind: "turn" });
  });

  it("is the point of the stroke under the pointer elsewhere, and nothing beyond the tolerance", () => {
    expect(index.snap(p(330, 302), 4)).toMatchObject({ point: { x: 330, y: 300 }, kind: "on-stroke", distance: expect.closeTo(2, 6), styleIndex: 0 });
    expect(index.snap(p(330, 310), 4)).toBeNull();
  });

  it("takes no dash end of a dashed pipe for an end, only the ends of the whole pipe", () => {
    const dashed = createDrawnSelectionIndex(strokesOf({ lines: dashes(100, 300, 10), style: { dashed: true } }));
    // The 3rd dash ends at 136; its blank runs to 140.5.
    expect(dashed.snap(p(137, 301), 3)).toMatchObject({ kind: "on-stroke", point: { x: 136, y: 300 } });
    expect(dashed.snap(p(99, 301), 3)).toMatchObject({ kind: "end", point: { x: 100, y: 300 } });
  });

  it("keeps to the style asked for", () => {
    const strokes = strokesOf({ lines: [[[100, 300], [400, 300]]] }, { lines: [[[100, 301], [400, 301]]], style: RED });
    const both = createDrawnSelectionIndex(strokes);
    expect(both.snap(p(200, 301), 3)?.style.color).toBe(RED.color);
    expect(both.snap(p(200, 301), 3, { styleIndex: 0 })).toMatchObject({ point: { x: 200, y: 300 }, styleIndex: 0 });
    expect(rounded([both.snap(p(200, 301), 3, { styleIndex: 0 })!.point])).toEqual([[200, 300]]);
  });
});
