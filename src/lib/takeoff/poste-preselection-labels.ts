import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { Box, Point } from "@/lib/takeoff/vectors/geometry";

/**
 * Where « Postes compatibles » (poste-preselection.ts) reads its clue: the pipe labels of the page (vectors/labels.ts
 * readLabelBlocks, a label being a block naming a network or a size) printed beside what the member pointed, in page
 * points (y down), as the hand measures' strokes are.
 *
 * - Along a run: every label whose glyphs come within three of its line heights (and 6 pt) of the run. A label carried
 *   by a long leader line, away from its run, is not read here (the vector reading's callouts are not).
 * - At a tap: the label under it, or the nearest within one and a half line heights.
 * - One annotation printed in several blocks (« 20/22 » over « EF », the pipe label's reader starting a block at each
 *   network): blocks of one line height within one line height of each other (annotationsOf). Its blocks complete each
 *   other (poste-preselection.ts annotationClue); labels of two annotations must agree.
 */

type Labelled = Pick<LabelBlock, "box" | "height" | "text">;

function pointToBox(point: Point, box: Box) {
  const dx = Math.max(box.x0 - point.x, 0, point.x - box.x1);
  const dy = Math.max(box.y0 - point.y, 0, point.y - box.y1);
  return Math.hypot(dx, dy);
}

function pointToSegment(point: Point, from: Point, to: Point) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const length = dx * dx + dy * dy;
  const t = length > 0 ? Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length)) : 0;
  return Math.hypot(point.x - (from.x + t * dx), point.y - (from.y + t * dy));
}

function crosses(from: Point, to: Point, box: Box) {
  // Liang–Barsky: the segment meets the box.
  let t0 = 0, t1 = 1;
  const dx = to.x - from.x, dy = to.y - from.y;
  for (const [p, q] of [[-dx, from.x - box.x0], [dx, box.x1 - from.x], [-dy, from.y - box.y0], [dy, box.y1 - from.y]] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return false;
  }
  return true;
}

/** The distance between a segment and a box, 0 when they meet. */
export function segmentToBox(from: Point, to: Point, box: Box) {
  if (crosses(from, to, box)) return 0;
  const corners: Point[] = [{ x: box.x0, y: box.y0 }, { x: box.x1, y: box.y0 }, { x: box.x0, y: box.y1 }, { x: box.x1, y: box.y1 }];
  return Math.min(pointToBox(from, box), pointToBox(to, box), ...corners.map((corner) => pointToSegment(corner, from, to)));
}

const reachOf = (label: Labelled) => 3 * label.height + 6;

/** Two blocks of one annotation: line heights within 30 %, their glyphs within one line height (stacked or side by side). */
function oneAnnotation(left: Labelled, right: Labelled) {
  const height = Math.min(left.height, right.height);
  if (Math.max(left.height, right.height) > 1.3 * height) return false;
  const dx = Math.max(left.box.x0 - right.box.x1, right.box.x0 - left.box.x1, 0);
  const dy = Math.max(left.box.y0 - right.box.y1, right.box.y0 - left.box.y1, 0);
  return Math.hypot(dx, dy) <= height;
}

/**
 * The annotations of labels: those printed as one (oneAnnotation), joined transitively, each in the labels' order, in
 * the order of their first label.
 */
export function annotationsOf<T extends Labelled>(labels: readonly T[]): Array<[T, ...T[]]> {
  const parent = labels.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index]!)));
  for (let a = 0; a < labels.length; a += 1) {
    for (let b = a + 1; b < labels.length; b += 1) if (oneAnnotation(labels[a]!, labels[b]!)) parent[find(b)] = find(a);
  }
  const groups = new Map<number, T[]>();
  labels.forEach((label, index) => groups.set(find(index), [...(groups.get(find(index)) ?? []), label]));
  return [...groups.values()] as Array<[T, ...T[]]>;
}

/** The annotation a label is part of, among labels (it among them or not): it first. */
export function annotationAround<T extends Labelled>(labels: readonly T[], label: T): [T, ...T[]] {
  const found: [T, ...T[]] = [label];
  for (let index = 0; index < found.length; index += 1) {
    for (const other of labels) if (!found.includes(other) && oneAnnotation(found[index]!, other)) found.push(other);
  }
  return found;
}

