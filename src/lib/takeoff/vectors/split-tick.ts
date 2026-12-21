import {
  PDF_PATH_GRID_STEPS_PER_POINT, type Segment, type SegmentGrid, orientation, orientationGap, segmentLength,
} from "@/lib/takeoff/vectors/geometry";

// A CAD exporter may stroke each half of a slash separately, starting at its intersection
// with the dimension. A single abutting stroke (including a frame corner) is never a tick.
const JOIN = 2 / PDF_PATH_GRID_STEPS_PER_POINT;
const ANGLE = Math.PI / 180;
type Half = { id: number; t: number; angle: number; length: number; side: number };
export type SplitTick = { id: number; partner: number; t: number; angle: number; length: number };

/** Recover a single symmetric slash. Ambiguous intersections and dense hatches stay unmeasured. */
export function splitTick(line: Segment, end: 0 | 1, height: number, index: SegmentGrid, ids: readonly number[]) {
  const span = segmentLength(line);
  const x = (line.x1 - line.x0) / span, y = (line.y1 - line.y0) / span;
  const angle = orientation(line);
  const halves: Half[] = [];
  let tick: SplitTick | undefined;
  for (const id of ids) {
    const s = index.at(id);
    const length = segmentLength(s);
    if (length < height / 3 || length > 3 * height) continue;
    const direction = orientation(s);
    if (Math.abs(orientationGap(angle, direction) - Math.PI / 4) > ANGLE) continue;
    const d0 = (s.y0 - line.y0) * x - (s.x0 - line.x0) * y;
    const d1 = (s.y1 - line.y0) * x - (s.x1 - line.x0) * y;
    const start = Math.abs(d0) <= JOIN;
    if (!start && Math.abs(d1) > JOIN) continue;
    const px = (start ? s.x0 : s.x1) - line.x0, py = (start ? s.y0 : s.y1) - line.y0;
    const t = (px * x + py * y) / span;
    if (t < (end ? 0.85 : -0.02) || t > (end ? 1.02 : 0.15)) continue;
    const side = start ? d1 : d0;
    for (const half of halves) {
      if (side * half.side >= 0 || Math.abs(half.t - t) * span > JOIN
        || Math.abs(half.length - length) > JOIN || orientationGap(half.angle, direction) > ANGLE) continue;
      if (tick) return; // More than one possible pair, even at the same junction.
      // Average orientations modulo π to stay symmetric when a slash straddles the angle boundary.
      const offset = Math.abs(direction - half.angle) > Math.PI / 2 ? Math.PI : 0;
      const common = ((direction + half.angle + offset) / 2) % Math.PI;
      tick = { id, partner: half.id, t: (t + half.t) / 2, angle: common, length: (length + half.length) / 2 };
    }
    if (halves.length >= 24) return;
    halves.push({ id, t, angle: direction, length, side });
  }
  return tick;
}

export function pairedSlashes(first: SplitTick, last: SplitTick) {
  return orientationGap(first.angle, last.angle) <= ANGLE && Math.abs(first.length - last.length) <= JOIN;
}
