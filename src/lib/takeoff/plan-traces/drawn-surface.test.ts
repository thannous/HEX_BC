import { describe, expect, it } from "vitest";

import { PLAN_TRACE_LIMITS, planTraceShapeSchema, type PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { PAGE, arc, p, pieces, rounded, strokesOf, type Pt } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import {
  DRAWN_SURFACE_REFUSALS, DRAWN_SURFACE_RULES, drawnSurfaceAt, type DrawnSurfaceOptions, type DrawnSurfaceResult,
} from "@/lib/takeoff/plan-traces/drawn-surface";
import { areaInSquarePoints, planTraceShapeProblem, toPagePoint, type PlanPagePoint, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { planTraceValue } from "@/lib/takeoff/plan-traces/values";
import { MM_PER_POINT, pointInRing } from "@/lib/takeoff/vectors/geometry";

// Fictional plans in page points of an A3 landscape sheet (PAGE), y down. A click is given in page points here and
// handed to the engine normalised, as the screen will.

const at = (x: number, y: number, size: PlanPageSize = PAGE): PlanTracePoint => ({ x: x / size.width, y: y / size.height });
const surfaceAt = (strokes: DrawnStrokes, point: PlanPagePoint, options?: DrawnSurfaceOptions) => drawnSurfaceAt(at(point.x, point.y), PAGE, strokes, options);

function found(result: DrawnSurfaceResult) {
  if (!result.ok) throw new Error(`No surface: ${result.reason}`);
  return result;
}
const outlineOf = (result: DrawnSurfaceResult, size: PlanPageSize = PAGE) => found(result).shape.points.map((point) => toPagePoint(point, size));
const ringOf = (result: DrawnSurfaceResult) => rounded(outlineOf(result));
const refusal = (reason: string) => ({ ok: false, reason });
const closed = (...points: Pt[]): Pt[] => [...points, points[0]];
const rectangle = (x0: number, y0: number, x1: number, y1: number): Pt[] => closed([x0, y0], [x1, y0], [x1, y1], [x0, y1]);
/** Separate segments (x0, y0, x1, y1), each with its pen's width. */
function segmentsOf(segments: ReadonlyArray<readonly [number, number, number, number, number]>, size: PlanPageSize = PAGE): DrawnStrokes {
  const widths = [...new Set(segments.map((segment) => segment[4]))];
  return { pageSize: size, count: segments.length, segments: Float32Array.from(segments.flatMap((segment) => segment.slice(0, 4))),
    styleOf: Uint32Array.from(segments.map((segment) => widths.indexOf(segment[4]))), subpathOf: Uint32Array.from(segments, (_, index) => index),
    styles: widths.map((width) => ({ color: "#2176d2", width, dashed: false, layer: null })) };
}

/** Every invariant a success must hold: a valid surface tracé, normalised, consistent, round the click. */
function expectSound(result: DrawnSurfaceResult, click: PlanPagePoint, size: PlanPageSize = PAGE) {
  const { shape, areaPt2, vertexCount } = found(result);
  expect(planTraceShapeProblem(shape)).toBeNull();
  expect(planTraceShapeSchema.parse(shape)).toEqual(shape);
  expect(shape.points.length).toBe(vertexCount);
  expect(vertexCount).toBeGreaterThanOrEqual(3);
  expect(vertexCount).toBeLessThanOrEqual(PLAN_TRACE_LIMITS.points);
  for (const point of shape.points) {
    expect(point.x).toBeGreaterThanOrEqual(0);
    expect(point.x).toBeLessThanOrEqual(1);
    expect(point.y).toBeGreaterThanOrEqual(0);
    expect(point.y).toBeLessThanOrEqual(1);
  }
  const first = shape.points[0], last = shape.points[shape.points.length - 1];
  expect(first.x === last.x && first.y === last.y).toBe(false);
  expect(areaPt2).toBeCloseTo(areaInSquarePoints(shape.points, size), 6);
  const flat = shape.points.flatMap((point) => [point.x * size.width, point.y * size.height]);
  expect(pointInRing(click, flat, 0, shape.points.length)).toBe(true);
}

describe("a closed room under the click", () => {
  const room = rectangle(100, 100, 400, 300);

  it("returns a rectangle drawn as one closed polyline, from its top-left corner, clockwise on the page", () => {
    const result = surfaceAt(strokesOf({ lines: [room] }), p(250, 200));
    expect(ringOf(result)).toEqual([[100, 100], [400, 100], [400, 300], [100, 300]]);
    expect(found(result).areaPt2).toBeCloseTo(300 * 200, 2);
    expect(found(result).vertexCount).toBe(4);
    expectSound(result, p(250, 200));
  });

  it("returns the same rectangle drawn as four separate segments, and drawn twice over itself", () => {
    expect(ringOf(surfaceAt(strokesOf({ lines: pieces(room) }), p(120, 280)))).toEqual([[100, 100], [400, 100], [400, 300], [100, 300]]);
    const twice = strokesOf({ lines: [room, ...pieces(room)] });
    expect(ringOf(surfaceAt(twice, p(120, 280)))).toEqual([[100, 100], [400, 100], [400, 300], [100, 300]]);
  });

  it("returns an L-shaped room whose walls overshoot at the corners, cross, stop a hair short or end on another wall", () => {
    const walls: Pt[][] = [
      [[95, 100], [305, 100]], // top, overshooting both corners
      [[300, 95], [300, 205]], // right, overshooting
      [[195, 200], [305, 200]], // the inner step, crossing the inner wall
      [[200, 200.5], [200, 405]], // the inner wall, stopping 0.5 pt short of the step's line
      [[100.8, 400], [200, 400]], // the bottom, stopping 0.8 pt short of the left wall's axis (in its stroke's reach)
      [[100, 95], [100, 405]], // left
      [[40, 250], [100, 250]], // a neighbour's wall meeting the left wall from outside (a T on its body)
      [[300, 150], [360, 150]], // and another one on the right wall
    ];
    const result = surfaceAt(strokesOf({ lines: walls }), p(150, 300));
    expect(ringOf(result)).toEqual([[100, 100], [300, 100], [300, 200], [200, 200], [200, 400], [100, 400]]);
    expect(found(result).areaPt2).toBeCloseTo(200 * 100 + 100 * 200, 1);
    expectSound(result, p(150, 300));
  });

  it("closes corners left open by a micro-gap within the junction tolerance", () => {
    const gaps: Pt[][] = [[[100, 100], [399.6, 100]], [[400, 100], [400, 299.6]], [[400, 300], [100.4, 300]], [[100, 300], [100, 100.4]]];
    const result = surfaceAt(strokesOf({ lines: gaps }), p(250, 200));
    // Each corner where the two walls' axes cross.
    expect(ringOf(result)).toEqual([[100, 100], [400, 100], [400, 300], [100, 300]]);
    expect(found(result).areaPt2).toBeCloseTo(300 * 200, 2);
    expectSound(result, p(250, 200));
  });

  it("does not bridge a gap wider than the tolerance (a door opening): nothing closed round the click", () => {
    const door: Pt[][] = [[[100, 100], [397, 100]], [[400, 100], [400, 300]], [[400, 300], [100, 300]], [[100, 300], [100, 100]]];
    expect(surfaceAt(strokesOf({ lines: door }), p(250, 200))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.noZone));
    const opening: Pt[][] = [[[100, 100], [230, 100]], [[255, 100], [400, 100], [400, 300], [100, 300], [100, 100]]];
    expect(surfaceAt(strokesOf({ lines: opening }), p(250, 200))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.noZone));
  });

  it("returns the zone an open room leaks into: two rooms joined by a door are one zone, the whole flat", () => {
    // The partition at x = 400 has a 30 pt door: the zone is the face of the drawing, the flat; the estimator sees it.
    const flat = strokesOf({ lines: [rectangle(100, 100, 700, 400), [[400, 100], [400, 230]], [[400, 260], [400, 400]]] });
    const result = surfaceAt(flat, p(250, 250));
    expect(ringOf(result)).toEqual([[100, 100], [700, 100], [700, 400], [100, 400]]);
    expect(found(result).areaPt2).toBeCloseTo(180_000, 3);
  });

  it("joins only free ends: a partition closed by caps a hair short of the walls leaves the room open (not handled)", () => {
    // Two lines at x = 300 and x = 303 closed by end caps, as one closed polyline: none of its ends is free.
    const capped = (gap: number) => strokesOf({ lines: [rectangle(200, 100, 400, 300), rectangle(300, 100 + gap, 303, 300 - gap)] });
    // Touching the walls (within `mergePt`), the partition parts the room.
    expect(found(surfaceAt(capped(0.005), p(250, 200))).areaPt2).toBeCloseTo(100 * 200, -1);
    expect(found(surfaceAt(capped(0.005), p(350, 200))).areaPt2).toBeCloseTo(97 * 200, -1);
    // 0.05 pt short, within the reach but with no free end to join: the zone is the whole room, on either side.
    expect(found(surfaceAt(capped(0.05), p(250, 200))).areaPt2).toBeCloseTo(200 * 200, 3);
    expect(found(surfaceAt(capped(0.05), p(350, 200))).areaPt2).toBeCloseTo(200 * 200, 3);
  });

  it("refuses a room open onto nothing", () => {
    const open = strokesOf({ lines: [[[100, 100], [230, 100]], [[255, 100], [400, 100], [400, 300], [100, 300], [100, 100]]] });
    expect(surfaceAt(open, p(250, 200))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.noZone));
  });

  it("closes the corners of thick walls left open by micro-gaps within their pen's reach, not a hairline's", () => {
    // 6 pt walls (reach 0.5 + 3 pt) stopping up to 1.8 pt short of each other's axis.
    const walls: Pt[][] = [[[100.9, 100], [398.2, 100]], [[400, 101.7], [400, 298.5]], [[399.1, 300], [102.4, 300]], [[100, 298.9], [100, 100.6]]];
    const thick = surfaceAt(strokesOf({ lines: walls, style: { width: 6 } }), p(250, 200));
    expect(ringOf(thick)).toEqual([[100, 100], [400, 100], [400, 300], [100, 300]]);
    expect(found(thick).areaPt2).toBeCloseTo(60_000, 3);
    expectSound(thick, p(250, 200));
    // The same gaps with 1.4 pt walls (reach 1.2 pt) are not bridged.
    expect(surfaceAt(strokesOf({ lines: walls }), p(250, 200))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.noZone));
  });

  it("refuses a click outside any zone, and a room with a wall missing", () => {
    expect(surfaceAt(strokesOf({ lines: [room] }), p(600, 500))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.noZone));
    const open = strokesOf({ lines: [[[100, 100], [400, 100], [400, 300], [100, 300]]] });
    expect(surfaceAt(open, p(250, 200))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.noZone));
  });

  it("refuses invalid input without throwing", () => {
    const strokes = strokesOf({ lines: [room] });
    expect(drawnSurfaceAt({ x: Number.NaN, y: 0.2 }, PAGE, strokes).ok).toBe(false);
    expect(drawnSurfaceAt({ x: 1.2, y: 0.2 }, PAGE, strokes).ok).toBe(false);
    expect(drawnSurfaceAt({ x: -0.1, y: 0.2 }, PAGE, strokes).ok).toBe(false);
    expect(drawnSurfaceAt(at(250, 200), { width: 0, height: 841.89 }, strokes).ok).toBe(false);
    expect(drawnSurfaceAt(at(250, 200), { width: Number.POSITIVE_INFINITY, height: 841.89 }, strokes).ok).toBe(false);
    expect(drawnSurfaceAt(at(250, 200), PAGE, strokesOf())).toEqual(refusal(DRAWN_SURFACE_REFUSALS.noZone));
  });

  it("refuses strokes read on a page of another size, and tolerates a rounding of the size", () => {
    const strokes = strokesOf({ lines: [room] });
    const turned = { width: PAGE.height, height: PAGE.width };
    expect(drawnSurfaceAt(at(250, 200, turned), turned, strokes)).toEqual(refusal(DRAWN_SURFACE_REFUSALS.pageMismatch));
    expect(drawnSurfaceAt(at(250, 200), { width: PAGE.width / 2, height: PAGE.height / 2 }, strokes)).toEqual(refusal(DRAWN_SURFACE_REFUSALS.pageMismatch));
    const rounded = { width: PAGE.width + 0.3, height: PAGE.height - 0.3 };
    expect(drawnSurfaceAt(at(250, 200, rounded), rounded, strokes).ok).toBe(true);
  });

  it("does not throw on strokes without styles, reading every stroke as a hairline", () => {
    const strokes = strokesOf({ lines: [room] });
    for (const broken of [{ ...strokes, styles: undefined }, { ...strokes, styleOf: undefined }, { ...strokes, styles: [] }]) {
      const result = drawnSurfaceAt(at(250, 200), PAGE, broken as unknown as DrawnStrokes);
      expect(ringOf(result)).toEqual([[100, 100], [400, 100], [400, 300], [100, 300]]);
    }
  });

  it("refuses a zone that leaves the page rather than cut it at the page's edge", () => {
    // 660–1060 × 559–960 on a page 841.89 high.
    expect(surfaceAt(strokesOf({ lines: [rectangle(660, 559, 1060, 960)] }), p(800, 700))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.beyondPage));
  });
});

