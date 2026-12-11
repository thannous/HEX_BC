import type { PlanTracePoint, PlanTraceShape } from "@/lib/takeoff/plan-traces/contracts";
import { distanceToSegment, pointInRing } from "@/lib/takeoff/vectors/geometry";

/**
 * The conversions the two plan renderers need between the normalised visible page a tracé is kept in, the page's points
 * and the sheet the layer draws on — in one place, so that a tracé lands on the same spot of the plan
 * whatever renderer, zoom or rotation shows it — and the plain geometry of a tracé in page points.
 *
 * - normalised: [0, 1] on each axis of the visible page (after /Rotate), from its top-left corner (what is kept);
 * - page points: the visible page at scale 1 (1/72 in, UserUnit applied): pdf.js's viewport at scale 1, the vector
 *   reading's `size_pt`, a counted page's geometry width and height;
 * - sheet pixels: the page drawn at the screen's scale, from its top-left corner (what the layer draws in).
 */

/** The visible page at scale 1, in points. */
export type PlanPageSize = { width: number; height: number };
/** A sheet drawn at some scale: the page's size times the screen's scale, in CSS pixels. */
export type PlanSheetSize = { width: number; height: number };
export type PlanPagePoint = { x: number; y: number };

export function toPagePoint(point: PlanTracePoint, size: PlanPageSize): PlanPagePoint {
  return { x: point.x * size.width, y: point.y * size.height };
}

export function fromPagePoint(point: PlanPagePoint, size: PlanPageSize): PlanTracePoint {
  return { x: point.x / size.width, y: point.y / size.height };
}

/** A normalised coordinate held to the page: [0, 1]. */
export const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** A tracé's point on the sheet the layer draws on, in CSS pixels from its top-left corner. */
export function tracePointToSheet(point: PlanTracePoint, sheet: PlanSheetSize): PlanPagePoint {
  return { x: point.x * sheet.width, y: point.y * sheet.height };
}

/** Screen pixels per page point on a sheet. */
export const sheetScale = (sheet: PlanSheetSize, size: PlanPageSize) => (size.width > 0 ? sheet.width / size.width : 0);

/** A tolerance felt on the screen (a finger's width, a pen's) in page points at the current scale. */
export const screenToleranceInPoints = (pixels: number, scale: number) => (scale > 0 ? pixels / scale : Infinity);

// The geometry of a tracé, in page points.

export function lengthInPoints(points: readonly PlanTracePoint[], size: PlanPageSize) {
  let length = 0;
  for (let index = 1; index < points.length; index += 1) {
    length += Math.hypot((points[index].x - points[index - 1].x) * size.width, (points[index].y - points[index - 1].y) * size.height);
  }
  return length;
}

/** The perimeter of a closed outline, closing edge included. */
export function perimeterInPoints(points: readonly PlanTracePoint[], size: PlanPageSize) {
  return points.length < 2 ? 0 : lengthInPoints([...points, points[0]], size);
}

/** Twice the signed area of an outline (the shoelace sum), in normalised units. */
export function signedTwiceArea(points: readonly PlanTracePoint[]) {
  let twice = 0;
  for (let index = 0; index < points.length; index += 1) {
    const next = points[(index + 1) % points.length];
    twice += points[index].x * next.y - next.x * points[index].y;
  }
  return twice;
}

/** The area enclosed by an outline (closed implicitly), in square points. */
export function areaInSquarePoints(points: readonly PlanTracePoint[], size: PlanPageSize) {
  return (Math.abs(signedTwiceArea(points)) / 2) * size.width * size.height;
}

function orient(a: PlanTracePoint, b: PlanTracePoint, c: PlanTracePoint) {
  const value = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  return Math.abs(value) < 1e-15 ? 0 : Math.sign(value);
}

function onSegment(a: PlanTracePoint, b: PlanTracePoint, c: PlanTracePoint) {
  return Math.min(a.x, b.x) <= c.x && c.x <= Math.max(a.x, b.x) && Math.min(a.y, b.y) <= c.y && c.y <= Math.max(a.y, b.y);
}

/** Whether two segments meet, touching or overlapping included. */
function segmentsMeet(a: PlanTracePoint, b: PlanTracePoint, c: PlanTracePoint, d: PlanTracePoint) {
  const [o1, o2, o3, o4] = [orient(a, b, c), orient(a, b, d), orient(c, d, a), orient(c, d, b)];
  if (o1 !== o2 && o3 !== o4) return true;
  return (o1 === 0 && onSegment(a, b, c)) || (o2 === 0 && onSegment(a, b, d)) || (o3 === 0 && onSegment(c, d, a)) || (o4 === 0 && onSegment(c, d, b));
}

/** Test one edge against its predecessors, excluding the adjacent edges (also the first when closing). */
function crossesEarlier(points: readonly PlanTracePoint[], edge: number) {
  const closing = edge === points.length - 1;
  for (let i = closing ? 1 : 0; i < edge - 1; i += 1) {
    if (segmentsMeet(points[i], points[i + 1], points[edge], points[closing ? 0 : edge + 1])) return true;
  }
  return false;
}

function openPathCrosses(points: readonly PlanTracePoint[]) {
  for (let edge = 2; edge < points.length - 1; edge += 1) {
    if (crossesEarlier(points, edge)) return true;
  }
  return false;
}

