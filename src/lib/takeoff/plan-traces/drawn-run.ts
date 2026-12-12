import type { LabelBlock } from "../vectors/labels";
import { acceptsDashLabels, gapLabels, regularBlank, type PipeBridge } from "../vectors/pipe-gaps";
import { createGapReader } from "./drawn-gaps";
import { PLAN_TRACE_LIMITS, type PlanTracePoint, type PlanTraceShape } from "@/lib/takeoff/plan-traces/contracts";
import type { DrawnStrokeStyle, DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { clamp01, fromPagePoint, type PlanPagePoint, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { PLAN_STROKE_LENGTH_BUDGET, simplifyStroke } from "@/lib/takeoff/plan-traces/simplify";

/**
 * A click on a pipe drawn on the plan, turned into the run under the pointer: the drawn polyline between two junctions,
 * as a « tracé » of kind length whose value the page's scale then gives (values.ts). The estimator may click further
 * pieces to add them; what a click takes is shown before it is kept, and checked by eye on the plan.
 *
 * The rules, in page points (the strokes of drawn-strokes.ts):
 * - pick: the printed segment nearest the pointer within the tolerance; on a tie (a point where segments meet), the one
 *   the pointer lies inside of rather than at an end of, then the one painted last (on top);
 * - run: from that segment, extended at both ends through every vertex where exactly one other segment of the same
 *   style continues. Ends meet when they lie within `vertexSnapPt` (CAD exports round to the hundredth of a point;
 *   0.25 pt is 0.09 mm of paper, below what the eye separates). A run stops:
 *   - at a junction: two or more continuations at a vertex; a vertex that lies on the body of another segment of the
 *     style (a branch ending on its main); or, walking along a segment, the end of another segment of the style that
 *     lies on its body (the main passing a branch's tee). « On the body » is within the snap plus half the stroke's
 *     width: a branch drawn to the edge of its main's stroke meets it. A pick on a junction, or within the snap of a
 *     tee, takes one of the pieces that meet there, never a sliver of one past the tee;
 *   - at a free end: no continuation, and no dash to bridge to;
 *   - at the bound: `runSegments` segments entered;
 *   - closed on itself: a loop (a ring drawn as a closed outline), whose two ends are « loop ».
 *   The same segment drawn twice in one style counts once. Crossing segments without a shared vertex are no junction:
 *   a pipe crossing another passes on, as drawn.
 * - dashes drawn one by one (TI-752: « des tirets dessinés un par un »): at a free end, the run bridges the blank to the
 *   next dash of the same style when all of these hold:
 *   - both sides are dashes: the stretch walked since the last blank (at least the whole dash its end is on: a tee on
 *     a dash cuts what is walked, not what is drawn), and the next dash, are each at most `bridge.maxDashPt` (12.7 mm;
 *     a dash of a hidden line is 3 to 12 mm);
 *   - the blank is short beside them: shorter than `bridge.gapToDash` times the shorter of the two (dashes as long as
 *     their blanks are a pattern, not a dashed line), and at most `bridge.maxGapPt` (4.2 mm);
 *   - it goes on in line: the next dash starts within `bridge.angleDeg` of the run's direction, at most
 *     `bridge.lateralPt` off its line, and runs the same way (a parallel pipe 1.7 pt beside, the edge of an insulation,
 *     is not taken);
 *   - two blanks are needed to establish a pitch. Isolated pairs of short pipes stay separate;
 *   - it keeps the pitch within the same tolerance as the automatic reader (regularBlank);
 *   and the dash reached is a free end itself. A bridge whose next stretch turns out longer than a dash is undone.
 *   The blanks count in the length: a dashed pipe runs from the start of its first dash to the end of its last.
 * - the run is returned as an ordered polyline, its vertices where it turns (collinear intermediate vertices dropped,
 *   to `collinearPt`, in one pass: turningVertices); its length is that polyline's. Past PLAN_TRACE_LIMITS.points (1,000), it is simplified with
 *   simplify.ts (at the smallest tolerance that fits, doubling from 0.05 pt), never losing more than
 *   PLAN_STROKE_LENGTH_BUDGET (1 %) of its length, and says by how much its length changed. When no tolerance brings it
 *   under the limit within that budget (a line that jagged, a zigzag of short strokes, does not measure a pipe along its
 *   strokes anyway), the run keeps its own points and is marked `unfit`: it is refused, never shortened nor split, and
 *   no selection tool offers it (DRAWN_SELECTION_REFUSALS.tooDetailed: the estimator draws over it).
 *
 * Not handled: a pipe drawn as two parallel edges (its run is one edge; drawn-axis.ts reads the axis); a dashed arc of
 * tight radius (consecutive dashes turn more than the angle: the run stops, the next click adds the rest); two collinear
 * segments of a style overlapping in part (their ends may read as a tee); an elbow drawn with its two ends apart by more
 * than the snap except where two regular series give the missing corner. A clipped end never starts a bridge.
 */

export const DRAWN_RUN_RULES = {
  vertexSnapPt: 0.25,
  collinearPt: 0.01,
  bridge: { maxDashPt: 36, maxGapPt: 12, gapToDash: 0.9, angleDeg: 12, lateralPt: 1 },
  /** Segments entered by one run: a run of a whole network drawn in 2 pt chords is a few thousand. */
  runSegments: 20_000,
  /**
   * Side of a cell of the index's grid. Small cells keep the candidates of a query few on a dense sheet; a long
   * segment is listed in every cell it crosses. 8 pt on an A0 sheet is about 125,000 cells.
   */
  gridCellPt: 8,
} as const;

export type DrawnRunEnd = "junction" | "free" | "bound" | "loop";

export type DrawnRun = {
  /** The run as an ordered polyline in page points; a closed run repeats its first point last. */
  points: PlanPagePoint[];
  /** Its length, in page points (blanks between dashes included). */
  length: number;
  styleIndex: number;
  style: DrawnStrokeStyle;
  /** Why each end stopped; `start` is the first point's. */
  ends: { start: DrawnRunEnd; end: DrawnRunEnd };
  closed: boolean;
  /** Proven interruptions, before straightening or simplifying the selected line. */
  joins?: PipeBridge[];
  /** Bit 1 for the clipped start of the polyline, 2 for its clipped end. */
  cutEnds?: number;
  /** A conflicting series was read once. Its members stay separate during a bulk selection. */
  separateDashes?: readonly number[];
  /** Number of blanks bridged. */
  bridges: number;
  /** The strokes' segments the run follows, in drawn-strokes order (for highlighting what is taken). */
  segments: number[];
  /** Where the pointer was taken onto the drawing. */
  picked: { segment: number; point: PlanPagePoint; distance: number };
  /** Set when the run held more than PLAN_TRACE_LIMITS.points vertices and was simplified to fit. */
  simplified: null | { pointsBefore: number; lengthBefore: number; lengthChange: number };
  /**
   * Set when the walk hit its segment bound, or the run holds more than PLAN_TRACE_LIMITS.points vertices and no simplification within
   * PLAN_STROKE_LENGTH_BUDGET brings it under: its points are its own, more than a tracé holds. It never becomes a
   * selection, a path, an axis, a member of a same-style selection or a tracé: the tools refuse it and say why.
   */
  unfit: boolean;
};

/** A stopped walk is only a prefix, even when it fits in a few straight lines. */
export function walkIncomplete(ends: { start: string; end: string }): boolean {
  return ends.start === "bound" || ends.end === "bound";
}

export type DrawnStrokePoint = { point: PlanPagePoint; distance: number; segment: number; styleIndex: number };

export type DrawnRunIndex = {
  strokes: DrawnStrokes;
  /** The run under a point of the page, or null when no printed stroke lies within the tolerance (both in points). */
  pick(point: PlanPagePoint, tolerance: number): DrawnRun | null;
  /** The nearest point on a printed stroke within the tolerance: to snap a vertex laid by hand onto the drawing. */
  near(point: PlanPagePoint, tolerance: number): DrawnStrokePoint | null;
};

/** A point of a printed segment: its parameter along it (0 at its first end), the point, and its distance to a query. */
export type DrawnStrokeHit = { segment: number; t: number; x: number; y: number; distance: number };

/**
 * The index's grid and run walker, for the selection tools built on it (drawn-selection.ts): not for the screen, which
 * takes a DrawnRunIndex or a DrawnSelectionIndex. A visit of `forEachNear` / `forEachAlong` must not query again (the
 * stamps are shared): collect, then look.
 */
export type DrawnRunCore = {
  index: DrawnRunIndex;
  /** What `pick` takes first: the nearest printed point within the tolerance, by its rule of ties. */
  nearest(point: PlanPagePoint, tolerance: number): DrawnStrokeHit | null;
  /** Every segment within the tolerance, at its nearest point, nearest first (ties as `nearest`). */
  hits(point: PlanPagePoint, tolerance: number): DrawnStrokeHit[];
  /** The run through a point of a segment, as `pick` takes it from that point. */
  runFrom(hit: DrawnStrokeHit, printedOnly?: boolean): DrawnRun;
  project(segment: number, x: number, y: number): DrawnStrokeHit;
  forEachNear(x: number, y: number, radius: number, visit: (segment: number) => void): void;
  forEachAlong(x0: number, y0: number, x1: number, y1: number, margin: number, visit: (segment: number) => void): void;
  /** The parameters of the tees on a segment's body (ends of other segments of its style lying on it), in order. */
  teesOn(segment: number): number[];
  /** How far from a segment's axis a vertex still meets it: the snap plus half its stroke's width. */
  reachOf(styleIndex: number): number;
};

type Hit = DrawnStrokeHit;
type Continuation = { segment: number; end: 0 | 1 };

/** One direction of the run from the pick: the segment it is on, the end it heads for, the points it laid. */
type Side = {
  segment: number;
  t: number;
  to: 0 | 1;
  points: number[];
  length: number;
  end: DrawnRunEnd | null;
  /** Length walked since the last blank (the first stretch counts both sides). */
  stretch: number;
  /** Set when the current stretch was reached by a bridge: what to restore if it is no dash. */
  checkpoint: null | { points: number; length: number; segment: number; t: number; to: 0 | 1; visited: number; stretch: number };
  /** A bridge from this end was undone: it stays a free end. */
  blocked: boolean;
  first: boolean;
};

const cos = (degrees: number) => Math.cos((degrees * Math.PI) / 180);

export function createDrawnRunIndex(strokes: DrawnStrokes, labels?: readonly LabelBlock[]): DrawnRunIndex {
  return createDrawnRunCore(strokes, labels).index;
}

export function createDrawnRunCore(strokes: DrawnStrokes, labels: readonly LabelBlock[] = []): DrawnRunCore {
  const { segments: xy, styleOf, count, styles } = strokes;
  const { width, height } = strokes.pageSize;
  const rules = DRAWN_RUN_RULES;
  const snap = rules.vertexSnapPt;
  const cut = (segment: number, end: 0 | 1) => Boolean((strokes.clippedEnds?.[segment] ?? 0) & (1 << end));
  const cell = rules.gridCellPt;
  const columns = Math.max(1, Math.ceil(width / cell) + 1);
  const rows = Math.max(1, Math.ceil(height / cell) + 1);
  const column = (x: number) => Math.min(columns - 1, Math.max(0, Math.floor(x / cell)));
  const row = (y: number) => Math.min(rows - 1, Math.max(0, Math.floor(y / cell)));

  // The cells a segment crosses, widened by a margin: in each column, the rows between its heights at the column's edges.
  const forEachCell = (x0: number, y0: number, x1: number, y1: number, margin: number, visit: (cell: number) => void) => {
    const minX = Math.min(x0, x1), maxX = Math.max(x0, x1), dx = x1 - x0, dy = y1 - y0;
    for (let c = column(minX - margin); c <= column(maxX + margin); c += 1) {
      const left = Math.max(minX, c * cell - margin), right = Math.min(maxX, (c + 1) * cell + margin);
      const ya = dx === 0 ? y0 : y0 + ((left - x0) / dx) * dy;
      const yb = dx === 0 ? y1 : y0 + ((right - x0) / dx) * dy;
      for (let r = row(Math.min(ya, yb) - margin); r <= row(Math.max(ya, yb) + margin); r += 1) visit(r * columns + c);
    }
  };

  // A compact grid (CSR): offsets per cell into one array of segment ids. SegmentIndex (vectors/geometry.ts) keeps an
  // object per segment and a Map of arrays: several times this on a dense page held in a tablet's tab.
  const offsets = new Int32Array(columns * rows + 1);
  for (let i = 0; i < count; i += 1) forEachCell(xy[4 * i], xy[4 * i + 1], xy[4 * i + 2], xy[4 * i + 3], 0, (at) => { offsets[at + 1] += 1; });
  for (let at = 0; at < columns * rows; at += 1) offsets[at + 1] += offsets[at];
  const entries = new Int32Array(offsets[columns * rows]);
  const fill = offsets.slice(0, columns * rows);
  for (let i = 0; i < count; i += 1) forEachCell(xy[4 * i], xy[4 * i + 1], xy[4 * i + 2], xy[4 * i + 3], 0, (at) => { entries[fill[at]++] = i; });

  // Stamps: a query lists each segment once; a run marks the segments it entered.
  const seen = new Uint32Array(count);
  let query = 0;
  const visited = new Uint32Array(count);
  let run = 0;

  // A visit must not query again: the stamps are shared (nextDash collects its candidates before looking at them).
  const forEachNear = (x: number, y: number, radius: number, visit: (segment: number) => void) => {
    const stamp = ++query;
    for (let c = column(x - radius); c <= column(x + radius); c += 1) {
      for (let r = row(y - radius); r <= row(y + radius); r += 1) {
        const at = r * columns + c;
        for (let k = offsets[at]; k < offsets[at + 1]; k += 1) {
          const segment = entries[k];
          if (seen[segment] === stamp) continue;
          seen[segment] = stamp;
          visit(segment);
        }
      }
    }
  };
  const forEachAlong = (x0: number, y0: number, x1: number, y1: number, margin: number, visit: (segment: number) => void) => {
    const stamp = ++query;
    forEachCell(x0, y0, x1, y1, margin, (at) => {
      for (let k = offsets[at]; k < offsets[at + 1]; k += 1) {
        const segment = entries[k];
        if (seen[segment] === stamp) continue;
        seen[segment] = stamp;
        visit(segment);
      }
    });
  };

  const ex = (segment: number, end: 0 | 1) => xy[4 * segment + 2 * end];
  const ey = (segment: number, end: 0 | 1) => xy[4 * segment + 2 * end + 1];
  const lengthOf = (segment: number) => Math.hypot(xy[4 * segment + 2] - xy[4 * segment], xy[4 * segment + 3] - xy[4 * segment + 1]);
  const reachOf = (style: number) => snap + styles[style].width / 2;

  /** Where a point projects on a segment: its parameter, the foot, and the distance. */
  const project = (segment: number, x: number, y: number): Hit => {
    const x0 = xy[4 * segment], y0 = xy[4 * segment + 1], dx = xy[4 * segment + 2] - x0, dy = xy[4 * segment + 3] - y0;
    const length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / length2));
    const fx = x0 + t * dx, fy = y0 + t * dy;
    return { segment, t, x: fx, y: fy, distance: Math.hypot(x - fx, y - fy) };
  };

  // A grid hit only establishes membership of a cell. Intersect the actual segment bounds before
  // projecting. Keep grid order for ties, including coincident strokes. The margin protects boundary
  // hits against round-off; the original distance tests still decide every snap.
  const outside = (segment: number, left: number, top: number, right: number, bottom: number) => {
    const i = 4 * segment;
    return (xy[i] < left && xy[i + 2] < left) || (xy[i] > right && xy[i + 2] > right)
      || (xy[i + 1] < top && xy[i + 3] < top) || (xy[i + 1] > bottom && xy[i + 3] > bottom);
  };
  const inReach = (x: number, y: number, radius: number, visit: (segment: number) => void) => {
    const pad = radius + 1e-6;
    const left = x - pad, top = y - pad, right = x + pad, bottom = y + pad;
    forEachNear(x, y, radius, (segment) => {
      if (!outside(segment, left, top, right, bottom)) visit(segment);
    });
  };

  const nearest = (point: PlanPagePoint, tolerance: number): Hit | null => {
    if (!(tolerance >= 0) || count === 0) return null;
    let best: Hit | null = null, bestInside = -1;
    inReach(point.x, point.y, tolerance, (segment) => {
      const hit = project(segment, point.x, point.y);
      if (hit.distance > tolerance) return;
      const inside = Math.min(hit.t, 1 - hit.t) * lengthOf(segment);
      const better = !best || hit.distance < best.distance - 1e-6 ||
        (Math.abs(hit.distance - best.distance) <= 1e-6 && (inside > bestInside + 1e-6 || (Math.abs(inside - bestInside) <= 1e-6 && segment > best.segment)));
      if (better) {
        best = hit;
        bestInside = inside;
      }
    });
    return best;
  };

  /**
   * What meets a vertex reached at the end of `from`: the segments of its style with an end there (the same geometry
   * once), and whether it lies on the body of another one (a tee).
   */
  const vertexAt = (x: number, y: number, from: number, fromOther: 0 | 1) => {
    const style = styleOf[from];
    const reach = reachOf(style);
    const continuations: Continuation[] = [];
    let onBody = false;
    const ox = ex(from, fromOther), oy = ey(from, fromOther);
    inReach(x, y, reach, (segment) => {
      if (segment === from || styleOf[segment] !== style) return;
      for (const end of [0, 1] as const) {
        if (Math.hypot(ex(segment, end) - x, ey(segment, end) - y) > snap) continue;
        if (cut(segment, end)) continue;
        const other = (1 - end) as 0 | 1;
        const sx = ex(segment, other), sy = ey(segment, other);
        // The segment drawn again over itself.
        if (Math.hypot(sx - ox, sy - oy) <= snap) return;
        if (continuations.some((known) => Math.hypot(ex(known.segment, (1 - known.end) as 0 | 1) - sx, ey(known.segment, (1 - known.end) as 0 | 1) - sy) <= snap)) return;
        continuations.push({ segment, end });
        return;
      }
      const hit = project(segment, x, y);
      const length = lengthOf(segment);
      if (hit.distance <= reach && hit.t * length > snap && (1 - hit.t) * length > snap) onBody = true;
    });
    return { continuations, onBody };
  };

  // A tee requires an endpoint near the body of this segment, even when the candidate
  // crosses the whole cell. Check the full segment here: a pick can snap backwards onto a tee.
  const teeCandidates = (segment: number, reach: number, visit: (other: number) => void) => {
    const pad = reach + 1e-6;
    const left = Math.min(ex(segment, 0), ex(segment, 1)) - pad, right = Math.max(ex(segment, 0), ex(segment, 1)) + pad;
    const top = Math.min(ey(segment, 0), ey(segment, 1)) - pad, bottom = Math.max(ey(segment, 0), ey(segment, 1)) + pad;
    return (other: number) => {
      if (other === segment || styleOf[other] !== styleOf[segment]) return;
      if (outside(other, left, top, right, bottom)) return;
      visit(other);
    };
  };

  /**
   * The first tee met walking `segment` from parameter t towards its end `to`: the end of another segment of its style
   * lying on its body. `inclusive` counts one at the very start (one side of a pick made on a tee stops there).
   */
  const teeAhead = (segment: number, t: number, to: 0 | 1, inclusive: boolean): number | null => {
    const style = styleOf[segment];
    const reach = reachOf(style);
    const length = lengthOf(segment);
    if (length === 0) return null;
    const x0 = xy[4 * segment], y0 = xy[4 * segment + 1], x1 = xy[4 * segment + 2], y1 = xy[4 * segment + 3];
    const fromX = x0 + t * (x1 - x0), fromY = y0 + t * (y1 - y0);
    let best: number | null = null;
    forEachAlong(fromX, fromY, ex(segment, to), ey(segment, to), reach, teeCandidates(segment, reach, (other) => {
      const hits = ([0, 1] as const).map((end) => project(segment, ex(other, end), ey(other, end)));
      // A segment lying along this one is the same line drawn again, not a branch.
      if (hits.every((hit) => hit.distance <= reach)) return;
      for (const hit of hits) {
        if (hit.distance > reach || hit.t * length <= snap || (1 - hit.t) * length <= snap) continue;
        const ahead = (to === 1 ? hit.t - t : t - hit.t) * length;
        if (ahead < (inclusive ? -snap : snap)) continue;
        const along = to === 1 ? hit.t : 1 - hit.t;
        if (best === null || along < (to === 1 ? best : 1 - best)) best = hit.t;
      }
    }));
    return best;
  };

  const teesOn = (segment: number): number[] => {
    const style = styleOf[segment];
    const reach = reachOf(style);
    const length = lengthOf(segment);
    if (length === 0) return [];
    const found: number[] = [];
    forEachAlong(xy[4 * segment], xy[4 * segment + 1], xy[4 * segment + 2], xy[4 * segment + 3], reach, teeCandidates(segment, reach, (other) => {
      const hits = ([0, 1] as const).map((end) => project(segment, ex(other, end), ey(other, end)));
      if (hits.every((hit) => hit.distance <= reach)) return;
      for (const hit of hits) if (hit.distance <= reach && hit.t * length > snap && (1 - hit.t) * length > snap) found.push(hit.t);
    }));
    found.sort((a, b) => a - b);
    return found.filter((t, index) => index === 0 || (t - found[index - 1]) * length > snap);
  };

  const hits = (point: PlanPagePoint, tolerance: number): Hit[] => {
    if (!(tolerance >= 0) || count === 0) return [];
    const found: Array<Hit & { inside: number }> = [];
    inReach(point.x, point.y, tolerance, (segment) => {
      const hit = project(segment, point.x, point.y);
      if (hit.distance <= tolerance) found.push({ ...hit, inside: Math.min(hit.t, 1 - hit.t) * lengthOf(segment) });
    });
    found.sort((a, b) => (Math.abs(a.distance - b.distance) > 1e-6 ? a.distance - b.distance
      : Math.abs(a.inside - b.inside) > 1e-6 ? b.inside - a.inside : b.segment - a.segment));
    // The first is the one `nearest` takes, whatever the order of a near tie.
    const first = nearest(point, tolerance);
    const ordered = found.map(({ segment, t, x, y, distance }) => ({ segment, t, x, y, distance }));
    if (!first) return ordered;
    return [first, ...ordered.filter((hit) => hit.segment !== first.segment)];
  };

  const pick = (point: PlanPagePoint, tolerance: number): DrawnRun | null => {
    const hit = nearest(point, tolerance);
    return hit ? runFrom(hit) : null;
  };

  const nearbyLabels = labels.length ? gapLabels(labels) : null;
  const gapBeyond = nearbyLabels && createGapReader(strokes, nearbyLabels, forEachNear, (segment, end) => {
    if (teesOn(segment).length) return "stop";
    const vertex = vertexAt(ex(segment, end), ey(segment, end), segment, end ? 0 : 1);
    if (vertex.onBody || vertex.continuations.length > 1) return "stop";
    return vertex.continuations[0] ?? "free";
  });
  const runFrom = (hit: Hit, infer = true, followDashes = true): DrawnRun => {
    run += 1;
    const start = hit.segment;
    const style = styleOf[start];
    let entered = 1;
    visited[start] = run;
    const trail: number[] = [start];
    // A pick within the snap of a tee starts on the tee: one of the pieces that meet there, not a sliver past it.
    let from = hit.t;
    for (const to of [1, 0] as const) {
      const tee = teeAhead(start, hit.t, to, true);
      if (tee !== null && Math.abs(tee - hit.t) * lengthOf(start) <= snap) from = tee;
    }
    const fromX = xy[4 * start] + from * (xy[4 * start + 2] - xy[4 * start]), fromY = xy[4 * start + 1] + from * (xy[4 * start + 3] - xy[4 * start + 1]);
    const sides: [Side, Side] = [1, 0].map((to): Side => ({
      segment: start, t: from, to: to as 0 | 1, points: [fromX, fromY], length: 0, end: null, stretch: 0, checkpoint: null, blocked: false, first: to === 1,
    })) as [Side, Side];
    let closed = false;
    let pitch: number | null = null;
    const joins: PipeBridge[] = [];
    let checkedSeries: Set<number> | undefined;
    const lastPoint = (side: Side) => [side.points[side.points.length - 2], side.points[side.points.length - 1]] as const;
    const lay = (side: Side, x: number, y: number) => {
      const [px, py] = lastPoint(side);
      const step = Math.hypot(x - px, y - py);
      side.points.push(x, y);
      side.length += step;
      side.stretch += step;
    };
    const enter = (side: Side, segment: number, end: 0 | 1) => {
      visited[segment] = run;
      trail.push(segment);
      entered += 1;
      side.segment = segment;
      side.t = end;
      side.to = (1 - end) as 0 | 1;
    };
    const otherSide = (side: Side) => (side === sides[0] ? sides[1] : sides[0]);
    // Whether entering `segment` at `end` reaches where the other side stands: the run has gone round.
    const closes = (side: Side, segment: number, end: 0 | 1) => {
      const other = otherSide(side);
      if (other.end === "junction" || other.end === "bound" || (other.end !== "free" && other.points.length !== 2)) return false;
      // At a duplicated stroke the continuation can be the second printing of the starting segment, in either direction.
      if (segment === other.segment) return end === other.to;
      const opposite = (1 - end) as 0 | 1, back = (1 - other.to) as 0 | 1;
      return ex(segment, end) === ex(other.segment, other.to) && ey(segment, end) === ey(other.segment, other.to) &&
        ex(segment, opposite) === ex(other.segment, back) && ey(segment, opposite) === ey(other.segment, back);
    };
    const undo = (side: Side) => {
      const back = side.checkpoint!;
      side.points.length = back.points;
      side.length = back.length;
      side.segment = back.segment;
      side.t = back.t;
      side.to = back.to;
      side.stretch = back.stretch;
      for (const segment of trail.splice(back.visited)) visited[segment] = 0;
      entered = trail.length;
      side.checkpoint = null;
      side.blocked = true;
      joins.pop();
      // The blank undone set no pitch.
      if (joins.length === 0) pitch = null;
      return "free" as const;
    };

    /** Walks one side through vertices until it stops; returns why. */
    const walk = (side: Side): DrawnRunEnd => {
      for (;;) {
        const tee = teeAhead(side.segment, side.t, side.to, side.first);
        side.first = false;
        if (tee !== null) {
          const s = side.segment;
          lay(side, xy[4 * s] + tee * (xy[4 * s + 2] - xy[4 * s]), xy[4 * s + 1] + tee * (xy[4 * s + 3] - xy[4 * s + 1]));
          return side.checkpoint && side.stretch > rules.bridge.maxDashPt ? undo(side) : "junction";
        }
        const x = ex(side.segment, side.to), y = ey(side.segment, side.to);
        lay(side, x, y);
        if (side.checkpoint && side.stretch > rules.bridge.maxDashPt) return undo(side);
        if (cut(side.segment, side.to)) return "free";
        const { continuations, onBody } = vertexAt(x, y, side.segment, (1 - side.to) as 0 | 1);
        if (onBody || continuations.length >= 2) return "junction";
        if (continuations.length === 0) return "free";
        const [next] = continuations;
        if (closes(side, next.segment, next.end)) {
          closed = true;
          return "loop";
        }
        if (visited[next.segment] === run) return "junction";
        if (entered >= rules.runSegments) return "bound";
        enter(side, next.segment, next.end);
      }
    };

    /** The next dash past the blank at a free end, under the rules of the module comment; or null. */
    const nextDash = (side: Side, expected = pitch): Continuation & { gap: number } | null => {
      const b = rules.bridge;
      const s = side.segment;
      // The dash this end belongs to, whole: a tee on it cuts the stretch walked, not the dash drawn.
      const stretch = Math.max(side.stretch, lengthOf(s));
      if (side.blocked || cut(s, side.to) || stretch > b.maxDashPt) return null;
      const [x, y] = lastPoint(side);
      const from = (1 - side.to) as 0 | 1;
      const ux0 = x - ex(s, from), uy0 = y - ey(s, from), norm = Math.hypot(ux0, uy0);
      if (norm === 0) return null;
      const ux = ux0 / norm, uy = uy0 / norm;
      const reachGap = Math.min(b.maxGapPt, b.gapToDash * stretch);
      const candidates: number[] = [];
      forEachNear(x, y, reachGap, (segment) => {
        if (styleOf[segment] === style) candidates.push(segment);
      });
      let best: (Continuation & { gap: number; score: number }) | null = null;
      for (const segment of candidates) {
        const dash = lengthOf(segment);
        if (dash === 0 || dash > b.maxDashPt) continue;
        for (const end of [0, 1] as const) {
          if (cut(segment, end)) continue;
          const gx = ex(segment, end) - x, gy = ey(segment, end) - y, gap = Math.hypot(gx, gy);
          if (gap <= snap || gap >= b.gapToDash * Math.min(stretch, dash) || gap > b.maxGapPt) continue;
          if ((gx * ux + gy * uy) / gap < cos(b.angleDeg) || Math.abs(gx * uy - gy * ux) > b.lateralPt) continue;
          const other = (1 - end) as 0 | 1;
          if (((ex(segment, other) - ex(segment, end)) * ux + (ey(segment, other) - ey(segment, end)) * uy) / dash < cos(b.angleDeg)) continue;
          if (expected !== null && !regularBlank(gap, expected)) continue;
          const closing = closes(side, segment, end);
          if (visited[segment] === run && !closing) continue;
          if (!closing) {
            const meeting = vertexAt(ex(segment, end), ey(segment, end), segment, other);
            if (meeting.onBody || meeting.continuations.length > 0) continue;
          }
          const score = gap + Math.abs(gx * uy - gy * ux);
          if (!best || score < best.score) best = { segment, end, gap, score };
        }
      }
      if (best && expected === null) {
        // Look once beyond the candidate or behind the dash we started on. A single blank is no pitch.
        const { segment, end, gap } = best;
        const to = (1 - end) as 0 | 1;
        const beyond: Side = { ...side, segment, to, stretch: lengthOf(segment), points: [ex(segment, to), ey(segment, to)] };
        const other = otherSide(side);
        if (!nextDash(beyond, gap) && !(other.end === "free" && nextDash(other, gap))) return null;
      }
      return best;
    };

    const bridge = (side: Side): boolean => {
      if (side.blocked || cut(side.segment, side.to)) return false;
      const dash = followDashes ? nextDash(side) : null;
      const extra = infer && gapBeyond && !dash && !joins.some(b => b.kind !== "dash" || b.via) ? gapBeyond(side.segment, side.to, pitch !== null) : null;
      const next = dash ?? extra;
      if (!next || (extra && visited[next.segment] === run)) return false;
      const [x, y] = lastPoint(side);
      const join: PipeBridge = extra?.join ?? { kind: "dash", from: { x, y },
        to: { x: ex(next.segment, next.end), y: ey(next.segment, next.end) } };
      if (dash) pitch ??= dash.gap;
      if (extra?.series) checkedSeries = extra.series;
      joins.push(join);
      if (closes(side, next.segment, next.end)) {
        closed = true;
        side.end = "loop";
        return true;
      }
      if (entered >= rules.runSegments) {
        side.end = "bound";
        return true;
      }
      if (dash) side.checkpoint = { points: side.points.length, length: side.length, segment: side.segment, t: side.t, to: side.to, visited: trail.length, stretch: side.stretch };
      if (join.via) lay(side, join.via.x, join.via.y);
      lay(side, join.to.x, join.to.y);
      side.stretch = 0;
      enter(side, next.segment, next.end);
      side.end = null;
      return true;
    };

    // First the stretch under the pointer, both ways, through vertices only: its length says whether it is a dash.
    for (const side of sides) if (!closed) side.end = walk(side);
    const firstStretch = sides[0].length + sides[1].length;
    for (const side of sides) side.stretch = firstStretch;
    // Then across the blanks, one side after the other (the second keeps the pitch the first found).
    for (const side of sides) {
      while (!closed && side.end === "free" && bridge(side)) {
        if (side.end === null) side.end = walk(side);
        if (side.end === "free" && side.checkpoint) side.checkpoint = null;
      }
    }

    // The dash follower also accepts arcs and longer dashes.
    // The inferred corner is valid only on the exact two series we checked.
    if (checkedSeries && (trail.length !== checkedSeries.size || trail.some(id => !checkedSeries!.has(id)))) {
      return runFrom(hit, false);
    }
    const selected = finish({ sides, closed, style, joins, trail, hit });
    if (nearbyLabels && followDashes && joins.some(b => b.kind === "dash") && !acceptsDashLabels(selected.points, nearbyLabels)) {
      return { ...runFrom(hit, false, false), separateDashes: trail };
    }
    return selected;
  };

  const finish = ({ sides, closed, style, joins, trail, hit }:
    { sides: [Side, Side]; closed: boolean; style: number; joins: PipeBridge[]; trail: number[]; hit: Hit }): DrawnRun => {
    const [forward, backward] = sides;
    const flat: number[] = [];
    for (let k = backward.points.length - 2; k >= 2; k -= 2) flat.push(backward.points[k], backward.points[k + 1]);
    // Both sides start at the pointer. The first step on each side ends at a printed vertex (or a tee).
    // Keep those, never the interpolated click: an extra sample would change the simplification of a dense arc.
    for (let k = 2; k < forward.points.length; k += 2) flat.push(forward.points[k], forward.points[k + 1]);
    let points: PlanPagePoint[] = [];
    for (let k = 0; k < flat.length; k += 2) points.push({ x: flat[k], y: flat[k + 1] });
    points = withoutCollinear(points, closed);
    const length = polylineLength(points);
    let simplified: DrawnRun["simplified"] = null;
    let unfit = false;
    if (points.length > PLAN_TRACE_LIMITS.points) {
      const before = points.length;
      const fitted = fitToLimit(points, strokes.pageSize);
      if (fitted) {
        points = fitted;
        simplified = { pointsBefore: before, lengthBefore: length, lengthChange: polylineLength(points) - length };
      } else unfit = true;
    }
    const cutEnds = (backward.end === "free" && cut(backward.segment, backward.to) ? 1 : 0)
      | (forward.end === "free" && cut(forward.segment, forward.to) ? 2 : 0);
    const ends: DrawnRun["ends"] = closed ? { start: "loop", end: "loop" } : { start: backward.end ?? "free", end: forward.end ?? "free" };
    return {
      points, length: polylineLength(points), styleIndex: style, style: styles[style],
      ends, closed, ...(cutEnds && { cutEnds }), bridges: joins.length, ...(joins.length && { joins }), segments: [...new Set(trail)].sort((a, b) => a - b),
      picked: { segment: hit.segment, point: { x: hit.x, y: hit.y }, distance: hit.distance }, simplified, unfit: unfit || walkIncomplete(ends),
    };
  };

  const near = (point: PlanPagePoint, tolerance: number): DrawnStrokePoint | null => {
    const hit = nearest(point, tolerance);
    return hit ? { point: { x: hit.x, y: hit.y }, distance: hit.distance, segment: hit.segment, styleIndex: styleOf[hit.segment] } : null;
  };

  return { index: { strokes, pick, near }, nearest, hits, project, forEachNear, forEachAlong, teesOn, reachOf,
    runFrom: (hit, printedOnly = false) => runFrom(hit, !printedOnly, !printedOnly) };
}

