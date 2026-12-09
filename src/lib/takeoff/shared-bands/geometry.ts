import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { areaInSquarePoints, outlineCrossesItself, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";

/**
 * The plain geometry of a shared band (« bande commune »): the outline a metreur draws on a sheet, in the normalised
 * visible page every tracé and counted mark is kept in ([0, 1] from the page's top-left corner, plan-traces/geometry.ts),
 * and what of a length, a surface or a point falls inside it. Lengths and areas are measured in page points (the page's
 * size at scale 1), so a page that is not square measures the same as its tracés' values do.
 */

export type BandOutline = readonly PlanTracePoint[];

/** The rectangle two opposite corners span, clockwise from its top-left corner on the page. */
export function rectangleOutline(a: PlanTracePoint, b: PlanTracePoint): PlanTracePoint[] {
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

/** Why an outline cannot be a band (fewer than three points, no area, an outline that crosses itself), or null. */
export function bandOutlineProblem(outline: BandOutline, size: PlanPageSize): string | null {
  if (outline.length < 3) return "Une bande commune a au moins trois sommets.";
  if (outlineCrossesItself(outline)) return "Le contour de la bande se croise : reprenez-le.";
  // Less than a 2-point square of paper (under a millimetre on each side) is a slip of the hand, not a band.
  if (areaInSquarePoints(outline, size) < 4) return "La bande n’a pas de surface : tracez-la plus grande.";
  return null;
}

/** Whether a point is inside an outline (even-odd rule; a point on the edge may fall either side). */
export function pointInOutline(point: PlanTracePoint, outline: BandOutline): boolean {
  let inside = false;
  for (let index = 0, previous = outline.length - 1; index < outline.length; previous = index, index += 1) {
    const a = outline[index]!, b = outline[previous]!;
    if ((a.y > point.y) !== (b.y > point.y) && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y || 1e-12) + a.x) inside = !inside;
  }
  return inside;
}

export const pointInAnyOutline = (point: PlanTracePoint, outlines: readonly BandOutline[]) =>
  outlines.some((outline) => pointInOutline(point, outline));

export function pointInClosedOutline(point: PlanTracePoint, outline: BandOutline) {
  return pointInOutline(point, outline) || outline.some((a, index) => {
    const b = outline[(index + 1) % outline.length]!;
    const distance = Math.hypot(b.x - a.x, b.y - a.y);
    return distance > 0 && Math.abs((point.x - a.x) * (b.y - a.y) - (point.y - a.y) * (b.x - a.x)) <= 1e-10 * distance
      && point.x >= Math.min(a.x, b.x) - 1e-10 && point.x <= Math.max(a.x, b.x) + 1e-10
      && point.y >= Math.min(a.y, b.y) - 1e-10 && point.y <= Math.max(a.y, b.y) + 1e-10;
  });
}

/** Where segment AB crosses segment CD, as the parameter along AB in (0, 1); null when they do not cross. */
function crossingAlong(a: PlanTracePoint, b: PlanTracePoint, c: PlanTracePoint, d: PlanTracePoint): number | null {
  const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-15) return null;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / denominator;
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / denominator;
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? t : null;
}

/**
 * The part of an open polyline inside any of the outlines, and its whole length, in page points: each segment is cut
 * where it crosses an outline's edge, and each piece counts when its middle is inside one of them. Overlapping bands
 * never count a piece twice.
 */
export function polylineInside(points: readonly PlanTracePoint[], outlines: readonly BandOutline[], size: PlanPageSize) {
  const length = polylineInRegion(points, outlines, [], size, pointInOutline);
  return outlines.length ? length : { inside: 0, total: length.total };
}

/** Length in the union of included outlines (all the page when empty), minus the union of excluded outlines. */
export function polylineInRegion(points: readonly PlanTracePoint[], included: readonly BandOutline[],
  excluded: readonly BandOutline[], size: PlanPageSize, contains = pointInClosedOutline) {
  const outlines = [...included, ...excluded];
  let inside = 0, total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!, b = points[index]!;
    const length = Math.hypot((b.x - a.x) * size.width, (b.y - a.y) * size.height);
    total += length;
    if (!(length > 0)) continue;
    if (!outlines.length) {
      inside += length;
      continue;
    }
    const cuts = [0, 1];
    for (const outline of outlines) {
      for (let edge = 0; edge < outline.length; edge += 1) {
        const t = crossingAlong(a, b, outline[edge]!, outline[(edge + 1) % outline.length]!);
        if (t !== null) cuts.push(t);
      }
    }
    cuts.sort((left, right) => left - right);
    for (let cut = 1; cut < cuts.length; cut += 1) {
      const from = cuts[cut - 1]!, to = cuts[cut]!;
      if (to - from < 1e-12) continue;
      const middle = { x: a.x + (b.x - a.x) * ((from + to) / 2), y: a.y + (b.y - a.y) * ((from + to) / 2) };
      if ((!included.length || included.some((outline) => contains(middle, outline)))
        && !excluded.some((outline) => contains(middle, outline))) inside += length * (to - from);
    }
  }
  return { inside, total };
}