/** Whether a closed outline crosses or touches itself. Crossing is preserved by any stretching of the page. */
export function outlineCrossesItself(points: readonly PlanTracePoint[]) {
  return openPathCrosses(points) || crossesEarlier(points, points.length - 1);
}

const hasArea = (points: readonly PlanTracePoint[]) => Math.abs(signedTwiceArea(points)) > 1e-12;

/** While aiming, only the edge to the tip and the closing edge change. Check the fixed open path once. */
export function surfaceWithTip(laid: readonly PlanTracePoint[]) {
  const crossed = openPathCrosses(laid);
  return (tip: PlanTracePoint | null) => {
    if (crossed || laid.length < 2) return null;
    if (!tip) return laid.length >= 3 && !crossesEarlier(laid, laid.length - 1) && hasArea(laid) ? [...laid] : null;
    const points = [...laid, tip];
    return crossesEarlier(points, laid.length - 1) || crossesEarlier(points, laid.length) || !hasArea(points) ? null : points;
  };
}

export const PLAN_TRACE_SHAPE_REFUSALS = {
  emptyLength: "Ce tracé ne mesure rien : tracez d’un point à un autre.",
  flatSurface: "Cette surface n’a pas d’aire : tracez un contour fermé autour d’elle.",
  crossingSurface: "Le contour de cette surface se croise : redessinez-le sans le recouper.",
} as const;

/** What makes a shape meaningless as drawn, in a sentence a person can act on; null when it holds. */
export function planTraceShapeProblem(shape: PlanTraceShape): string | null {
  if (shape.kind === "length") {
    const [first] = shape.points;
    return shape.points.every((point) => point.x === first.x && point.y === first.y) ? PLAN_TRACE_SHAPE_REFUSALS.emptyLength : null;
  }
  if (shape.kind === "surface") {
    // A crossing first: a bow tie's two lobes cancel out, it is no flat surface.
    if (outlineCrossesItself(shape.points)) return PLAN_TRACE_SHAPE_REFUSALS.crossingSurface;
    return hasArea(shape.points) ? null : PLAN_TRACE_SHAPE_REFUSALS.flatSurface;
  }
  return null;
}

/** Where a surface's value goes: its centre of area, on the page (normalised); the mean of its vertices when it has none. */
export function surfaceCentre(points: readonly PlanTracePoint[]): PlanTracePoint {
  const twice = signedTwiceArea(points);
  if (Math.abs(twice) < 1e-15) {
    return { x: points.reduce((sum, point) => sum + point.x, 0) / points.length, y: points.reduce((sum, point) => sum + point.y, 0) / points.length };
  }
  let x = 0, y = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index], b = points[(index + 1) % points.length];
    const cross = a.x * b.y - b.x * a.y;
    x += (a.x + b.x) * cross;
    y += (a.y + b.y) * cross;
  }
  return { x: x / (3 * twice), y: y / (3 * twice) };
}

/** The point halfway along a polyline and the direction it runs there (a unit vector in page space): where its value sits. */
export function halfwayAlong(points: readonly PlanTracePoint[], size: PlanPageSize): { point: PlanTracePoint; direction: PlanPagePoint } {
  const half = lengthInPoints(points, size) / 2;
  let walked = 0;
  for (let index = 1; index < points.length; index += 1) {
    const [a, b] = [toPagePoint(points[index - 1], size), toPagePoint(points[index], size)];
    const step = Math.hypot(b.x - a.x, b.y - a.y);
    if (step > 0 && walked + step >= half) {
      const t = (half - walked) / step;
      return { point: fromPagePoint({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }, size),
        direction: { x: (b.x - a.x) / step, y: (b.y - a.y) / step } };
    }
    walked += step;
  }
  return { point: points[0], direction: { x: 1, y: 0 } };
}

/** How far a point of the page (in points) is from a polyline of normalised points, its closing edge too when `closed`. */
export function distanceToPolyline(point: PlanPagePoint, points: readonly PlanTracePoint[], size: PlanPageSize, closed: boolean) {
  const page = points.map((entry) => toPagePoint(entry, size));
  if (page.length === 1) return Math.hypot(point.x - page[0].x, point.y - page[0].y);
  let best = Infinity;
  const edges = closed ? page.length : page.length - 1;
  for (let index = 0; index < edges; index += 1) {
    const a = page[index], b = page[(index + 1) % page.length];
    best = Math.min(best, distanceToSegment(point, { x0: a.x, y0: a.y, x1: b.x, y1: b.y }));
  }
  return best;
}

/** How far a point of the page (in points) is from a tracé: 0 inside a surface. */
export function distanceToPlanTrace(shape: PlanTraceShape, point: PlanPagePoint, size: PlanPageSize) {
  switch (shape.kind) {
    case "note": {
      const at = toPagePoint(shape.at, size);
      return Math.hypot(point.x - at.x, point.y - at.y);
    }
    case "surface": {
      const flat = shape.points.flatMap((entry) => [entry.x * size.width, entry.y * size.height]);
      return pointInRing(point, flat, 0, shape.points.length) ? 0 : distanceToPolyline(point, shape.points, size, true);
    }
    default:
      return distanceToPolyline(point, shape.points, size, false);
  }
}