export function polylineLength(points: readonly PlanPagePoint[]) {
  let length = 0;
  for (let k = 1; k < points.length; k += 1) length += Math.hypot(points[k].x - points[k - 1].x, points[k].y - points[k - 1].y);
  return length;
}

/**
 * The vertices of an open polyline that it turns at: a vertex is dropped when the line from the last kept vertex to a
 * later one passes within `collinearPt` of it and of every vertex dropped since (the sleeve of Zhao and Saalfeld: the
 * directions from the kept vertex that pass within the tolerance of each point narrow at every point; when a point falls
 * outside them, the one before it is kept). One pass, whatever the length: the dash ends of a straight dashed pipe and a
 * line exported in short pieces fold to its two ends, and no drift accumulates along a gentle curve. A point that comes
 * back towards the kept vertex is kept (a pipe that doubles back keeps its length).
 */
function turningVertices(points: readonly PlanPagePoint[]): PlanPagePoint[] {
  const tolerance = DRAWN_RUN_RULES.collinearPt;
  if (points.length <= 2) return [...points];
  const kept: PlanPagePoint[] = [points[0]];
  let anchor = points[0], previous = points[0];
  let reference: number | null = null, low = -Infinity, high = Infinity, reach = 0;
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index];
    const distance = Math.hypot(point.x - anchor.x, point.y - anchor.y);
    if (distance > tolerance) {
      const direction = Math.atan2(point.y - anchor.y, point.x - anchor.x);
      reference ??= direction;
      const angle = Math.atan2(Math.sin(direction - reference), Math.cos(direction - reference));
      if (angle < low || angle > high || distance < reach - tolerance) {
        // The previous point is a turn: keep it, and read this one again from it.
        kept.push(previous);
        anchor = previous;
        [reference, low, high, reach] = [null, -Infinity, Infinity, 0];
        index -= 1;
        continue;
      }
      const half = Math.asin(tolerance / distance);
      low = Math.max(low, angle - half);
      high = Math.min(high, angle + half);
      reach = Math.max(reach, distance);
    }
    previous = point;
  }
  const last = points[points.length - 1];
  if (kept[kept.length - 1] !== last) kept.push(last);
  return kept;
}

