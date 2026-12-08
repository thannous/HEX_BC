import { describe, expect, it } from "vitest";

import { PLAN_TRACE_LIMITS, planTraceShapeSchema } from "@/lib/takeoff/plan-traces/contracts";
import { DRAWN_RUN_RULES, createDrawnRunIndex, fitToLimit, polylineLength, runToTrace, type DrawnRun } from "@/lib/takeoff/plan-traces/drawn-run";
import { fitPolyline } from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import type { DrawnStrokeStyle, DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { lengthInPoints } from "@/lib/takeoff/plan-traces/geometry";

// The run a click takes, on strokes laid out by hand in page points: each case is a way a pipe is drawn on a plan.

const PAGE = { width: 1190.55, height: 841.89 };
const RED: Partial<DrawnStrokeStyle> = { color: "#d93a2b" };

type Pt = readonly [number, number];
type Drawing = { lines: ReadonlyArray<readonly Pt[]>; style?: Partial<DrawnStrokeStyle> };

/** The strokes of a page: each polyline a subpath, each drawing one style (blue, 1.4 pt, solid, no layer, unless said). */
function strokesOf(...drawings: Drawing[]): DrawnStrokes {
  const styles: DrawnStrokeStyle[] = [];
  const segments: number[] = [], styleOf: number[] = [], subpathOf: number[] = [];
  let subpath = 0;
  for (const drawing of drawings) {
    const style: DrawnStrokeStyle = { color: "#2176d2", width: 1.4, dashed: false, layer: null, ...drawing.style };
    let index = styles.findIndex((known) => JSON.stringify(known) === JSON.stringify(style));
    if (index < 0) index = styles.push(style) - 1;
    for (const line of drawing.lines) {
      subpath += 1;
      for (let k = 1; k < line.length; k += 1) {
        segments.push(line[k - 1][0], line[k - 1][1], line[k][0], line[k][1]);
        styleOf.push(index);
        subpathOf.push(subpath);
      }
    }
  }
  return { pageSize: PAGE, count: styleOf.length, segments: Float32Array.from(segments), styleOf: Uint32Array.from(styleOf),
    subpathOf: Uint32Array.from(subpathOf), styles };
}

/** Separate segments along a polyline, one subpath each, as an export that writes one line per segment. */
const pieces = (line: readonly Pt[]): Pt[][] => line.slice(1).map((point, index) => [line[index], point]);

/** `count` dashes along x from (x, y), `drawn` long and `blank` apart. */
const dashes = (x: number, y: number, count: number, drawn = 9, blank = 4.5): Pt[][] =>
  Array.from({ length: count }, (_, index) => [[x + index * (drawn + blank), y], [x + index * (drawn + blank) + drawn, y]]);

function pick(strokes: DrawnStrokes, x: number, y: number, tolerance = 3): DrawnRun {
  const run = createDrawnRunIndex(strokes).pick({ x, y }, tolerance);
  if (!run) throw new Error(`Nothing picked at ${x}, ${y}.`);
  return run;
}

const rounded = (run: DrawnRun) => run.points.map(({ x, y }) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]);