describe("the sheet's frame", () => {
  const frame = rectangle(20, 20, 1170.55, 821.89);
  const titleBlock: Pt[][] = [[[870, 821.89], [870, 700], [1170.55, 700]]];
  const room = rectangle(100, 100, 400, 300);
  const strokes = strokesOf({ lines: [frame, ...titleBlock] }, { lines: [room] });

  it("returns the room inside the frame, never the frame", () => {
    expect(ringOf(surfaceAt(strokes, p(250, 200)))).toEqual([[100, 100], [400, 100], [400, 300], [100, 300]]);
  });

  it("refuses a click between the room and the frame as too large or not closed", () => {
    expect(surfaceAt(strokes, p(600, 500))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.tooLarge));
    // A room open by a door reaches the frame's zone: the same sentence, never the frame.
    const open = strokesOf({ lines: [frame] }, { lines: [[[100, 100], [230, 100]], [[255, 100], [400, 100], [400, 300], [100, 300], [100, 100]]] });
    expect(surfaceAt(open, p(250, 200))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.tooLarge));
  });
});

describe("islands, stubs and symbols", () => {
  const room = rectangle(100, 100, 500, 400);

  it("ignores furniture standing free in the room: a floor's area includes what stands on it", () => {
    const table = rectangle(200, 200, 260, 240);
    const result = surfaceAt(strokesOf({ lines: [room, table] }), p(150, 150));
    expect(ringOf(result)).toEqual([[100, 100], [500, 100], [500, 400], [100, 400]]);
    expect(found(result).areaPt2).toBeCloseTo(400 * 300, 1);
  });

  it("returns the furniture itself when the click lands inside it", () => {
    const table = rectangle(200, 200, 260, 240);
    expect(ringOf(surfaceAt(strokesOf({ lines: [room, table] }), p(230, 220)))).toEqual([[200, 200], [260, 200], [260, 240], [200, 240]]);
  });

  it("ignores a dead-end stub and an island joined to the wall by a bridge", () => {
    const stub: Pt[] = [[500, 250], [450, 250]];
    const bridge: Pt[] = [[100, 300], [150, 300]];
    const island = rectangle(150, 280, 190, 320);
    const result = surfaceAt(strokesOf({ lines: [room, stub, bridge, island] }), p(300, 150));
    expect(ringOf(result)).toEqual([[100, 100], [500, 100], [500, 400], [100, 400]]);
    expectSound(result, p(300, 150));
    // A click beside the bridge, between the island and the wall's corner.
    expect(ringOf(surfaceAt(strokesOf({ lines: [room, stub, bridge, island] }), p(120, 380)))).toEqual([[100, 100], [500, 100], [500, 400], [100, 400]]);
  });

  it("ignores a column touching the wall at one vertex, and returns it when clicked inside", () => {
    const column = closed([300, 100], [320, 120], [300, 140], [280, 120]);
    const strokes = strokesOf({ lines: [room, column] });
    const result = surfaceAt(strokes, p(150, 300));
    expect(ringOf(result)).toEqual([[100, 100], [500, 100], [500, 400], [100, 400]]);
    expectSound(result, p(150, 300));
    // Right under the column's lower tip, where the room's boundary touches itself.
    expectSound(surfaceAt(strokes, p(300, 145)), p(300, 145));
    expect(ringOf(surfaceAt(strokes, p(300, 120)))).toEqual([[300, 100], [320, 120], [300, 140], [280, 120]]);
  });

  it("looks past a small free-standing symbol clicked inside, to the room round it", () => {
    const socket = rectangle(400, 300, 404, 304);
    const result = surfaceAt(strokesOf({ lines: [room, socket] }), p(402, 302));
    expect(ringOf(result)).toEqual([[100, 100], [500, 100], [500, 400], [100, 400]]);
  });

  it("refuses a micro-face attached to the walls rather than open the room", () => {
    const niche: Pt[] = [[100, 200], [104, 200], [104, 204], [100, 204]];
    expect(surfaceAt(strokesOf({ lines: [room, niche] }), p(102, 202))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.tooSmall));
    // The room beside it is still the room, its outline round the niche.
    const result = surfaceAt(strokesOf({ lines: [room, niche] }), p(300, 300));
    expect(ringOf(result)).toEqual([[100, 100], [500, 100], [500, 400], [100, 400], [100, 204], [104, 204], [104, 200], [100, 200]]);
  });
});

