import { difference, intersection, union } from "polyclip-ts";

import { polygonPoints } from "@/lib/takeoff/rules/rooms";
import {
  SURFACE_DEDUCTION_LIMITS,
  type SurfaceDeductionReport,
  type SurfacePoint,
  type SurfaceZone,
} from "@/lib/takeoff/surface-deduction-contracts";
import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { pointInRing, pointsToMetres, ringArea } from "@/lib/takeoff/vectors/geometry";
import { VECTOR_GEOMETRY_LIMITS, type VectorItemGeometry } from "@/lib/takeoff/vectors/persistence";
import { visibleClosedPaths } from "@/lib/takeoff/vectors/surfaces";

export function surfacePolygon(geometry: VectorItemGeometry) {
  if (geometry.kind !== "surface" || !geometry.polygon_m || !geometry.area_m2) return null;
  // Legacy fills keep only up to this many holes, while their measured area accounts for all of them.
  // A contour at the limit cannot establish which parts of the floor were already left out.
  if ((geometry.holes_m?.length ?? 0) >= VECTOR_GEOMETRY_LIMITS.holes) return null;
  const rings = [geometry.polygon_m, ...(geometry.holes_m ?? [])].map(polygonPoints);
  return rings.every((ring) => ring.length >= 3 && ringArea(ring.flat(), 0, ring.length) > 0) ? rings : null;
}

function multiArea(polygons: SurfacePoint[][][]) {
  return polygons.reduce((area, polygon) => area + polygon.reduce((subtotal, ring, index) => {
    const area = ringArea(ring.flat(), 0, ring.length);
    return subtotal + (index === 0 ? area : -area);
  }, 0), 0);
}

export function netSurfaceHasAreaInZone(geometry: VectorItemGeometry, zones: readonly SurfaceZone[], outline: SurfacePoint[]) {
  const floor = surfacePolygon(geometry);
  if (!floor) return null;
  const overlap = intersection(floor, [outline]);
  if (overlap.length === 0) return false;
  const remaining = zones.length > 0 ? difference(overlap, ...zones.map(zone => [zone.outline])) : overlap;
  return multiArea(remaining) > 0;
}

/** Incremental contributions always add to the union, even after rounding or removing its first zone. */
export function measureSurfaceDeductions(geometry: VectorItemGeometry, zones: readonly SurfaceZone[], revision = 0): SurfaceDeductionReport {
  const floor = surfacePolygon(geometry);
  if (!floor || geometry.area_m2 === null) throw new Error("Surface sans contour mesuré.");
  const gross = Math.round(geometry.area_m2 * 1000);
  const roundedArea = (area: number) => Math.round(area * 1000);
  let covered: SurfacePoint[][][] = [];
  let deducted = 0;
  const measured = zones.map((zone) => {
    const clipped = intersection(floor, [zone.outline]);
    const inside = Math.min(gross, Math.max(0, roundedArea(multiArea(clipped))));
    if (clipped.length > 0) covered = covered.length === 0 ? clipped : union(covered, clipped);
    const total = Math.min(gross, Math.max(deducted, roundedArea(multiArea(covered))));
    const part = total - deducted;
    deducted = total;
    // The attributed rounding increment belongs to this zone’s displayed interior as well.
    return { ...zone, inside_m2: Math.max(inside, part) / 1000, deducted_m2: part / 1000 };
  });
  return { revision, gross_m2: gross / 1000, deducted_m2: deducted / 1000, net_m2: (gross - deducted) / 1000, zones: measured };
}

const turn = (a: SurfacePoint, b: SurfacePoint, c: SurfacePoint) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const between = (a: SurfacePoint, b: SurfacePoint, p: SurfacePoint) =>
  p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0])
  && p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1]);

function edgesTouch(a: SurfacePoint, b: SurfacePoint, c: SurfacePoint, d: SurfacePoint) {
  const first = turn(a, b, c), second = turn(a, b, d), third = turn(c, d, a), fourth = turn(c, d, b);
  return (first === 0 && between(a, b, c)) || (second === 0 && between(a, b, d))
    || (third === 0 && between(c, d, a)) || (fourth === 0 && between(c, d, b))
    || (first * second < 0 && third * fourth < 0);
}

/** The drawn boundary must be a single, simple ring. */
export function isSimpleSurfaceOutline(outline: SurfacePoint[]) {
  const length = outline.length;
  if (new Set(outline.map((point) => point.join(","))).size !== length || ringArea(outline.flat(), 0, length) === 0) return false;
  return outline.every((start, index) => {
    const end = outline[(index + 1) % length];
    const next = outline[(index + 2) % length];
    if (turn(start, end, next) === 0 && (between(start, end, next) || between(end, next, start))) return false;
    return outline.slice(index + 2).every((other, offset) => {
      const otherIndex = index + 2 + offset;
      return (index === 0 && otherIndex === length - 1) || !edgesTouch(start, end, other, outline[(otherIndex + 1) % length]);
    });
  });
}

export function proposeSurfaceDeduction(extraction: VectorPageExtraction, geometry: VectorItemGeometry, denominator: number, point: SurfacePoint) {
  const floor = surfacePolygon(geometry);
  if (!floor) return null;
  const pixelsPerMetre = 1 / pointsToMetres(1, denominator);
  const marker = { x: point[0] * pixelsPerMetre, y: point[1] * pixelsPerMetre };
  const maxArea = ringArea(floor[0].flat(), 0, floor[0].length) * pixelsPerMetre ** 2;
  let best: { outline: SurfacePoint[]; area: number } | null = null;
  for (const { start, count } of visibleClosedPaths(extraction, 3)) {
    if (count > SURFACE_DEDUCTION_LIMITS.vertices + 1 || !pointInRing(marker, extraction.points, start, count)) continue;
    const area = ringArea(extraction.points, start, count);
    // Keep the measured outline (or an envelope around it) out of automatic proposals.
    if (!(area < maxArea * 0.9999) || area <= 0 || (best && best.area <= area)) continue;
    const values = extraction.points.subarray(2 * start, 2 * (start + count));
    const outline = polygonPoints(Array.from(values, (value) => Math.round(pointsToMetres(value, denominator) * 1e4) / 1e4));
    if (outline.length < 3 || outline.length > SURFACE_DEDUCTION_LIMITS.vertices || !isSimpleSurfaceOutline(outline)) continue;
    if (multiArea(intersection(floor, [outline])) < 0.0005) continue;
    best = { outline, area };
  }
  return best?.outline ?? null;
}
