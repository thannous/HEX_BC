// Page-space geometry of the vector reading (TI-662). Page space is in sheet
// points (1/72 in, userUnit applied), y down. A real length is the sheet length
// in millimetres times the scale denominator.

export type Point = { x: number; y: number };
export type Box = { x0: number; y0: number; x1: number; y1: number };
export type Segment = { x0: number; y0: number; x1: number; y1: number };

export const MM_PER_POINT = 25.4 / 72;
export const PT_PER_MM = 72 / 25.4;
/** The extraction keeps paper coordinates to the hundredth of a point. */
export const PDF_PATH_GRID_STEPS_PER_POINT = 100;

/** Metres on site for a sheet length in points at 1/denominator. */
export function pointsToMetres(points: number, denominator: number) {
  return (points * MM_PER_POINT * denominator) / 1000;
}

/** Page metres at the precision of persisted vector geometry. */
export function pointsToGeometryMetres(points: number, denominator: number) {
  return Math.round(pointsToMetres(points, denominator) * 10_000) / 10_000;
}

/** Square metres on site for a sheet area in square points at 1/denominator. */
export function squarePointsToSquareMetres(area: number, denominator: number) {
  const metresPerPoint = (MM_PER_POINT * denominator) / 1000;
  return area * metresPerPoint * metresPerPoint;
}

export function segmentLength(segment: Segment) {
  return Math.hypot(segment.x1 - segment.x0, segment.y1 - segment.y0);
}

/** points[start .. start + count) (x, y pairs) as objects. */
export function pathPoints(points: ArrayLike<number>, start: number, count: number) {
  return Array.from({ length: count }, (_, k): Point => ({ x: points[2 * (start + k)], y: points[2 * (start + k) + 1] }));
}

/** Polyline length of points[start .. start + count) (x, y pairs). */
export function polylineLength(points: ArrayLike<number>, start: number, count: number) {
  let length = 0;
  for (let index = start + 1; index < start + count; index += 1) {
    length += Math.hypot(points[2 * index] - points[2 * index - 2], points[2 * index + 1] - points[2 * index - 1]);
  }
  return length;
}

/** Shoelace area of a closed ring points[start .. start + count) (the closing point may repeat the first). */
export function ringArea(points: ArrayLike<number>, start: number, count: number) {
  let twice = 0;
  for (let index = start; index < start + count; index += 1) {
    const next = index + 1 < start + count ? index + 1 : start;
    twice += points[2 * index] * points[2 * next + 1] - points[2 * next] * points[2 * index + 1];
  }
  return Math.abs(twice) / 2;
}

/** A subpath whose last point lies within this distance of its first is a ring, closePath (h, s) or not (CAD exports round). */
export const RING_CLOSURE_PT = 0.5;

/** Whether points[start .. start + count) ends where it began (within RING_CLOSURE_PT): drawn back to its start, stroked without closePath. */
export function returnsToStart(points: ArrayLike<number>, start: number, count: number) {
  const last = start + count - 1;
  return Math.hypot(points[2 * last] - points[2 * start], points[2 * last + 1] - points[2 * start + 1]) < RING_CLOSURE_PT;
}

export function pointInRing(point: Point, points: ArrayLike<number>, start: number, count: number) {
  let inside = false;
  for (let index = start, previous = start + count - 1; index < start + count; previous = index, index += 1) {
    const xi = points[2 * index], yi = points[2 * index + 1], xj = points[2 * previous], yj = points[2 * previous + 1];
    if ((yi > point.y) !== (yj > point.y) && point.x < ((xj - xi) * (point.y - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
  }
  return inside;
}

export function distanceToSegment(point: Point, segment: Segment) {
  const dx = segment.x1 - segment.x0, dy = segment.y1 - segment.y0;
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - segment.x0) * dx + (point.y - segment.y0) * dy) / length2));
  return Math.hypot(point.x - (segment.x0 + t * dx), point.y - (segment.y0 + t * dy));
}