describe("rooms side by side", () => {
  it("returns each of two rooms drawn as two outlines over a shared wall", () => {
    const strokes = strokesOf({ lines: [rectangle(100, 100, 300, 300), rectangle(300, 100, 500, 300)] });
    expect(ringOf(surfaceAt(strokes, p(200, 200)))).toEqual([[100, 100], [300, 100], [300, 300], [100, 300]]);
    expect(ringOf(surfaceAt(strokes, p(400, 200)))).toEqual([[300, 100], [500, 100], [500, 300], [300, 300]]);
  });

  it("returns each side of a partition drawn across one outline, and a smaller room against a longer wall", () => {
    const strokes = strokesOf({ lines: [rectangle(100, 100, 500, 300), [[300, 100], [300, 300]], rectangle(500, 150, 600, 250)] });
    expect(ringOf(surfaceAt(strokes, p(200, 200)))).toEqual([[100, 100], [300, 100], [300, 300], [100, 300]]);
    // The smaller room's corners on the wall are collinear vertices of this one: dropped.
    expect(ringOf(surfaceAt(strokes, p(400, 200)))).toEqual([[300, 100], [500, 100], [500, 300], [300, 300]]);
    expect(ringOf(surfaceAt(strokes, p(550, 200)))).toEqual([[500, 150], [600, 150], [600, 250], [500, 250]]);
  });
});

