import { isGrey, isNearWhite, isPaleColor } from "@/lib/takeoff/vectors/colors";
import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { SegmentGrid, type Segment } from "@/lib/takeoff/vectors/geometry";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";

// The strokes a tube may be drawn with, by pen (a colour in a layer). A tube is two parallel strokes of one pen; its
// widths and dashes say nothing of which tube it is.

/** Shorter strokes are the facets of an elbow or of a letter. */
const RAIL_MIN_PT = 1.5;
const AXIS_MIN_PT = 1.2;

export type Pen = { color: string; layer: string | null; /** Black or grey ink, which walls and texts also use. */ neutral: boolean };

export type Strokes = {
  pens: Pen[];
  /** Pen of each ink of the extraction, −1 for one no tube is drawn with. */
  penOfStyle: number[];
  /** The inks of each pen that may draw the edge of a tube: those without dashes. */
  edgeStyles: number[][];
  /** Pen of each stroke of the model, −1 for ink no tube is drawn with. */
  penOf: Int16Array;
  /** 1 for a whole stroke, 0 for one of a dashed pen: an axis or an insulation, never the edge of a tube. */
  solid: Uint8Array;
  length: Float32Array;
  /** Step of the coordinates of a page printed to a file, in points; 0 when they are exact. */
  grid: number;
  at: (id: number) => Segment;
};

const PRINTER_DPI = [300, 600, 1200] as const;
const GRID_STROKE_PT = 10;

/** A printer driver rounds every coordinate to its own dots: 0.12 pt at 600 dpi, 2 mm of pipe at 1/50. */
function gridOf(penOf: Int16Array, length: Float32Array, at: (id: number) => Segment) {
  const offsets: number[] = [];
  for (let id = 0; id < penOf.length; id += 1) {
    if (penOf[id] < 0 || length[id] < GRID_STROKE_PT) continue;
    const { x0, y0, x1, y1 } = at(id);
    if (Math.abs(y0 - y1) < 1e-3) offsets.push(y0);
    else if (Math.abs(x0 - x1) < 1e-3) offsets.push(x0);
  }
  if (offsets.length < 50) return 0;
  const step = PRINTER_DPI.map((dpi) => 72 / dpi).find((candidate) => {
    let cos = 0, sin = 0;
    for (const offset of offsets) {
      cos += Math.cos((2 * Math.PI * offset) / candidate);
      sin += Math.sin((2 * Math.PI * offset) / candidate);
    }
    return Math.hypot(cos, sin) > 0.9 * offsets.length;
  });
  return step ?? 0;
}

export function readPenStrokes(model: PageModel): Strokes {
  const pens: Pen[] = [];
  const known = new Map<string, number>();
  const styles = (model.extraction.groups as VectorPageExtraction["groups"]).map(({ color, layer, dash, body }) => {
    // The body of a tube printed as a fill is no edge and no axis line.
    if (body || isNearWhite(color) || isPaleColor(color) || !color.startsWith("#")) return { pen: -1, solid: 0 };
    const key = `${layer ?? ""}|${color}`;
    let pen = known.get(key);
    if (pen === undefined) {
      known.set(key, pen = pens.length);
      pens.push({ color, layer, neutral: isGrey(color) });
    }
    return { pen, solid: dash === null || dash === "" ? 1 : 0 };
  });
  const count = model.segmentStyle.length;
  const penOf = new Int16Array(count), solid = new Uint8Array(count), length = new Float32Array(count);
  const at = readStrokes(model);
  for (let id = 0; id < count; id += 1) {
    const style = styles[model.segmentStyle[id]];
    penOf[id] = style.pen;
    solid[id] = style.solid;
    if (style.pen < 0) continue;
    const { x0, y0, x1, y1 } = at(id);
    length[id] = Math.hypot(x1 - x0, y1 - y0);
  }
  const edgeStyles = pens.map((_, pen) => styles.flatMap((style, id) => (style.pen === pen && style.solid ? [id] : [])));
  return { pens, penOfStyle: styles.map(({ pen }) => pen), edgeStyles, penOf, solid, length, grid: gridOf(penOf, length, at), at };
}

/** A straight stroke, from left to right (from top to bottom when upright), with its direction. */
export type Rail = Segment & { ux: number; uy: number; length: number };

function railOf({ x0, y0, x1, y1 }: Segment): Rail {
  const swap = x0 > x1 + 1e-6 || (Math.abs(x0 - x1) <= 1e-6 && y0 > y1);
  const [ax, ay, bx, by] = swap ? [x1, y1, x0, y0] : [x0, y0, x1, y1];
  const length = Math.hypot(bx - ax, by - ay);
  return { x0: ax, y0: ay, x1: bx, y1: by, ux: (bx - ax) / length, uy: (by - ay) / length, length };
}