export function emptyBox(): Box {
  return { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
}

export function extendBox(box: Box, x: number, y: number) {
  if (x < box.x0) box.x0 = x;
  if (y < box.y0) box.y0 = y;
  if (x > box.x1) box.x1 = x;
  if (y > box.y1) box.y1 = y;
}

export function pointsBox(points: readonly Point[]): Box {
  const box = emptyBox();
  for (const { x, y } of points) extendBox(box, x, y);
  return box;
}

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export const boxCentre = (box: Box): Point => ({ x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 });

export function boxContains(box: Box, point: Point, margin = 0) {
  return point.x >= box.x0 - margin && point.x <= box.x1 + margin && point.y >= box.y0 - margin && point.y <= box.y1 + margin;
}

/** Whether a segment runs from the inside of a box to its outside, more than `margin` past its edge on both sides. */
export function leavesBox({ x0, y0, x1, y1 }: Segment, box: Box, margin: number) {
  const a = { x: x0, y: y0 }, b = { x: x1, y: y1 };
  return (boxContains(box, a, -margin) && !boxContains(box, b, margin)) || (boxContains(box, b, -margin) && !boxContains(box, a, margin));
}

/** Whether `inner` lies inside `outer` grown by `margin` on every side. */
export function boxWithin(inner: Box, outer: Box, margin = 0) {
  return inner.x0 >= outer.x0 - margin && inner.y0 >= outer.y0 - margin && inner.x1 <= outer.x1 + margin && inner.y1 <= outer.y1 + margin;
}

export function boxesOverlap(left: Box, right: Box, margin = 0) {
  return left.x0 - margin <= right.x1 && right.x0 - margin <= left.x1 && left.y0 - margin <= right.y1 && right.y0 - margin <= left.y1;
}

export function boxArea(box: Box) {
  return Math.max(0, box.x1 - box.x0) * Math.max(0, box.y1 - box.y0);
}

/** Whether the segment from (px, py) to (qx, qy) enters the open box x0 < x < x1, y0 < y < y1 (Liang-Barsky). */
export function segmentEntersBox(px: number, py: number, qx: number, qy: number, box: Box) {
  if (box.x1 <= box.x0 || box.y1 <= box.y0) return false;
  let t0 = 0, t1 = 1;
  const dx = qx - px, dy = qy - py;
  for (const [p, q] of [[-dx, px - box.x0], [dx, box.x1 - px], [-dy, py - box.y0], [dy, box.y1 - py]]) {
    if (p === 0) {
      if (q <= 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      t0 = Math.max(t0, r);
    } else {
      if (r < t0) return false;
      t1 = Math.min(t1, r);
    }
  }
  return t0 < t1;
}

export function pointScaleZone(frames: readonly Box[], point: Point) {
  return 1 + frames.findIndex(frame => boxContains(frame, point));
}

/** The main view is zone zero. Entering a detail between two exterior endpoints also crosses its boundary. */
export function segmentScaleZone(frames: readonly Box[], line: Segment) {
  const start = pointScaleZone(frames, { x: line.x0, y: line.y0 });
  if (start !== pointScaleZone(frames, { x: line.x1, y: line.y1 })) return -1;
  if (start === 0 && frames.some(box => segmentEntersBox(line.x0, line.y0, line.x1, line.y1, box))) return -1;
  return start;
}

/**
 * Uniform grid over segments for proximity queries (cotes, labels, legend, network runs): a segment is listed in
 * every cell its box touches. A long oblique segment, whose box would hold more than SEGMENT_INDEX_BOX_CELLS cells
 * (a pipe on the diagonal of an A0 sheet), is listed in the cells it crosses instead; one crossing more than
 * SEGMENT_INDEX_CROSSED_CELLS (far off any sheet) is returned by every query. No finite segment is left out.
 */
export const SEGMENT_INDEX_BOX_CELLS = 4096;
export const SEGMENT_INDEX_CROSSED_CELLS = 65_536;

export abstract class SegmentGrid {
  readonly length: number;
  abstract at(id: number): Segment;
  readonly cell: number;
  private readonly cells = new Map<number, number[]>();
  private readonly everywhere: number[] = [];
  private visited?: Uint8Array;

  protected constructor(length: number, visit: (emit: (segment: Segment, id: number) => void) => void, cell = 24) {
    this.length = length;
    this.cell = cell;
    const add = (cx: number, cy: number, id: number) => {
      const key = SegmentGrid.key(cx, cy);
      const list = this.cells.get(key);
      if (list) list.push(id);
      else this.cells.set(key, [id]);
    };
    visit((segment, id) => {
      const { x0, y0, x1, y1 } = segment;
      if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) return;
      const [cx0, cx1] = [Math.floor(Math.min(x0, x1) / cell), Math.floor(Math.max(x0, x1) / cell)];
      const [cy0, cy1] = [Math.floor(Math.min(y0, y1) / cell), Math.floor(Math.max(y0, y1) / cell)];
      if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) <= SEGMENT_INDEX_BOX_CELLS) {
        for (let cx = cx0; cx <= cx1; cx += 1) for (let cy = cy0; cy <= cy1; cy += 1) add(cx, cy, id);
        return;
      }
      if (cx1 - cx0 + cy1 - cy0 + 2 > SEGMENT_INDEX_CROSSED_CELLS) {
        this.everywhere.push(id);
        return;
      }
      // The cells it crosses: in each column, the rows between the segment's heights at the column's edges.
      const dx = x1 - x0;
      for (let cx = cx0; cx <= cx1; cx += 1) {
        const left = Math.max(Math.min(x0, x1), cx * cell), right = Math.min(Math.max(x0, x1), (cx + 1) * cell);
        const ya = dx === 0 ? y0 : y0 + ((left - x0) / dx) * (y1 - y0);
        const yb = dx === 0 ? y1 : y0 + ((right - x0) / dx) * (y1 - y0);
        for (let cy = Math.floor(Math.min(ya, yb) / cell); cy <= Math.floor(Math.max(ya, yb) / cell); cy += 1) add(cx, cy, id);
      }
    });
  }

  /** One key per cell for |cx|, |cy| < 2^20 (24 pt cells: far beyond any sheet). */
  private static key(cx: number, cy: number) {
    return cy * 2097152 + cx;
  }

  /** Ids of the segments whose cells meet the box around point within radius (each once). */
  near(point: Point, radius: number): number[] {
    // Each id is either unbounded or in grid cells. Mark only cell hits,
    // preserving the first encounter order used to break geometric ties.
    const left = Math.floor((point.x - radius) / this.cell), right = Math.floor((point.x + radius) / this.cell);
    const top = Math.floor((point.y - radius) / this.cell), bottom = Math.floor((point.y + radius) / this.cell);
    // Each segment appears at most once per cell, in insertion order.
    if (left === right && top === bottom) return this.everywhere.concat(this.cells.get(SegmentGrid.key(left, top)) ?? []);
    const found = this.everywhere.slice();
    const seen = this.visited ??= new Uint8Array(this.length);
    for (let cx = left; cx <= right; cx += 1) {
      for (let cy = top; cy <= bottom; cy += 1) {
        const ids = this.cells.get(SegmentGrid.key(cx, cy));
        if (!ids) continue;
        for (const id of ids) {
          if (seen[id]) continue;
          seen[id] = 1;
          found.push(id);
        }
      }
    }
    for (const id of found) seen[id] = 0;
    return found;
  }

  /** Ids of the segments whose cells meet the strip `reach` wide on each side of a line (each once): a long line reads its own surroundings, not a disc as wide as it is long. */
  along({ x0, y0, x1, y1 }: Segment, reach: number): number[] {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / this.cell));
    const found: number[] = [], seen = new Set<number>();
    for (let step = 0; step < steps; step += 1) {
      const t = (step + 0.5) / steps, half = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / steps / 2;
      for (const id of this.near({ x: x0 + t * (x1 - x0), y: y0 + t * (y1 - y0) }, reach + half)) {
        if (seen.has(id)) continue;
        seen.add(id);
        found.push(id);
      }
    }
    return found;
  }
}