describe("the same wall drawn twice, a hair apart", () => {
  it("meets the walls that end on either copy, and closes each room along it", () => {
    const strokes = strokesOf({ lines: [
      rectangle(100, 100, 500, 400),
      [[100, 200], [499.85, 200]], // stops 0.15 pt short of the outline's right wall
      [[500.1, 199.9], [500.1, 300.1]], // the right wall drawn again, 0.1 pt beside, past both partitions
      [[100, 300], [500, 300]],
    ] });
    expect(ringOf(surfaceAt(strokes, p(300, 150)))).toEqual([[100, 100], [500, 100], [500, 200], [100, 200]]);
    expect(ringOf(surfaceAt(strokes, p(300, 250)))).toEqual([[100, 200], [500, 200], [500, 300], [100, 300]]);
    expect(ringOf(surfaceAt(strokes, p(300, 350)))).toEqual([[100, 300], [500, 300], [500, 400], [100, 400]]);
    expectSound(surfaceAt(strokes, p(499.5, 250)), p(499.5, 250));
  });
});

describe("a wall drawn again a hair inside another, where a third ends", () => {
  // A room of 6 pt walls with micro-gaps at its corners, a wall across it stopping 0.4 pt short of the right wall, and
  // the right wall drawn again from there, 0.1 to 0.7 pt inside it, down past the bottom wall. A free end used to be
  // moved onto the wall it reached, and the piece moved with it crossed the wall across without a vertex: the click
  // below returned the whole room.
  const room: Array<[number, number, number, number, number]> = [
    [100.5, 99.3, 309.3, 100.7, 6], [310.1, 99.5, 310.8, 219.5, 6], [309.8, 220.7, 100.6, 220.2, 6], [99.8, 220.5, 99.2, 99.3, 6],
    [99.7, 180.2, 310.2, 179.5, 6], // across
  ];
  const twin: [number, number, number, number, number] = [310.1, 179.4, 309.4, 259.6, 6];

  it("keeps the wall across: the lower zone, then the upper one, each bounded by the nearer copy", () => {
    const lower = surfaceAt(segmentsOf(room), p(225, 192));
    expect(found(lower).areaPt2).toBeCloseTo(8_566.252, 2);
    const strokes = segmentsOf([...room, twin]);
    const below = surfaceAt(strokes, p(225, 192)), above = surfaceAt(strokes, p(225, 140));
    expect(found(below).areaPt2).toBeCloseTo(8_534.630, 2);
    expect(found(above).areaPt2).toBeCloseTo(16_842.424, 2);
    expectSound(below, p(225, 192));
    expectSound(above, p(225, 140));
    // The two zones share the wall across: together they are the room, never one of them the room.
    expect(found(below).areaPt2 + found(above).areaPt2).toBeLessThan(25_400);
  });
});