export class RailIndex extends SegmentGrid {
  constructor(readonly rails: readonly Rail[]) {
    super(rails.length, (emit) => rails.forEach(emit));
  }

  at(id: number) {
    return this.rails[id];
  }
}

/** The strokes of some pens as rails, one drawn twice kept once. `axis`: the dashed ones and the short dashes too. */
export function railsOf(strokes: Strokes, pens: ReadonlySet<number>, axis = false): Map<number, RailIndex> {
  const byPen = new Map([...pens].map((pen) => [pen, [] as Rail[]]));
  const seen = new Map([...pens].map((pen) => [pen, new Map<number, number[]>()]));
  const least = axis ? AXIS_MIN_PT : RAIL_MIN_PT;
  const grid = (x: number, y: number) => Math.round(x * 10) * 2 ** 21 + Math.round(y * 10);
  for (let id = 0; id < strokes.penOf.length; id += 1) {
    const rails = byPen.get(strokes.penOf[id]);
    if (!rails || strokes.length[id] < least || (!axis && !strokes.solid[id])) continue;
    const rail = railOf(strokes.at(id));
    const from = grid(rail.x0, rail.y0), to = grid(rail.x1, rail.y1);
    const drawn = seen.get(strokes.penOf[id])!;
    const ends = drawn.get(from);
    if (ends?.includes(to)) continue;
    if (ends) ends.push(to);
    else drawn.set(from, [to]);
    rails.push(rail);
  }
  return new Map([...byPen].map(([pen, rails]) => [pen, new RailIndex(rails)]));
}

export const PARALLEL_ANGLE = (0.6 * Math.PI) / 180;
export const PARALLEL_COS = Math.cos(PARALLEL_ANGLE);

/** The common stretch of two parallel rails: `gap` is signed across `a`, `from` and `to` run along it. */
export type RailPair = { a: Rail; b: Rail; gap: number; from: number; to: number };

export function pairOf(left: Rail, right: Rail): RailPair | null {
  if (Math.abs(left.ux * right.ux + left.uy * right.uy) < PARALLEL_COS) return null;
  // The longer one carries the direction: a short stroke's is rounded by the PDF's grid.
  const [a, b] = right.length > left.length ? [right, left] : [left, right];
  const mx = (b.x0 + b.x1) / 2 - a.x0, my = (b.y0 + b.y1) / 2 - a.y0;
  const gap = my * a.ux - mx * a.uy;
  const t0 = (b.x0 - a.x0) * a.ux + (b.y0 - a.y0) * a.uy, t1 = (b.x1 - a.x0) * a.ux + (b.y1 - a.y0) * a.uy;
  return { a, b, gap, from: Math.max(0, Math.min(t0, t1)), to: Math.min(a.length, Math.max(t0, t1)) };
}

/** Position on the axis of a pair, `t` along its longer rail. */
export function axisPoint({ a, gap }: Pick<RailPair, "a" | "gap">, t: number) {
  return { x: a.x0 + a.ux * t - (a.uy * gap) / 2, y: a.y0 + a.uy * t + (a.ux * gap) / 2 };
}

/** Closer strokes are one drawn twice. */
const HATCH_STEP_PT = 0.15;
/** Two distances along a rail, or across it. */
export type Interval = readonly [number, number];

/** How far across a rail strokes run along it, between two distances: one drawn twice counted once. */
export function strokesAlong({ x0, y0, ux, uy }: Rail, [from, to]: Interval, [low, high]: Interval, around: readonly Rail[]) {
  const met: number[] = [];
  for (const rail of around) {
    if (Math.abs(rail.ux * ux + rail.uy * uy) < PARALLEL_COS) continue;
    const across = ((rail.y0 + rail.y1) / 2 - y0) * ux - ((rail.x0 + rail.x1) / 2 - x0) * uy;
    if (across < low || across > high || met.some((known) => Math.abs(known - across) < HATCH_STEP_PT)) continue;
    const t0 = (rail.x0 - x0) * ux + (rail.y0 - y0) * uy, t1 = (rail.x1 - x0) * ux + (rail.y1 - y0) * uy;
    if (Math.min(to, Math.max(t0, t1)) - Math.max(from, Math.min(t0, t1)) >= 0.7 * (to - from)) met.push(across);
  }
  return met;
}

/** The strokes drawn along a pair, between its two edges. */
export const strokesBetween = ({ a, gap, from, to }: RailPair, around: readonly Rail[]) =>
  strokesAlong(a, [from, to], gap > 0 ? [HATCH_STEP_PT, gap - HATCH_STEP_PT] : [gap + HATCH_STEP_PT, -HATCH_STEP_PT], around);