describe("the run under a click", () => {
  it("follows a pipe through its bend to its free ends, keeping only the vertices where it turns", () => {
    const run = pick(strokesOf({ lines: pieces([[100, 100], [200, 100], [300, 100], [300, 180], [300, 250]]) }), 150, 101);
    expect(rounded(run)).toEqual([[100, 100], [300, 100], [300, 250]]);
    expect(run.length).toBeCloseTo(350, 3);
    expect(run.ends).toEqual({ start: "free", end: "free" });
    expect(run.style).toMatchObject({ color: "#2176d2", width: 1.4, dashed: false });
    expect(run.segments).toHaveLength(4);
  });

  it("stops at a tee, whether the branch ends on the body of its main or at a vertex the main shares", () => {
    const onBody = strokesOf({ lines: [[[100, 300], [500, 300]], [[250, 300], [250, 450]]] });
    expect(rounded(pick(onBody, 150, 300))).toEqual([[100, 300], [250, 300]]);
    expect(pick(onBody, 150, 300).ends).toEqual({ start: "free", end: "junction" });
    expect(rounded(pick(onBody, 400, 300))).toEqual([[250, 300], [500, 300]]);
    expect(pick(onBody, 250, 400)).toMatchObject({ length: expect.closeTo(150, 3), ends: { start: "junction", end: "free" } });
    // A branch drawn to the edge of its main's stroke (0.6 pt short of its axis) meets it.
    const toEdge = strokesOf({ lines: [[[100, 300], [500, 300]], [[250, 300.6], [250, 450]]] });
    expect(pick(toEdge, 250, 400).ends.start).toBe("junction");
    const atVertex = strokesOf({ lines: [[[100, 300], [250, 300]], [[250, 300], [500, 300]], [[250, 300], [250, 450]]] });
    expect(pick(atVertex, 150, 300)).toMatchObject({ length: expect.closeTo(150, 3), ends: { start: "free", end: "junction" } });
  });

  it("takes the piece the pointer is on next to a junction, and one piece only when the click is on the junction itself", () => {
    const tee = strokesOf({ lines: [[[100, 300], [500, 300]], [[250, 300], [250, 450]]] });
    expect(rounded(pick(tee, 253, 301))).toEqual([[250, 300], [500, 300]]);
    expect(rounded(pick(tee, 251, 304))).toEqual([[250, 300], [250, 450]]);
    expect([150, 250]).toContainEqual(Math.round(pick(tee, 250, 300).length));
  });

  it("passes a crossing pipe and a pipe of another pen at its ends, and counts a segment drawn twice once", () => {
    const strokes = strokesOf(
      { lines: [[[100, 300], [500, 300]], [[100, 300], [500, 300]], [[500, 300], [500, 400]]] },
      { lines: [[[300, 200], [300, 400]], [[500, 400], [600, 400]]], style: RED },
      { lines: [[[400, 250], [400, 350]]] },
    );
    const run = pick(strokes, 200, 300);
    expect(rounded(run)).toEqual([[100, 300], [500, 300], [500, 400]]);
    expect(run.ends).toEqual({ start: "free", end: "free" });
  });

  it("keeps two layers of one pen apart: the existing pipe and the new one end to end are two runs", () => {
    const strokes = strokesOf({ lines: [[[100, 300], [300, 300]]], style: { layer: "10R" } }, { lines: [[[300, 300], [500, 300]]], style: { layer: "11R" } });
    expect(rounded(pick(strokes, 200, 300))).toEqual([[100, 300], [300, 300]]);
  });

  it("goes round a closed outline and says it is closed", () => {
    const run = pick(strokesOf({ lines: [[[100, 100], [300, 100], [300, 200], [100, 200], [100, 100]]] }), 200, 100);
    expect(run.closed).toBe(true);
    expect(run.ends).toEqual({ start: "loop", end: "loop" });
    expect(run.length).toBeCloseTo(600, 3);
    expect(run.points).toHaveLength(5);
    expect(run.points[0]).toEqual(run.points[4]);
  });

  it("takes nothing beyond the tolerance, and snaps a point onto the nearest stroke within it", () => {
    const index = createDrawnRunIndex(strokesOf({ lines: [[[100, 100], [300, 100]]] }));
    expect(index.pick({ x: 200, y: 105 }, 3)).toBeNull();
    expect(index.near({ x: 200, y: 105 }, 3)).toBeNull();
    expect(index.near({ x: 200, y: 102 }, 3)).toMatchObject({ point: { x: 200, y: 100 }, distance: expect.closeTo(2, 6) });
    expect(index.near({ x: 90, y: 100 }, 12)).toMatchObject({ point: { x: 100, y: 100 }, distance: expect.closeTo(10, 6) });
  });
});