describe("a click on a stroke", () => {
  const strokes = strokesOf({ lines: [rectangle(100, 100, 300, 300), rectangle(300, 100, 500, 300)] });

  it("is refused, the same way every time, on a wall or on a corner", () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(surfaceAt(strokes, p(300, 200))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.onStroke));
      expect(surfaceAt(strokes, p(300, 100))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.onStroke));
      expect(surfaceAt(strokes, p(100, 100))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.onStroke));
    }
  });

  it("takes the side a click just beside the wall lies on", () => {
    expect(ringOf(surfaceAt(strokes, p(299.9, 200)))).toEqual([[100, 100], [300, 100], [300, 300], [100, 300]]);
    expect(ringOf(surfaceAt(strokes, p(300.1, 200)))).toEqual([[300, 100], [500, 100], [500, 300], [300, 300]]);
  });
});

/** A square room whose four walls are one zigzag polyline: `teeth` vertices a side, each other one `depth` inside. */
function sawtoothRoom(teeth: number, side: number, depth: number, x0: number, y0: number): Pt[] {
  const points: Pt[] = [];
  const wall = (ax: number, ay: number, bx: number, by: number, nx: number, ny: number) => {
    for (let k = 0; k < teeth; k += 1) {
      const t = k / teeth, inward = k % 2 === 1 ? depth : 0;
      points.push([ax + t * (bx - ax) + nx * inward, ay + t * (by - ay) + ny * inward]);
    }
  };
  wall(x0, y0, x0 + side, y0, 0, 1);
  wall(x0 + side, y0, x0 + side, y0 + side, -1, 0);
  wall(x0 + side, y0 + side, x0, y0 + side, 0, -1);
  wall(x0, y0 + side, x0, y0, 1, 0);
  return [...points, points[0]];
}

