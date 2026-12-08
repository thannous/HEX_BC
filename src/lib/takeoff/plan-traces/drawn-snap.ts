import { DRAWN_RUN_RULES, type DrawnRun, type DrawnStrokeHit } from "@/lib/takeoff/plan-traces/drawn-run";
import { placeOnPolyline, turnDegrees } from "@/lib/takeoff/plan-traces/drawn-polyline";
import { DRAWN_SELECTION_RULES, ON_RUN_PT, holdsSegment, runKey, type SelectionContext } from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import type { DrawnStrokeStyle } from "@/lib/takeoff/plan-traces/drawn-strokes";
import type { PlanPagePoint } from "@/lib/takeoff/plan-traces/geometry";

/**
 * Where the pointer lands on the drawing, for its preview and for the ends of a two-click path (drawn-path.ts); and the
 * runs under it, for stepping from one to the next.
 *
 * - snap: the printed stroke nearest the pointer within the tolerance (of one style when asked), then, on the run it
 *   belongs to (what a click there takes), the stop of that run nearest the pointer within the tolerance: an end (a
 *   free end of the run), a junction (where the run stops at a tee or a fork), a turn (a vertex where the run turns by
 *   at least `snap.turnDeg`); else the point of the stroke under the pointer (« on-stroke »). On a tie of distance a
 *   junction comes before an end, an end before a turn. A dash's own ends are no stops: the run bridges them.
 * - candidates: the runs with a segment within the tolerance, nearest first, as `pick` orders the segments (distance,
 *   then the pointer inside a segment rather than at its end, then the one painted last); a segment cut by tees counts
 *   piece by piece (the main under a pointer at a tee is two runs, the branch a third). A piece of a run already
 *   listed adds nothing, nor does a run drawn twice. The first is what `pick` takes. At most `candidates.runs`, from
 *   the `candidates.segments` nearest segments.
 */

export type DrawnSnapKind = "end" | "junction" | "turn" | "on-stroke";

export type DrawnSnap = {
  /** The point snapped to, in page points. */
  point: PlanPagePoint;
  kind: DrawnSnapKind;
  /** From the pointer to that point. */
  distance: number;
  /** The segment under the pointer, its style, and the run a click there takes. */
  segment: number;
  styleIndex: number;
  style: DrawnStrokeStyle;
};

/** A snap with the run it lies on and where along it, for the path search. */
export type DrawnSnapOnRun = { snap: DrawnSnap; run: DrawnRun; at: number };

const RANK: Record<DrawnSnapKind, number> = { junction: 0, end: 1, turn: 2, "on-stroke": 3 };

/** The stops of a run: its ends (by why they stopped) and the vertices where it turns, each with its distance along it. */
export function stopsOf(run: DrawnRun): Array<{ point: PlanPagePoint; kind: DrawnSnapKind; at: number }> {
  const { points } = run;
  const stops: Array<{ point: PlanPagePoint; kind: DrawnSnapKind; at: number }> = [];
  const endKind = (end: DrawnRun["ends"]["start"]): DrawnSnapKind | null => (end === "free" ? "end" : end === "junction" ? "junction" : null);
  let at = 0;
  const last = points.length - 1;
  for (let k = 0; k <= last; k += 1) {
    if (k > 0) at += Math.hypot(points[k].x - points[k - 1].x, points[k].y - points[k - 1].y);
    let kind: DrawnSnapKind | null = null;
    if (run.closed) {
      // Round a ring, every vertex has two neighbours; the last repeats the first.
      if (k === last) continue;
      const before = points[k === 0 ? last - 1 : k - 1], after = points[k + 1];
      kind = turnDegrees(before, points[k], after) >= DRAWN_SELECTION_RULES.snap.turnDeg ? "turn" : null;
    } else if (k === 0) kind = endKind(run.ends.start);
    else if (k === last) kind = endKind(run.ends.end);
    else kind = turnDegrees(points[k - 1], points[k], points[k + 1]) >= DRAWN_SELECTION_RULES.snap.turnDeg ? "turn" : null;
    if (kind) stops.push({ point: points[k], kind, at });
  }
  return stops;
}

