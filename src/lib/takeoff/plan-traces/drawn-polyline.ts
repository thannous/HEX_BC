import type { PlanPagePoint } from "@/lib/takeoff/plan-traces/geometry";

/**
 * Plain geometry on the polylines the selection tools hand back (drawn-selection.ts): where a point falls along one,
 * and the stretch between two places of it. Page points throughout.
 */

/** Where a point falls on a polyline: its distance along it from the first point, the foot, and how far off it is. */
export type PolylinePlace = { at: number; point: PlanPagePoint; distance: number };

export function placeOnPolyline(points: readonly PlanPagePoint[], point: PlanPagePoint): PolylinePlace {
  if (points.length === 0) return { at: 0, point, distance: Infinity };
  let best: PolylinePlace = { at: 0, point: points[0], distance: Math.hypot(point.x - points[0].x, point.y - points[0].y) };
  let walked = 0;
  for (let k = 1; k < points.length; k += 1) {
    const a = points[k - 1], b = points[k];
    const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy, length = Math.sqrt(length2);
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2));
    const foot = { x: a.x + t * dx, y: a.y + t * dy };
    const distance = Math.hypot(point.x - foot.x, point.y - foot.y);
    if (distance < best.distance - 1e-9) best = { at: walked + t * length, point: foot, distance };
    walked += length;
  }
  return best;
}

/** The point at a distance along a polyline (held to its ends). */
export function pointAlong(points: readonly PlanPagePoint[], at: number): PlanPagePoint {
  let walked = 0;
  for (let k = 1; k < points.length; k += 1) {
    const a = points[k - 1], b = points[k];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (walked + length >= at && length > 0) {
      const t = Math.max(0, Math.min(1, (at - walked) / length));
      return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
    }
    walked += length;
  }
  return points[at <= 0 ? 0 : points.length - 1];
}

/** The stretch of a polyline from one distance along it to another, walked in that order (backwards when from > to). */
export function slicePolyline(points: readonly PlanPagePoint[], from: number, to: number): PlanPagePoint[] {
  if (from > to) return slicePolyline(points, to, from).reverse();
  const out: PlanPagePoint[] = [pointAlong(points, from)];
  let walked = 0;
  for (let k = 1; k < points.length - 1; k += 1) {
    walked += Math.hypot(points[k].x - points[k - 1].x, points[k].y - points[k - 1].y);
    if (walked > from + 1e-9 && walked < to - 1e-9) out.push(points[k]);
  }
  out.push(pointAlong(points, to));
  return out;
}

/** How much a polyline turns at a vertex, in degrees: 0 straight on, 180 doubling back. */
export function turnDegrees(before: PlanPagePoint, at: PlanPagePoint, after: PlanPagePoint): number {
  const ax = at.x - before.x, ay = at.y - before.y, bx = after.x - at.x, by = after.y - at.y;
  if ((ax === 0 && ay === 0) || (bx === 0 && by === 0)) return 0;
  return Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) * (180 / Math.PI);
}

/** Polylines joined end to end; a joint repeated is laid once, a joint a little apart (across a tee) is kept. */
export function joinPolylines(pieces: ReadonlyArray<readonly PlanPagePoint[]>): PlanPagePoint[] {
  const out: PlanPagePoint[] = [];
  for (const piece of pieces) {
    for (const point of piece) {
      const last = out[out.length - 1];
      if (!last || Math.hypot(point.x - last.x, point.y - last.y) > 1e-6) out.push(point);
    }
  }
  return out;
}