/** The polyline with its collinear intermediate vertices dropped; a closed one from its sharpest corner, all round. */
export function withoutCollinear(points: readonly PlanPagePoint[], closed: boolean): PlanPagePoint[] {
  const distinct = points.filter((point, index) => index === 0 || point.x !== points[index - 1].x || point.y !== points[index - 1].y);
  const beforeVertex = (a: PlanPagePoint, b: PlanPagePoint) => a.x < b.x || (a.x === b.x && a.y < b.y);
  // The sleeve is directional. Simplify in a stable direction, then give the caller its direction back.
  if (!closed) return distinct.length > 2 && beforeVertex(distinct.at(-1)!, distinct[0])
    ? turningVertices(distinct.reverse()).reverse() : turningVertices(distinct);
  // The ring once: a run that closed at a vertex ends on it, one that closed across a blank ends before it.
  const [first, last] = [distinct[0], distinct[distinct.length - 1]];
  const ring = Math.hypot(first.x - last.x, first.y - last.y) <= DRAWN_RUN_RULES.collinearPt ? distinct.slice(0, -1) : distinct;
  if (ring.length < 3) return [...ring, ring[0]];
  let corner = 0, sharpest = -Infinity;
  ring.forEach((point, index) => {
    const before = ring[(index + ring.length - 1) % ring.length], after = ring[(index + 1) % ring.length];
    const ax = point.x - before.x, ay = point.y - before.y, bx = after.x - point.x, by = after.y - point.y;
    const turn = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
    if (turn > sharpest || (turn === sharpest && beforeVertex(point, ring[corner]))) [sharpest, corner] = [turn, index];
  });
  const turned = [...ring.slice(corner), ...ring.slice(0, corner)];
  const loop = [...turned, turned[0]];
  return beforeVertex(turned.at(-1)!, turned[1]) ? turningVertices(loop.reverse()).reverse() : turningVertices(loop);
}