describe("a pipe drawn as dashes one by one", () => {
  it("is one run from the start of its first dash to the end of its last, blanks included", () => {
    const run = pick(strokesOf({ lines: dashes(100, 300, 20) }), 310, 300);
    expect(rounded(run)).toEqual([[100, 300], [365.5, 300]]);
    expect(run.length).toBeCloseTo(265.5, 3);
    expect(run.bridges).toBe(19);
    expect(run.ends).toEqual({ start: "free", end: "free" });
  });

  it("stops at a branch's tee on one of its dashes, wherever the click lands on that dash", () => {
    // The 11th dash runs from 235 to 244; a branch leaves it at 238.
    const strokes = strokesOf({ lines: [...dashes(100, 300, 20), [[238, 300], [238, 400]]] });
    expect(pick(strokes, 236, 300)).toMatchObject({ length: expect.closeTo(138, 3), ends: { start: "free", end: "junction" } });
    expect(pick(strokes, 300, 300)).toMatchObject({ length: expect.closeTo(127.5, 3), ends: { start: "junction", end: "free" } });
    // On the main 0.2 pt past the tee, within the snap: a click on the tee, which takes a piece, not a sliver past it.
    expect(pick(strokes, 238.2, 299.6, 1).length).toBeCloseTo(138, 3);
  });

  it("goes on round a bend where the dash before it and the dash after it meet", () => {
    const along = dashes(100, 300, 10);
    const corner: Pt = [along.at(-1)![1][0], 300];
    const down = Array.from({ length: 8 }, (_, index): Pt[] => [[corner[0], 300 + index * 13.5], [corner[0], 300 + index * 13.5 + 9]]);
    const run = pick(strokesOf({ lines: [...along, ...down] }), 105, 300);
    expect(rounded(run)).toEqual([[100, 300], corner, [corner[0], 300 + 7 * 13.5 + 9]]);
  });

  it("leaves apart two dashed pipes running side by side, their dashes staggered", () => {
    const strokes = strokesOf({ lines: [...dashes(100, 500, 20), ...dashes(106.75, 503, 20)] });
    expect(pick(strokes, 105, 500, 1).length).toBeCloseTo(265.5, 3);
    expect(pick(strokes, 110, 503, 1).length).toBeCloseTo(265.5, 3);
  });

  it("ends where a wider blank breaks the pitch: two dashed pipes end to end are two runs", () => {
    // 20 dashes every 13.5 pt, 8 pt of paper, then 10 more.
    const strokes = strokesOf({ lines: [...dashes(100, 300, 20), ...dashes(373.5, 300, 10)] });
    expect(pick(strokes, 105, 300).length).toBeCloseTo(265.5, 3);
    expect(pick(strokes, 380, 300).length).toBeCloseTo(130.5, 3);
  });

  it("bridges no blank as long as its dashes, between solid pipes, or to dashes of another pen", () => {
    expect(pick(strokesOf({ lines: dashes(100, 300, 5, 9, 9) }), 105, 300).length).toBeCloseTo(9, 3);
    expect(pick(strokesOf({ lines: [[[100, 300], [300, 300]], [[303, 300], [500, 300]]] }), 150, 300).length).toBeCloseTo(200, 3);
    const pens = strokesOf({ lines: dashes(100, 300, 5) }, { lines: dashes(167.5, 300, 5), style: RED });
    expect(pick(pens, 105, 300).length).toBeCloseTo(63, 3);
  });

  it("closes a circle of dashes", () => {
    // 93 dashes round a circle of 200 pt: 9 pt drawn, 4.5 pt blank, each turning 3.9° from the last.
    const pitch = (2 * Math.PI) / 93, at = (angle: number): Pt => [400 + 200 * Math.cos(angle), 400 + 200 * Math.sin(angle)];
    const lines = Array.from({ length: 93 }, (_, index): Pt[] => [at(index * pitch), at(index * pitch + (2 / 3) * pitch)]);
    const run = pick(strokesOf({ lines }), 600, 401, 2);
    expect(run.closed).toBe(true);
    expect(run.ends).toEqual({ start: "loop", end: "loop" });
    expect(run.bridges).toBe(93);
    const chord = (angle: number) => 2 * 200 * Math.sin(angle / 2);
    // The strokes are kept in single precision: a few thousandths of a point over the round.
    expect(run.length).toBeCloseTo(93 * (chord((2 / 3) * pitch) + chord(pitch / 3)), 2);
  });
});

