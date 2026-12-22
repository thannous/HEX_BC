import type { Point } from "@/lib/takeoff/vectors/geometry";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import type { Strokes } from "@/lib/takeoff/vectors/tubes/rails";

// A tube seen from its end, a riser or a drop, is a circle of its outer diameter in the pen of its network. CAD exports
// flatten it into one closed polyline or into two or four arcs.

export type Ring = Point & { pen: number; diameter: number };

/** A circle of a few tenths of a millimetre on paper is two half turns of three points each. */
const ARC_POINTS = 3;
const COARSE_DIAMETER_PT = 3;
const FULL_TURN = (300 * Math.PI) / 180;

/** Centre of the circle through three points, null when they are aligned. */
function circleThrough(ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  const px = bx - ax, py = by - ay, qx = cx - ax, qy = cy - ay;
  const cross = 2 * (px * qy - py * qx);
  if (Math.abs(cross) < 1e-3) return null;
  const p = px * px + py * py, q = qx * qx + qy * qy;
  const x = (qy * p - py * q) / cross, y = (px * q - qx * p) / cross;
  return { x: ax + x, y: ay + y, radius: Math.hypot(x, y) };
}

export function readRings(model: PageModel, strokes: Strokes, maxDiameter: number): Ring[] {
  const { points, paths } = model.extraction;
  const arcs = new Map<string, Array<Ring & { turn: number }>>();
  paths.forEach((path, id) => {
    const first = model.pathSegment[id];
    if (path.count < ARC_POINTS || first < 0) return;
    const pen = strokes.penOf[first];
    if (pen < 0) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = path.start; i < path.start + path.count; i += 1) {
      x0 = Math.min(x0, points[2 * i]); x1 = Math.max(x1, points[2 * i]);
      y0 = Math.min(y0, points[2 * i + 1]); y1 = Math.max(y1, points[2 * i + 1]);
      if (x1 - x0 > maxDiameter + 1 || y1 - y0 > maxDiameter + 1) return;
    }
    const at = (share: number) => 2 * (path.start + Math.floor((path.count - 1) * share));
    const [a, b, c] = path.count === ARC_POINTS ? [at(0), at(0.5), at(1)] : [at(0), at(1 / 3), at(2 / 3)];
    const circle = circleThrough(points[a], points[a + 1], points[b], points[b + 1], points[c], points[c + 1]);
    if (!circle || 2 * circle.radius > (path.count === ARC_POINTS ? COARSE_DIAMETER_PT : maxDiameter)) return;
    const slack = 0.03 + 0.02 * circle.radius;
    let turn = 0;
    for (let i = path.start; i < path.start + path.count; i += 1) {
      const dx = points[2 * i] - circle.x, dy = points[2 * i + 1] - circle.y;
      if (Math.abs(Math.hypot(dx, dy) - circle.radius) > slack) return;
      if (i === path.start) continue;
      const ex = points[2 * i - 2] - circle.x, ey = points[2 * i - 1] - circle.y;
      turn += Math.abs(Math.atan2(ex * dy - ey * dx, ex * dx + ey * dy));
    }
    const key = `${pen}:${Math.round(circle.x)}:${Math.round(circle.y)}`;
    const arc = { x: circle.x, y: circle.y, pen, diameter: 2 * circle.radius, turn };
    const list = arcs.get(key);
    if (list) list.push(arc);
    else arcs.set(key, [arc]);
  });
  // The arcs of one circle: gathered around the same centre, at the same radius.
  const rings: Ring[] = [];
  const used = new Set<Ring>();
  for (const [key, list] of arcs) for (const arc of list) {
    if (used.has(arc)) continue;
    const [pen, cx, cy] = key.split(":").map(Number);
    let turn = 0;
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) for (const other of arcs.get(`${pen}:${cx + dx}:${cy + dy}`) ?? []) {
      if (used.has(other) || Math.abs(other.diameter - arc.diameter) > 0.06 + 0.03 * arc.diameter
        || Math.hypot(other.x - arc.x, other.y - arc.y) > 0.06 + 0.03 * arc.diameter) continue;
      turn += other.turn;
      used.add(other);
    }
    if (turn >= FULL_TURN) rings.push({ x: arc.x, y: arc.y, pen: arc.pen, diameter: arc.diameter });
  }
  return rings;
}
