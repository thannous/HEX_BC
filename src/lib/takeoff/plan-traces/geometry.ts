import type { PlanTracePoint, PlanTraceShape } from "@/lib/takeoff/plan-traces/contracts";
import { screenPointToVisible, visiblePointToScreen, type PdfPageRotation, type PdfPageView } from "@/lib/takeoff/pdf-page-geometry";
import { distanceToSegment, pointInRing } from "@/lib/takeoff/vectors/geometry";

/**
 * The conversions the two plan renderers need between the screen, the normalised visible page a tracé is kept in, the
 * page's points and the sheet the layer draws on — in one place, so that a tracé lands on the same spot of the plan
 * whatever renderer, zoom or rotation shows it — and the plain geometry of a tracé in page points.
 *
 * - normalised: [0, 1] on each axis of the visible page (after /Rotate), from its top-left corner (what is kept);
 * - page points: the visible page at scale 1 (1/72 in, UserUnit applied): pdf.js's viewport at scale 1, the vector
 *   reading's `size_pt`, a counted page's geometry width and height;
 * - sheet pixels: the page drawn at the screen's scale, from its top-left corner (what the layer draws in);
 * - screen: the plan's frame, where pointer events land; the sheet sits in it at the view's pan (PdfPageView).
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

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * The point of the page under a point of the screen, held to the page's edge: a stroke that runs off the sheet follows
 * its edge rather than breaking (pdf-page-geometry's screenPointToVisible answers null outside, for a click).
 */
export function screenToTracePoint(point: PlanPagePoint, size: PlanPageSize, view: PdfPageView): PlanTracePoint | null {
  const width = size.width * view.scale;
  const height = size.height * view.scale;
  if (!(width > 0) || !(height > 0)) return null;
  return { x: clamp01((point.x - view.offset.x) / width), y: clamp01((point.y - view.offset.y) / height) };
}

/** Whether a point of the screen falls on the page itself (a stroke starts only there). */
export function screenPointOnPage(point: PlanPagePoint, size: PlanPageSize, view: PdfPageView) {
  return screenPointToVisible(point, size, view) !== null;
}

export const tracePointToScreen = (point: PlanTracePoint, size: PlanPageSize, view: PdfPageView) => visiblePointToScreen(point, size, view);

/** A tracé's point on the sheet the layer draws on, in CSS pixels from its top-left corner. */
export function tracePointToSheet(point: PlanTracePoint, sheet: PlanSheetSize): PlanPagePoint {
  return { x: point.x * sheet.width, y: point.y * sheet.height };
}

/** Screen pixels per page point on a sheet. */
export const sheetScale = (sheet: PlanSheetSize, size: PlanPageSize) => (size.width > 0 ? sheet.width / size.width : 0);

/** A tolerance felt on the screen (a finger's width, a pen's) in page points at the current scale. */
export const screenToleranceInPoints = (pixels: number, scale: number) => (scale > 0 ? pixels / scale : Infinity);

/**
 * The same place of the page after turning the visible page by quarter turns clockwise: what a renderer that showed the
 * page under another rotation would need (pdfPointToVisible turns the unrotated page the same way).
 */
export function turnTracePoint(point: PlanTracePoint, quarterTurns: number): PlanTracePoint {
  const turns = ((Math.round(quarterTurns) % 4) + 4) % 4;
  let { x, y } = point;
  for (let turn = 0; turn < turns; turn += 1) [x, y] = [1 - y, x];
  return { x, y };
}

/** The point of the PDF's user space (y upwards from the view box's bottom) under a point of the visible page: pdfPointToVisible's inverse. */
export function visibleToPdfPoint(point: PlanTracePoint, page: { viewBox: readonly [number, number, number, number]; rotation: PdfPageRotation }) {
  const [x0, y0, x1, y1] = page.viewBox;
  // Back to the unrotated page, normalised from its top-left corner.
  const { x: u, y: v } = turnTracePoint(point, -page.rotation / 90);
  return { x: x0 + u * (x1 - x0), y: y1 - v * (y1 - y0) };
}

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

function signedTwiceArea(points: readonly PlanTracePoint[]) {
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

/**
 * Whether a closed outline crosses or touches itself: its area would then count a part twice or not at all. Crossing is
 * kept by any stretching of the page, so the normalised points answer for every page size.
 */
export function outlineCrossesItself(points: readonly PlanTracePoint[]) {
  const count = points.length;
  for (let i = 0; i < count; i += 1) {
    for (let j = i + 2; j < count; j += 1) {
      if (i === 0 && j === count - 1) continue;
      if (segmentsMeet(points[i], points[i + 1], points[j], points[(j + 1) % count])) return true;
    }
  }
  return false;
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
    return Math.abs(signedTwiceArea(shape.points)) > 1e-12 ? null : PLAN_TRACE_SHAPE_REFUSALS.flatSurface;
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

function distanceToPolyline(point: PlanPagePoint, points: readonly PlanTracePoint[], size: PlanPageSize, closed: boolean) {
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

/**
 * The tracé under a point of the page for the eraser and the selection: the nearest within the tolerance (in points),
 * a line before a surface it lies in (a run drawn inside a room stays reachable), the last drawn on a tie.
 */
export function planTraceAt<T extends { id: string; shape: PlanTraceShape }>(traces: readonly T[], point: PlanTracePoint,
  size: PlanPageSize, tolerancePt: number): T | null {
  const at = toPagePoint(point, size);
  let best: { trace: T; distance: number; inside: boolean } | null = null;
  for (const trace of traces) {
    const distance = distanceToPlanTrace(trace.shape, at, size);
    if (distance > tolerancePt) continue;
    // Inside a surface, its outline or any line drawn over it is a better answer than its interior.
    const inside = trace.shape.kind === "surface" && distance === 0 &&
      distanceToPolyline(at, trace.shape.points, size, true) > tolerancePt;
    const better = !best || (best.inside && !inside) || (best.inside === inside && distance <= best.distance);
    if (better) best = { trace, distance, inside };
  }
  return best?.trace ?? null;
}