describe("the bounds of a run", () => {
  it("brings a run of more than 1,000 vertices under the limit of a tracé, saying how much its length moved", () => {
    // A wavy pipe of 3,000 chords, each turning by a little: no vertex collinear with its neighbours.
    const line: Pt[] = Array.from({ length: 3001 }, (_, index) => [100 + index * 0.3, 400 + 20 * Math.sin(index / 20)]);
    const run = pick(strokesOf({ lines: [line] }), 100, 400, 1);
    expect(run.unfit).toBe(false);
    expect(run.simplified).not.toBeNull();
    expect(run.simplified!.pointsBefore).toBeGreaterThan(PLAN_TRACE_LIMITS.points);
    expect(run.points.length).toBeLessThanOrEqual(PLAN_TRACE_LIMITS.points);
    expect(run.length - run.simplified!.lengthBefore).toBeCloseTo(run.simplified!.lengthChange, 9);
    expect(Math.abs(run.simplified!.lengthChange) / run.simplified!.lengthBefore).toBeLessThan(0.01);
    const shape = runToTrace(run, PAGE);
    expect(planTraceShapeSchema.safeParse(shape).success).toBe(true);
    expect(lengthInPoints(shape.points, PAGE)).toBeCloseTo(run.length, 3);
  });

  // A zigzag of 1,500 connected strokes, 0.7 pt along and 4 pt across each: 6,091 pt drawn over 1,050 pt of page.
  const zigzag = (x = 100, y = 400, strokes = 1500): Pt[] => Array.from({ length: strokes + 1 }, (_, index) => [x + index * 0.7, y + (index % 2) * 4]);

  it("refuses a run that no simplification within 1 % of its length brings under the limit: never shortened", () => {
    const line = zigzag();
    const run = pick(strokesOf({ lines: [line] }), 100, 400, 1);
    expect(run.unfit).toBe(true);
    expect(run.simplified).toBeNull();
    // Its own points, all of them, and its printed length: nothing to save, nothing lost.
    expect(run.points).toHaveLength(line.length);
    expect(run.length).toBeCloseTo(1500 * Math.hypot(0.7, 4), 0);
    expect(fitToLimit(run.points, PAGE)).toBeNull();
  });

  it("brings a long smooth curve under the limit within 1 % of its length", () => {
    // A spiral of 4,000 chords, 3.5 turns: every vertex turns a little, none collinear.
    const line: Pt[] = Array.from({ length: 4001 }, (_, index) => {
      const angle = (index / 4000) * 7 * Math.PI, radius = 60 + index * 0.08;
      return [600 + radius * Math.cos(angle), 420 + radius * Math.sin(angle)];
    });
    const run = pick(strokesOf({ lines: [line] }), line[0][0], line[0][1], 1);
    expect(run.unfit).toBe(false);
    expect(run.points.length).toBeLessThanOrEqual(PLAN_TRACE_LIMITS.points);
    expect(Math.abs(run.simplified!.lengthChange) / run.simplified!.lengthBefore).toBeLessThan(0.01);
  });

  it("never lets two fittings add up past 1 % of the printed length", () => {
    const line = Array.from({ length: 3001 }, (_, index) => ({ x: 100 + index * 0.3, y: 400 + 20 * Math.sin(index / 20) }));
    const alone = fitPolyline(line, strokesOf());
    expect(alone.unfit).toBe(false);
    // The same polyline made of runs that already lost 1 % of their printed length to their own fitting: whatever the
    // second fitting takes is too much.
    const length = polylineLength(line);
    expect(fitPolyline(line, strokesOf(), (0.01 * length) / 0.99).unfit).toBe(true);
    expect(fitPolyline(zigzag().map(([x, y]) => ({ x, y })), strokesOf()).unfit).toBe(true);
  });

  it("stops a run at its bound of segments and says so", () => {
    // A serpentine of rows exported in 1 pt pieces: one run of more segments than the bound.
    const line: Pt[] = [];
    for (let row = 0; line.length <= DRAWN_RUN_RULES.runSegments + 500; row += 1) {
      for (let step = 0; step <= 1100; step += 1) line.push([row % 2 === 0 ? 40 + step : 1140 - step, 40 + row * 12]);
    }
    const run = pick(strokesOf({ lines: [line] }), 40.5, 40, 1);
    expect([run.ends.start, run.ends.end]).toContain("bound");
    expect(run.segments.length).toBe(DRAWN_RUN_RULES.runSegments);
  });

  it("gives a tracé of kind length, normalised to the page, that the model accepts", () => {
    const run = pick(strokesOf({ lines: pieces([[0, 100], [300, 100], [300, PAGE.height]]) }), 150, 100);
    const shape = runToTrace(run, PAGE);
    expect(planTraceShapeSchema.parse(shape)).toEqual(shape);
    expect(shape.points.at(-1)).toEqual({ x: 300 / PAGE.width, y: 1 });
    expect(lengthInPoints(shape.points, PAGE)).toBeCloseTo(300 + PAGE.height - 100, 3);
  });
});