export class SegmentIndex extends SegmentGrid {
  readonly segments: readonly Segment[];

  // `width` is kept for callers; cells also hold coordinates outside the page.
  constructor(segments: readonly Segment[], width: number, cell = 24, include?: (id: number) => boolean) {
    super(segments.length, emit => {
      // Filtering preserves source ids without allocating a placeholder for every excluded stroke.
      if (include) segments.forEach((segment, id) => { if (include(id)) emit(segment, id); });
      else segments.forEach(emit);
    }, cell);
    void width;
    this.segments = segments;
  }

  at(id: number) {
    return this.segments[id];
  }
}

/** Direction of a segment folded to [0, π). */
export function orientation(segment: Segment) {
  const angle = Math.atan2(segment.y1 - segment.y0, segment.x1 - segment.x0);
  return angle < 0 ? angle + Math.PI : angle >= Math.PI ? angle - Math.PI : angle;
}

/** The direction of a text (radians) as a line's, in [0, π): what orientationGap compares with a stroke's. */
export const foldedAngle = (angle: number) => ((angle % Math.PI) + Math.PI) % Math.PI;

/** Smallest difference between two directions (radians), across ±π: 3.1416 and −3.1364 are 0.0052 apart. */
export function angleGap(left: number, right: number) {
  return Math.abs(Math.atan2(Math.sin(left - right), Math.cos(left - right)));
}