describe("outlines with many vertices", () => {
  it("keeps a finely chorded curved wall after dropping its collinear vertices, its area within the budget", () => {
    // A room closed on its left by a half circle of 1,500 chords of 0.31 pt, shorter than the junction tolerance.
    const curve = arc(300, 250, 150, 90, 270, 1500);
    const line: Pt[] = [...curve, [700, 100], [700, 400], [300, 400]];
    const result = surfaceAt(strokesOf({ lines: [line] }), p(400, 250));
    expectSound(result, p(400, 250));
    const drawn = areaInSquarePoints(line.slice(0, -1).map(([x, y]) => at(x, y)), PAGE);
    expect(Math.abs(found(result).areaPt2 - drawn) / drawn).toBeLessThan(DRAWN_SURFACE_RULES.areaBudget);
    expect(found(result).vertexCount).toBeLessThan(PLAN_TRACE_LIMITS.points);
  });

  it("simplifies a serrated wall of more vertices than a tracé holds, within the area budget", () => {
    const teeth: Pt[] = Array.from({ length: 1400 }, (_, index) => [100 + index * (400 / 1400), index % 2 === 0 ? 100 : 100.3] as Pt);
    const line: Pt[] = [...teeth, [500, 100], [500, 400], [100, 400], [100, 100]];
    const result = surfaceAt(strokesOf({ lines: [line] }), p(300, 250));
    expectSound(result, p(300, 250));
    expect(found(result).vertexCount).toBeLessThanOrEqual(PLAN_TRACE_LIMITS.points);
    expect(Math.abs(found(result).areaPt2 - 400 * 300) / (400 * 300)).toBeLessThan(DRAWN_SURFACE_RULES.areaBudget);
  });

  it("keeps a fine zigzag whose teeth fit the tolerance, its area exact", () => {
    // Teeth 6 pt high every 0.33 pt: a chord over two teeth passes within 0.66 pt of the tooth it drops.
    const teeth: Pt[] = Array.from({ length: 1200 }, (_, index) => [100 + index * (400 / 1200), index % 2 === 0 ? 100 : 106] as Pt);
    const line: Pt[] = [...teeth, [500, 100], [500, 400], [100, 400], [100, 100]];
    const result = surfaceAt(strokesOf({ lines: [line] }), p(300, 250));
    expectSound(result, p(300, 250));
    expect(found(result).areaPt2).toBeCloseTo(400 * 300 - 400 * 3, 3);
  });

  it("refuses an outline too detailed to keep within the budget", () => {
    // Teeth 6 pt high every 2 pt on all four walls: no tooth lies within the largest tolerance of any chord.
    expect(surfaceAt(strokesOf({ lines: [sawtoothRoom(300, 600, 6, 100, 100)] }), p(400, 400))).toEqual(refusal(DRAWN_SURFACE_REFUSALS.tooDetailed));
  });

  it("refuses a zigzag room of 15,000 segments by the work budget, not after a quadratic simplification", () => {
    const size = { width: 3370.39, height: 2383.94 };
    const strokes = { ...strokesOf({ lines: [sawtoothRoom(3750, 1500, 6, 200, 200)] }, { lines: [], style: { width: 0 } }), pageSize: size };
    strokes.styles = [{ color: "#2176d2", width: 0, dashed: false, layer: null }];
    expect(strokes.count).toBe(15_000);
    const started = performance.now();
    expect(drawnSurfaceAt(at(950, 950, size), size, strokes)).toEqual(refusal(DRAWN_SURFACE_REFUSALS.tooDetailed));
    // Tens of milliseconds on a laptop (the module's header); generous for a slow CI runner.
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

/** A dense A0 sheet: a grid of rooms drawn by long walls across the sheet, each room full of short free strokes (text). */
function denseSheet(): { strokes: DrawnStrokes; size: PlanPageSize } {
  const size = { width: 3370.39, height: 2383.94 };
  const segments: number[] = [];
  const pitch = 160;
  for (let x = 40; x <= size.width - 40; x += pitch) segments.push(x, 40, x, size.height - 40);
  for (let y = 40; y <= size.height - 40; y += pitch) segments.push(40, y, size.width - 40, y);
  for (let x0 = 40; x0 + pitch <= size.width - 40; x0 += pitch) {
    for (let y0 = 40; y0 + pitch <= size.height - 40; y0 += pitch) {
      // A lattice of 2 pt strokes, 4 pt apart, clear of the walls and of the room's centre.
      for (let gx = 10; gx < pitch - 10; gx += 4) {
        for (let gy = 10; gy < pitch - 10; gy += 4) {
          if (Math.abs(gx - pitch / 2) < 6 && Math.abs(gy - pitch / 2) < 6) continue;
          segments.push(x0 + gx, y0 + gy, x0 + gx + 2, y0 + gy + 1);
        }
      }
    }
  }
  const count = segments.length / 4;
  return { size, strokes: { pageSize: size, count, segments: Float32Array.from(segments), styleOf: new Uint32Array(count),
    subpathOf: Uint32Array.from({ length: count }, (_, index) => index), styles: [{ color: "#2176d2", width: 0.5, dashed: false, layer: null }] } };
}

describe("bounded on a dense page", () => {
  it("refuses deterministically past a budget", () => {
    const strokes = strokesOf({ lines: pieces(rectangle(100, 100, 400, 300)) });
    const tooDense = refusal(DRAWN_SURFACE_REFUSALS.tooDense);
    expect(surfaceAt(strokes, p(250, 200), { limits: { localSegments: 3 } })).toEqual(tooDense);
    expect(surfaceAt(strokes, p(250, 200), { limits: { localSegments: 4 } }).ok).toBe(true);
    expect(surfaceAt(strokes, p(250, 200), { limits: { work: 100 } })).toEqual(tooDense);
    // A room larger than the first window takes three rounds (48, 96, then 192 pt round the click).
    expect(surfaceAt(strokes, p(250, 200), { limits: { rounds: 2 } })).toEqual(tooDense);
    expect(surfaceAt(strokes, p(250, 200), { limits: { rounds: 3 } }).ok).toBe(true);
    // Walls meeting at Ts and crossing: cuts on their bodies.
    const crossing = strokesOf({ lines: [rectangle(100, 100, 400, 300), [[250, 80], [250, 320]], [[100, 200], [400, 200]]] });
    expect(surfaceAt(crossing, p(150, 150), { limits: { cuts: 2 } })).toEqual(tooDense);
    expect(found(surfaceAt(crossing, p(150, 150))).areaPt2).toBeCloseTo(150 * 100, 3);
    // Past the budget while a detailed outline is simplified and checked: too detailed, not too dense.
    const teeth: Pt[] = Array.from({ length: 1400 }, (_, index) => [100 + index * (400 / 1400), index % 2 === 0 ? 100 : 100.3] as Pt);
    const serrated = strokesOf({ lines: [[...teeth, [500, 100], [500, 400], [100, 400], [100, 100]]] });
    expect(surfaceAt(serrated, p(300, 250), { limits: { work: 3_000_000 } })).toEqual(refusal(DRAWN_SURFACE_REFUSALS.tooDetailed));
    expect(surfaceAt(serrated, p(300, 250)).ok).toBe(true);
  });

  it("refuses adversarial drawings by the work budget, every time the same way", () => {
    const size = { width: 3370.39, height: 2383.94 };
    const page = (segments: number[], width: number): DrawnStrokes => ({ pageSize: size, count: segments.length / 4, segments: Float32Array.from(segments),
      styleOf: new Uint32Array(segments.length / 4), subpathOf: Uint32Array.from({ length: segments.length / 4 }, (_, index) => index),
      styles: [{ color: "#2176d2", width, dashed: false, layer: null }] });
    const parallel: number[] = [], diagonal: number[] = [], fan: number[] = [];
    for (let y = 10; y < size.height - 10; y += 0.55) parallel.push(10, y, size.width - 10, y);
    for (let c = -size.height; c < size.width; c += 0.85) diagonal.push(c, 0, c + size.height, size.height);
    for (let k = 0; k < 4000; k += 1) fan.push(10, 1000 + k * 0.1, size.width - 10, 1383 - k * 0.1);
    for (const [segments, width] of [[parallel, 0], [parallel, 1.4], [diagonal, 0], [fan, 0]] as const) {
      const strokes = page(segments, width);
      const started = performance.now();
      const result = drawnSurfaceAt({ x: 0.5, y: 0.5 }, size, strokes);
      // About 30 ms on a laptop (the module's header); generous for a slow CI runner.
      expect(performance.now() - started).toBeLessThan(3_000);
      expect(result).toEqual(refusal(DRAWN_SURFACE_REFUSALS.tooDense));
      expect(drawnSurfaceAt({ x: 0.5, y: 0.5 }, size, strokes)).toEqual(result);
    }
  });

  it("finds a room among a few hundred thousand strokes in a bounded time", () => {
    const { strokes, size } = denseSheet();
    expect(strokes.count).toBeGreaterThan(300_000);
    const click = { x: 40 + 3 * 160 + 80, y: 40 + 5 * 160 + 80 };
    const started = performance.now();
    const result = drawnSurfaceAt(at(click.x, click.y, size), size, strokes);
    const elapsed = performance.now() - started;
    expect(rounded(outlineOf(result, size))).toEqual([[520, 840], [680, 840], [680, 1000], [520, 1000]]);
    expectSound(result, click, size);
    // Generous: measured in milliseconds on a laptop (see the module's header); a slow CI runner stays far under.
    expect(elapsed).toBeLessThan(2_000);
  });

  it("refuses an open area of a dense page within a bounded time", () => {
    // Hatching: 400,000 parallel strokes, none closing anything.
    const size = { width: 3370.39, height: 2383.94 };
    const segments = new Float32Array(400_000 * 4);
    for (let index = 0; index < 400_000; index += 1) {
      const row = Math.floor(index / 400), column = index % 400;
      const x = 20 + column * 8.3, y = 20 + row * 2.3;
      segments.set([x, y, x + 6, y + 1.5], 4 * index);
    }
    const strokes: DrawnStrokes = { pageSize: size, count: 400_000, segments, styleOf: new Uint32Array(400_000),
      subpathOf: Uint32Array.from({ length: 400_000 }, (_, index) => index), styles: [{ color: "#2176d2", width: 0.25, dashed: false, layer: null }] };
    const started = performance.now();
    const result = drawnSurfaceAt({ x: 0.5, y: 0.5 }, size, strokes);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(result).toEqual(refusal(DRAWN_SURFACE_REFUSALS.tooDense));
  });
});

/** mulberry32: a seeded generator, the same batch on every run. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("invariants", () => {
  it("holds over a seeded batch of rooms and clicks", () => {
    const random = seeded(20261208);
    let successes = 0;
    for (let layout = 0; layout < 40; layout += 1) {
      const lines: Pt[][] = [];
      const rooms: Array<[number, number, number, number]> = [];
      for (let room = 0; room < 1 + Math.floor(random() * 4); room += 1) {
        const x0 = 60 + random() * 700, y0 = 60 + random() * 450;
        const x1 = x0 + 40 + random() * 350, y1 = y0 + 40 + random() * 280;
        rooms.push([x0, y0, x1, y1]);
        // Walls as separate segments, each end moved by a micro-gap or an overshoot of up to 0.4 pt.
        const jitter = () => (random() - 0.5) * 0.8;
        lines.push([[x0 + jitter(), y0], [x1 + jitter(), y0]], [[x1, y0 + jitter()], [x1, y1 + jitter()]],
          [[x1 + jitter(), y1], [x0 + jitter(), y1]], [[x0, y1 + jitter()], [x0, y0 + jitter()]]);
        if (random() < 0.5) lines.push([[x0 + (x1 - x0) / 2, y0], [x0 + (x1 - x0) / 2 + random() * 3, y1]]);
      }
      if (random() < 0.5) lines.push(closed([400, 300], [460, 330], [430, 400], [380, 360]));
      const strokes = strokesOf({ lines });
      for (let click = 0; click < 10; click += 1) {
        // Half the clicks inside a room drawn (or in a zone its overlaps cut), half anywhere.
        const [x0, y0, x1, y1] = rooms[Math.floor(random() * rooms.length)];
        const point = random() < 0.5 ? p(x0 + random() * (x1 - x0), y0 + random() * (y1 - y0)) : p(40 + random() * 1100, 40 + random() * 760);
        const result = surfaceAt(strokes, point);
        if (!result.ok) {
          expect(Object.values(DRAWN_SURFACE_REFUSALS)).toContain(result.reason);
          continue;
        }
        successes += 1;
        expectSound(result, point);
        // The same click gives the same answer.
        expect(surfaceAt(strokes, point)).toEqual(result);
      }
    }
    expect(successes).toBeGreaterThan(150);
  });
});

describe("the window round the click", () => {
  it("gives the zone the whole page gives: a seeded differential over messy layouts", () => {
    // Rooms drawn wall by wall with micro-gaps and overshoots, pens from hairline to 6 pt, walls drawn twice a hair
    // apart, partitions and walls across, free-standing shapes and short strokes. Each click is answered with the
    // default first window and with one larger than the page (read whole at once): the same answer, every time.
    // A seed whose batch the moved-end engine (before connectors) answered differently in its two windows.
    const random = seeded(20261211);
    const whole: DrawnSurfaceOptions = { rules: { firstWindowPt: 4_000 } };
    const pens = [0, 1.4, 2.5, 6];
    let successes = 0, clicks = 0;
    for (let layout = 0; layout < 120; layout += 1) {
      const segments: Array<[number, number, number, number, number]> = [];
      const pen = () => pens[Math.floor(random() * pens.length)];
      const gap = [0, 0.3, 1.5, 3][Math.floor(random() * 4)];
      const jitter = () => (random() - 0.5) * gap;
      const grid = 10 * (1 + Math.floor(random() * 6));
      const gx = () => 60 + Math.floor(random() * (1000 / grid)) * grid, gy = () => 60 + Math.floor(random() * (700 / grid)) * grid;
      for (let room = 0; room < 2 + Math.floor(random() * 10); room += 1) {
        const x0 = gx(), y0 = gy(), x1 = Math.min(1150, x0 + grid * (1 + Math.floor(random() * 10))), y1 = Math.min(800, y0 + grid * (1 + Math.floor(random() * 8)));
        const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
        corners.forEach(([ax, ay], k) => {
          const [bx, by] = corners[(k + 1) % 4];
          segments.push([ax + jitter(), ay + jitter(), bx + jitter(), by + jitter(), pen()]);
          // The same wall drawn again a hair beside it, over part of its length.
          if (random() < 0.15) segments.push([ax + 0.2, ay + 0.15, ax + (bx - ax) * 0.7 + 0.2, ay + (by - ay) * 0.7 + 0.15, pen()]);
        });
      }
      for (let wall = 0; wall < Math.floor(random() * 16); wall += 1) {
        const y = gy(), x = gx();
        if (random() < 0.5) segments.push([gx() + jitter(), y + jitter(), gx() + jitter(), y + jitter(), pen()]);
        else segments.push([x + jitter(), gy() + jitter(), x + jitter(), gy() + jitter(), pen()]);
      }
      for (let shape = 0; shape < Math.floor(random() * 4); shape += 1) {
        const x = 60 + random() * 1000, y = 60 + random() * 700, w = 3 + random() * 30, h = 3 + random() * 30;
        [[x, y, x + w, y], [x + w, y, x + w, y + h], [x + w, y + h, x, y + h], [x, y + h, x, y]].forEach(([ax, ay, bx, by]) => segments.push([ax, ay, bx, by, 0]));
      }
      for (let stroke = 0; stroke < Math.floor(random() * 30); stroke += 1) {
        const x = 60 + random() * 1000, y = 60 + random() * 700, angle = random() * 2 * Math.PI, length = random() * 8;
        segments.push([x, y, x + length * Math.cos(angle), y + length * Math.sin(angle), pen()]);
      }
      const strokes = segmentsOf(segments);
      for (let click = 0; click < 12; click += 1) {
        const point = p(50 + random() * 1080, 50 + random() * 750);
        const local = surfaceAt(strokes, point), page = surfaceAt(strokes, point, whole);
        clicks += 1;
        expect(local).toEqual(page);
        if (!local.ok) continue;
        successes += 1;
        expect(planTraceShapeProblem(local.shape)).toBeNull();
        expect(pointInRing(point, local.shape.points.flatMap((q) => [q.x * PAGE.width, q.y * PAGE.height]), 0, local.vertexCount)).toBe(true);
      }
    }
    expect(clicks).toBe(1_440);
    expect(successes).toBeGreaterThan(180);
  // 1 440 clicks over 120 layouts: about 1.5 s alone, 8.5–9.6 s on a loaded CI shard, over the 5 s default.
  }, 30_000);
});

describe("its value", () => {
  it("reads the room's area in square metres at a scale posed by hand", () => {
    const result = found(surfaceAt(strokesOf({ lines: [rectangle(100, 100, 400, 300)] }), p(250, 200)));
    // A dimension 200 pt long on paper reads 200 pt at 1/50.
    const hand = { from: at(100, 700), to: at(300, 700), length: (200 * MM_PER_POINT * 50) / 1000, unit: "m" as const };
    const value = planTraceValue(result.shape, { scale: null, hand, size: PAGE });
    expect(value).toMatchObject({ measure: "surface" });
    const metres = (pt: number) => (pt * MM_PER_POINT * 50) / 1000;
    expect(value && "squareMetres" in value ? value.squareMetres : NaN).toBeCloseTo(metres(300) * metres(200), 6);
  });
});