export function createSnapper(context: SelectionContext) {
  const { core, strokes } = context;
  // The run last snapped on: a pointer moving along a pipe meets the same run at every move.
  let recent: DrawnRun | null = null;

  const runAt = (hit: DrawnStrokeHit): DrawnRun => {
    if (recent && recent.styleIndex === strokes.styleOf[hit.segment] && holdsSegment(recent.segments, hit.segment) &&
      placeOnPolyline(recent.points, hit).distance <= ON_RUN_PT) return recent;
    recent = core.runFrom(hit);
    return recent;
  };

  const snapOnRun = (point: PlanPagePoint, tolerance: number, styleIndex?: number): DrawnSnapOnRun | null => {
    const hit = styleIndex === undefined ? core.nearest(point, tolerance)
      : core.hits(point, tolerance).find((candidate) => strokes.styleOf[candidate.segment] === styleIndex) ?? null;
    if (!hit) return null;
    const run = runAt(hit);
    const style = strokes.styleOf[hit.segment];
    let best: { point: PlanPagePoint; kind: DrawnSnapKind; at: number; distance: number } | null = null;
    for (const stop of stopsOf(run)) {
      const distance = Math.hypot(stop.point.x - point.x, stop.point.y - point.y);
      if (distance > tolerance) continue;
      if (!best || distance < best.distance - 1e-6 || (Math.abs(distance - best.distance) <= 1e-6 && RANK[stop.kind] < RANK[best.kind])) {
        best = { ...stop, distance };
      }
    }
    const snapped = best ?? { point: { x: hit.x, y: hit.y }, kind: "on-stroke" as const, at: placeOnPolyline(run.points, hit).at, distance: hit.distance };
    return {
      snap: { point: snapped.point, kind: snapped.kind, distance: snapped.distance, segment: hit.segment, styleIndex: style, style: strokes.styles[style] },
      run, at: snapped.at,
    };
  };

  /**
   * The segments within the tolerance, each piece between its tees apart (a main under the pointer at a tee is two
   * runs): the nearest point of each piece, nearest first after the one `pick` takes. A piece's point is kept beyond the
   * vertex snap from its tees, so that the run taken from it is that piece's.
   */
  const pieceHits = (point: PlanPagePoint, tolerance: number): DrawnStrokeHit[] => {
    const xy = strokes.segments;
    const [first, ...others] = core.hits(point, tolerance).slice(0, DRAWN_SELECTION_RULES.candidates.segments);
    if (!first) return [];
    const out: DrawnStrokeHit[] = [];
    for (const hit of [first, ...others]) {
      const tees = core.teesOn(hit.segment);
      const length = Math.hypot(xy[4 * hit.segment + 2] - xy[4 * hit.segment], xy[4 * hit.segment + 3] - xy[4 * hit.segment + 1]);
      const bounds = [0, ...tees, 1];
      let own = false;
      for (let k = 1; k < bounds.length; k += 1) {
        const [low, high] = [bounds[k - 1], bounds[k]];
        if (!own && hit.t >= low && hit.t <= high) {
          own = true;
          if (hit !== first) out.push(hit);
          continue;
        }
        const margin = Math.min((2 * DRAWN_RUN_RULES.vertexSnapPt) / length, (high - low) / 2);
        const t = Math.min(high - margin, Math.max(low + margin, hit.t));
        const x = xy[4 * hit.segment] + t * (xy[4 * hit.segment + 2] - xy[4 * hit.segment]);
        const y = xy[4 * hit.segment + 1] + t * (xy[4 * hit.segment + 3] - xy[4 * hit.segment + 1]);
        const distance = Math.hypot(x - point.x, y - point.y);
        if (distance <= tolerance) out.push({ segment: hit.segment, t, x, y, distance });
      }
    }
    const rest = out.map((hit, order) => ({ hit, order })).sort((a, b) => a.hit.distance - b.hit.distance || a.order - b.order);
    return [first, ...rest.map(({ hit }) => hit)];
  };

  const candidates = (point: PlanPagePoint, tolerance: number): DrawnRun[] => {
    const rules = DRAWN_SELECTION_RULES.candidates;
    const runs: DrawnRun[] = [];
    const keys = new Set<string>();
    for (const hit of pieceHits(point, tolerance)) {
      if (runs.length >= rules.runs) break;
      const style = strokes.styleOf[hit.segment];
      const listed = runs.some((run) => run.styleIndex === style && holdsSegment(run.segments, hit.segment) &&
        placeOnPolyline(run.points, hit).distance <= ON_RUN_PT);
      if (listed) continue;
      const run = core.runFrom(hit);
      const key = runKey(run);
      if (keys.has(key)) continue;
      keys.add(key);
      runs.push(run);
    }
    return runs;
  };

  return {
    snap: (point: PlanPagePoint, tolerance: number, options: { styleIndex?: number } = {}) => snapOnRun(point, tolerance, options.styleIndex)?.snap ?? null,
    snapOnRun,
    candidates,
  };
}