/** The pieces of an open polyline inside any of the outlines, each a polyline of its own (what the plan draws as excluded). */
export function polylinePiecesInside(points: readonly PlanTracePoint[], outlines: readonly BandOutline[]): PlanTracePoint[][] {
  const pieces: PlanTracePoint[][] = [];
  let current: PlanTracePoint[] | null = null;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!, b = points[index]!;
    const cuts = [0, 1];
    for (const outline of outlines) {
      for (let edge = 0; edge < outline.length; edge += 1) {
        const t = crossingAlong(a, b, outline[edge]!, outline[(edge + 1) % outline.length]!);
        if (t !== null) cuts.push(t);
      }
    }
    cuts.sort((left, right) => left - right);
    const at = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    for (let cut = 1; cut < cuts.length; cut += 1) {
      const from = cuts[cut - 1]!, to = cuts[cut]!;
      if (to - from < 1e-12) continue;
      if (pointInAnyOutline(at((from + to) / 2), outlines)) {
        if (!current) {
          current = [at(from)];
          pieces.push(current);
        }
        current.push(at(to));
      } else current = null;
    }
  }
  return pieces;
}

function signedTwiceArea(points: readonly PlanTracePoint[]) {
  let twice = 0;
  for (let index = 0; index < points.length; index += 1) {
    const next = points[(index + 1) % points.length]!;
    twice += points[index]!.x * next.y - next.x * points[index]!.y;
  }
  return twice;
}

/** Whether an outline is convex (every turn the same way): a rectangle always is. */
export function isConvexOutline(outline: BandOutline): boolean {
  let sign = 0;
  for (let index = 0; index < outline.length; index += 1) {
    const a = outline[index]!, b = outline[(index + 1) % outline.length]!, c = outline[(index + 2) % outline.length]!;
    const turn = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(turn) < 1e-15) continue;
    if (sign === 0) sign = Math.sign(turn);
    else if (Math.sign(turn) !== sign) return false;
  }
  return sign !== 0;
}

/**
 * A polygon clipped by a convex outline (Sutherland–Hodgman). The polygon may be concave: the edges the clipping adds
 * along the outline's border enclose nothing, so the area of what comes out is the area the two have in common.
 */
export function clipByConvexOutline(subject: readonly PlanTracePoint[], clip: BandOutline): PlanTracePoint[] {
  const orientation = Math.sign(signedTwiceArea(clip)) || 1;
  let output = [...subject];
  for (let edge = 0; edge < clip.length && output.length; edge += 1) {
    const a = clip[edge]!, b = clip[(edge + 1) % clip.length]!;
    const inside = (p: PlanTracePoint) => orientation * ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) >= 0;
    const meet = (p: PlanTracePoint, q: PlanTracePoint) => {
      const dx = q.x - p.x, dy = q.y - p.y;
      const denominator = (b.x - a.x) * dy - (b.y - a.y) * dx;
      const t = Math.abs(denominator) < 1e-15 ? 0 : ((b.x - a.x) * (a.y - p.y) - (b.y - a.y) * (a.x - p.x)) / denominator;
      return { x: p.x + dx * t, y: p.y + dy * t };
    };
    const input = output;
    output = [];
    for (let index = 0; index < input.length; index += 1) {
      const current = input[index]!, previous = input[(index + input.length - 1) % input.length]!;
      if (inside(current)) {
        if (!inside(previous)) output.push(meet(previous, current));
        output.push(current);
      } else if (inside(previous)) output.push(meet(previous, current));
    }
  }
  return output;
}

/** Whether a polygon and an outline share any part: a vertex of one inside the other, or two edges that cross. */
export function outlinesMeet(polygon: readonly PlanTracePoint[], outline: BandOutline): boolean {
  if (polygon.some((point) => pointInOutline(point, outline)) || outline.some((point) => pointInOutline(point, polygon))) return true;
  for (let i = 0; i < polygon.length; i += 1) {
    for (let j = 0; j < outline.length; j += 1) {
      if (crossingAlong(polygon[i]!, polygon[(i + 1) % polygon.length]!, outline[j]!, outline[(j + 1) % outline.length]!) !== null) return true;
    }
  }
  return false;
}

/** Beyond this many bands over one surface, the union of their parts is not computed (2ⁿ intersections): not exact. */
export const SURFACE_BANDS_EXACT_LIMIT = 8;

/**
 * The part of a surface inside the union of the outlines, in square points, when it can be told exactly: every outline
 * it meets is convex, and there are at most SURFACE_BANDS_EXACT_LIMIT of them. Two bands that overlap over the surface
 * leave their common part out once (inclusion–exclusion over the intersections, each one clipped by convex outlines in
 * turn). Otherwise `exact` is false and the surface is only said to meet a band.
 */
export function surfaceInside(points: readonly PlanTracePoint[], outlines: readonly BandOutline[], size: PlanPageSize) {
  const total = areaInSquarePoints(points, size);
  const met = outlines.filter((outline) => outlinesMeet(points, outline));
  if (!met.length) return { inside: 0, total, exact: true, meets: false };
  if (met.length > SURFACE_BANDS_EXACT_LIMIT || met.some((outline) => !isConvexOutline(outline))) {
    return { inside: 0, total, exact: false, meets: true };
  }
  let inside = 0;
  // Each intersection of k outlines with the surface adds its area when k is odd, takes it away when k is even; an empty
  // intersection empties every larger one that contains it, so the walk stops there.
  const visit = (from: number, polygon: readonly PlanTracePoint[], depth: number) => {
    for (let index = from; index < met.length; index += 1) {
      const common = clipByConvexOutline(polygon, met[index]!);
      if (common.length < 3) continue;
      const area = areaInSquarePoints(common, size);
      if (!(area > 0)) continue;
      inside += depth % 2 === 1 ? area : -area;
      visit(index + 1, common, depth + 1);
    }
  };
  visit(0, points, 1);
  return { inside: Math.min(Math.max(inside, 0), total), total, exact: true, meets: true };
}