/** The labels printed along polylines (page points), nearest first. */
export function labelsAlong<T extends Labelled>(labels: readonly T[], polylines: ReadonlyArray<readonly Point[]>): T[] {
  const near: Array<{ label: T; distance: number }> = [];
  for (const label of labels) {
    const reach = reachOf(label);
    const grown = { x0: label.box.x0 - reach, y0: label.box.y0 - reach, x1: label.box.x1 + reach, y1: label.box.y1 + reach };
    let best = Infinity;
    for (const points of polylines) {
      for (let index = 1; index < points.length && best > 0; index += 1) {
        const from = points[index - 1]!, to = points[index]!;
        // A segment wholly outside the grown box is out of reach.
        if (Math.max(from.x, to.x) < grown.x0 || Math.min(from.x, to.x) > grown.x1 || Math.max(from.y, to.y) < grown.y0
          || Math.min(from.y, to.y) > grown.y1) continue;
        best = Math.min(best, segmentToBox(from, to, label.box));
      }
    }
    if (best <= reach) near.push({ label, distance: best });
  }
  return near.sort((left, right) => left.distance - right.distance).map(({ label }) => label);
}

/** The label under a tap (page points), else the nearest within one and a half of its line heights; null when none. */
export function labelAt<T extends Labelled>(labels: readonly T[], point: Point): T | null {
  let found: { label: T; distance: number } | null = null;
  for (const label of labels) {
    const distance = pointToBox(point, label.box);
    if (distance <= 1.5 * label.height && (!found || distance < found.distance)) found = { label, distance };
  }
  return found?.label ?? null;
}

/** The point of polylines nearest to a point (all in one space): a run selected again from there is that run. */
export function nearestOnPolylines(polylines: ReadonlyArray<readonly Point[]>, point: Point): Point {
  let best = { point, distance: Infinity };
  for (const points of polylines) {
    for (let index = 0; index < points.length; index += 1) {
      const from = points[index]!, to = points[index + 1] ?? from;
      const dx = to.x - from.x, dy = to.y - from.y;
      const length = dx * dx + dy * dy;
      const t = length > 0 ? Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length)) : 0;
      const on = { x: from.x + t * dx, y: from.y + t * dy };
      const distance = Math.hypot(point.x - on.x, point.y - on.y);
      if (distance < best.distance) best = { point: on, distance };
    }
  }
  return best.point;
}

/** The point at this fraction of the polylines' whole length (0.5: halfway), their first point when they have no length. */
export function pointAlongPolylines(polylines: ReadonlyArray<readonly Point[]>, fraction: number): Point | null {
  const segments = polylines.flatMap((points) => points.slice(1).map((to, index) => ({ from: points[index]!, to })));
  const total = segments.reduce((sum, { from, to }) => sum + Math.hypot(to.x - from.x, to.y - from.y), 0);
  if (!(total > 0)) return polylines.find((points) => points.length > 0)?.[0] ?? null;
  let left = total * fraction;
  for (const { from, to } of segments) {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    if (length >= left && length > 0) return { x: from.x + (to.x - from.x) * left / length, y: from.y + (to.y - from.y) * left / length };
    left -= length;
  }
  return segments.at(-1)!.to;
}

/**
 * A point inside the polylines, away from `avoid` (where several runs met under the tap: a junction or a crossing, which
 * may lie halfway along them): of the points at a quarter, half and three quarters of their length, the farthest from it.
 * Selected again there, the run is the one under that point, not the first of those that met.
 */
export function interiorAwayFrom(polylines: ReadonlyArray<readonly Point[]>, avoid: Point): Point | null {
  const points = [0.25, 0.5, 0.75].map((fraction) => pointAlongPolylines(polylines, fraction)).filter((point): point is Point => point !== null);
  return points.reduce<Point | null>((best, point) => !best
    || Math.hypot(point.x - avoid.x, point.y - avoid.y) > Math.hypot(best.x - avoid.x, best.y - avoid.y) + 1e-9 ? point : best, null);
}