/** Smallest difference between two orientations in [0, π). */
export function orientationGap(left: number, right: number) {
  const gap = Math.abs(left - right) % Math.PI;
  return Math.min(gap, Math.PI - gap);
}

/**
 * The frame of a text whose baseline runs at `angle` (radians, page space, y down): the baseline runs along
 * (cos, sin) in its reading direction and the glyphs rise along (sin, −cos). `along` and `up` project a page
 * point, or an offset, on them; read so, a page turned by /Rotate reads as drawn. At angle 0 they are exactly
 * x and −y, so a horizontal text reads as before.
 */
export function textFrame(angle: number) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return { cos, sin, along: (x: number, y: number) => x * cos + y * sin, up: (x: number, y: number) => x * sin - y * cos };
}

/** The centre of a text box: x, y is the baseline start; the glyph box rises perpendicular to the baseline. */
export function textCentre(text: { x: number; y: number; angle: number; width: number; height: number }): Point {
  const c = Math.cos(text.angle), s = Math.sin(text.angle);
  return { x: text.x + (c * text.width) / 2 + (s * text.height) / 2, y: text.y + (s * text.width) / 2 - (c * text.height) / 2 };
}

/**
 * Orientations in [0, π) sorted from the largest circular gap: a horizontal line
 * drawn one way is at 0+, the other way at π−; both must fall in one class.
 */
export function circularOrder<T extends { theta: number }>(items: T[]): T[] {
  const sorted = [...items].sort((left, right) => left.theta - right.theta);
  if (sorted.length < 2) return sorted;
  let start = 0;
  let largest = sorted[0].theta + Math.PI - sorted[sorted.length - 1].theta;
  for (let index = 1; index < sorted.length; index += 1) {
    const gap = sorted[index].theta - sorted[index - 1].theta;
    if (gap > largest) {
      largest = gap;
      start = index;
    }
  }
  return [...sorted.slice(start), ...sorted.slice(0, start).map((item) => ({ ...item, theta: item.theta + Math.PI }))];
}

/** Axes joined at an endpoint, including a branch ending on the body of another run. */
export function axisNeighbours(index: SegmentIndex, tolerance: number, widthOf: (id: number) => number = () => 0,
  cutEnds?: readonly number[]) {
  const neighbours = index.segments.map(() => [] as number[]);
  index.segments.forEach((segment, id) => {
    const width = widthOf(id);
    for (const [side, end] of [{ x: segment.x0, y: segment.y0 }, { x: segment.x1, y: segment.y1 }].entries()) {
      for (const other of index.near(end, tolerance + Math.max(width, 1))) {
        if (other === id || neighbours[id].includes(other)) continue;
        const reach = tolerance + Math.max(width, widthOf(other)) / 2;
        const line = index.segments[other];
        // Restrict the weld at a clipped end alone. A tee can still reach
        // the visible face of the pipe far from that cut.
        const clipped = cutEnds && ((cutEnds[id] & (1 << side))
          || ((cutEnds[other] & 1) && Math.hypot(end.x - line.x0, end.y - line.y0) <= reach)
          || ((cutEnds[other] & 2) && Math.hypot(end.x - line.x1, end.y - line.y1) <= reach));
        if (distanceToSegment(end, line) <= (clipped ? 1e-6 : reach)) {
          neighbours[id].push(other);
          neighbours[other].push(id);
        }
      }
    }
  });
  return neighbours;
}