/**
 * A polyline of more than PLAN_TRACE_LIMITS.points vertices brought under it, at the smallest tolerance that fits
 * without losing more than PLAN_STROKE_LENGTH_BUDGET of its length; or null when none does. Such a line is refused by
 * the tools, never shortened (a looser budget) nor thinned out (evenly spaced vertices): either would be saved and
 * retained as a quantity it does not measure.
 */
export function fitToLimit(points: readonly PlanPagePoint[], size: PlanPageSize): PlanPagePoint[] | null {
  const normalised = points.map((point) => fromPagePoint(point, size));
  // At scale 1 a pixel is a point: the tolerance reads in page points.
  for (let tolerancePx = 0.05; tolerancePx <= 64; tolerancePx *= 2) {
    const kept = simplifyStroke(normalised, { size, scale: 1, tolerancePx, lengthBudget: PLAN_STROKE_LENGTH_BUDGET });
    if (kept.length <= PLAN_TRACE_LIMITS.points) return kept.map((point) => ({ x: point.x * size.width, y: point.y * size.height }));
  }
  return null;
}

/** The run as the shape of a tracé of kind length: its points normalised to the visible page. */
export function runToTrace(run: Pick<DrawnRun, "points">, pageSize: PlanPageSize): Extract<PlanTraceShape, { kind: "length" }> {
  const points: PlanTracePoint[] = run.points.map((point) => {
    const normal = fromPagePoint(point, pageSize);
    return { x: clamp01(normal.x), y: clamp01(normal.y) };
  });
  return { kind: "length", points };
}
