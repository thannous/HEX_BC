import { intersection, union } from "polyclip-ts";

import {
  ROOM_OUTLINE_LIMITS,
  type RoomOutlineOverlap,
  type RoomOutlinePoint,
} from "@/lib/takeoff/room-outline-contracts";
import { polygonPoints } from "@/lib/takeoff/rules/rooms";
import { activeCalibrationChecks, calibrationZone } from "@/lib/takeoff/vectors/calibration-check";
import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { pointInRing, pointsToGeometryMetres, pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import {
  VECTOR_PERSISTENCE_SCHEMA_VERSION,
  type VectorItemGeometry,
  type VectorPageRecord,
} from "@/lib/takeoff/vectors/persistence";
import { isSimpleSurfaceOutline, surfacePolygon } from "@/lib/takeoff/vectors/surface-deductions";
import { visibleClosedPaths } from "@/lib/takeoff/vectors/surfaces";

export const ROOM_OUTLINE_GROUP_ID = "proposal:piece";
export const ROOM_OUTLINE_MIN_AREA_M2 = 0.05;
export const ROOM_OUTLINE_MAX_PAGE_SHARE = 0.9;
/** Ignore edge-touching numerical slivers below 0.01 m² (two adjacent rooms sharing a wall). */
const OVERLAP_MIN_M2 = 0.01;

export function roomOutlineIntersectionArea(first: RoomOutlinePoint[], second: RoomOutlinePoint[]) {
  return multiPolygonArea(intersection([first], [second]));
}

/**
 * The pieces two outlines share, each with its area and its perimeter (its holes' edges included), in the outlines'
 * unit: what is shared is told apart by shape, a thin band along an edge from a part of a room (hand-measures' fill);
 * `outline`, its outer ring (closed), to show where.
 */
export function roomOutlineIntersectionPieces(first: RoomOutlinePoint[], second: RoomOutlinePoint[]) {
  return intersection([first], [second]).map((polygon) => ({
    outline: (polygon[0] ?? []) as RoomOutlinePoint[],
    area: multiPolygonArea([polygon]),
    perimeter: polygon.reduce((sum, ring) => sum + ring.reduce((length, point, index) => {
      const next = ring[(index + 1) % ring.length]!;
      return length + Math.hypot(next[0] - point[0], next[1] - point[1]);
    }, 0), 0),
  }));
}

/** Shoelace area relative to the first vertex. Small symbols far from the paper origin
 * should not lose the area of a wall band to cancellation between large coordinate products. */
export function outlineRingArea(ring: ReadonlyArray<readonly number[]>) {
  if (ring.length < 3) return 0;
  const [x0, y0] = ring[0]!;
  let twiceArea = 0;
  for (let i = 2; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1]!;
    const [bx, by] = ring[i]!;
    twiceArea += (ax - x0) * (by - y0) - (bx - x0) * (ay - y0);
  }
  return Math.abs(twiceArea) / 2;
}

function multiPolygonArea(polygons: RoomOutlinePoint[][][]) {
  return polygons.reduce(
    (area, polygon) =>
      area +
      polygon.reduce((subtotal, ring, index) => {
        const current = outlineRingArea(ring);
        return subtotal + (index === 0 ? current : -current);
      }, 0),
    0,
  );
}

export function roundAreaM2(area: number) {
  return Math.round(area * 1000) / 1000;
}

export function measureRoomOutlineArea(outline: readonly RoomOutlinePoint[]) {
  if (outline.length < 3) return 0;
  return roundAreaM2(outlineRingArea(outline));
}

export function roomOutlineInsidePage(outline: readonly RoomOutlinePoint[], pageBoundsM: readonly [number, number]) {
  return outline.every(([x, y]) => x >= 0 && y >= 0 && x <= pageBoundsM[0] + 0.0001 && y <= pageBoundsM[1] + 0.0001);
}

/**
 * Finds the smallest visible closed vector polygon on the sheet that encloses `point` (in metres from the top-left
 * corner), excluding tiny frames (< 0.05 m²) and whole-sheet envelopes (> 90 % of the page area).
 */
export function proposeRoomOutline(
  extraction: VectorPageExtraction,
  denominator: number,
  pageBoundsM: readonly [number, number],
  point: RoomOutlinePoint,
): RoomOutlinePoint[] | null {
  const pixelsPerMetre = 1 / pointsToMetres(1, denominator);
  const marker = { x: point[0] * pixelsPerMetre, y: point[1] * pixelsPerMetre };
  const maxAreaM2 = pageBoundsM[0] * pageBoundsM[1] * ROOM_OUTLINE_MAX_PAGE_SHARE;
  let best: { outline: RoomOutlinePoint[]; areaM2: number } | null = null;
  for (const { start, count } of visibleClosedPaths(extraction, 3)) {
    if (count > ROOM_OUTLINE_LIMITS.vertices + 1 || !pointInRing(marker, extraction.points, start, count)) continue;
    const values = extraction.points.subarray(2 * start, 2 * (start + count));
    const outline = polygonPoints(
      Array.from(values, (value) => Math.round(pointsToMetres(value, denominator) * 1e4) / 1e4),
    );
    if (
      outline.length < 3 ||
      outline.length > ROOM_OUTLINE_LIMITS.vertices ||
      !roomOutlineInsidePage(outline, pageBoundsM) ||
      !isSimpleSurfaceOutline(outline)
    ) {
      continue;
    }
    const areaM2 = measureRoomOutlineArea(outline);
    if (areaM2 < ROOM_OUTLINE_MIN_AREA_M2 || areaM2 > maxAreaM2) continue;
    if (best && best.areaM2 <= areaM2) continue;
    best = { outline, areaM2 };
  }
  return best?.outline ?? null;
}

export type ExistingRoomSurface = {
  itemId: string;
  designation: string;
  geometry: VectorItemGeometry;
};

/**
 * Checks the proposed room outline against existing measured surfaces on the same sheet so the estimator sees any
 * overlap before validating (« Pièces sans chevauchement »).
 */
export function measureRoomOutlineOverlaps(
  outline: readonly RoomOutlinePoint[],
  existing: readonly ExistingRoomSurface[],
): { overlaps: RoomOutlineOverlap[]; overlap_m2: number } {
  const candidate: RoomOutlinePoint[][] = [[...outline]];
  const overlaps: RoomOutlineOverlap[] = [];
  let covered: RoomOutlinePoint[][][] = [];
  for (const room of existing) {
    const floor = surfacePolygon(room.geometry);
    if (!floor) continue;
    const clipped = intersection(floor, candidate);
    if (clipped.length === 0) continue;
    const areaM2 = roundAreaM2(multiPolygonArea(clipped));
    if (areaM2 < OVERLAP_MIN_M2) continue;
    overlaps.push({
      item_id: room.itemId,
      designation: room.designation,
      overlap_m2: areaM2,
    });
    covered = covered.length === 0 ? clipped : union(covered, clipped);
  }
  overlaps.sort((left, right) => right.overlap_m2 - left.overlap_m2 || left.designation.localeCompare(right.designation, "fr"));
  return {
    overlaps,
    overlap_m2: covered.length === 0 ? 0 : roundAreaM2(multiPolygonArea(covered)),
  };
}

/** Whether the sheet's scale is usable at the sheet level (excludes only whole-page contradictions). */
export function roomOutlineSheetScaleUsable(scale: VectorPageRecord["scale"]) {
  if (scale.denominator === null || scale.status === "unverified" || scale.status === "zoned") return false;
  const calibration = scale.calibration;
  if (!calibration) return true;
  return !activeCalibrationChecks(calibration.checks).some(
    (check) => !check.comparison.consistent && check.zone === null,
  );
}

/** Whether the page's scale is usable for a specific room outline (also rejects zoned contradictions touching it). */
export function roomOutlineScaleUsable(scale: VectorPageRecord["scale"], outline?: readonly RoomOutlinePoint[]) {
  if (!roomOutlineSheetScaleUsable(scale)) return false;
  const calibration = scale.calibration;
  if (!calibration || !outline || outline.length < 3) return true;
  return !activeCalibrationChecks(calibration.checks).some((check) => {
    if (check.comparison.consistent || check.zone === null) return false;
    const { x0, y0, x1, y1 } = calibrationZone(check.zone);
    const zonePolygon: RoomOutlinePoint[][] = [[
      [pointsToGeometryMetres(x0, calibration.denominator), pointsToGeometryMetres(y0, calibration.denominator)],
      [pointsToGeometryMetres(x1, calibration.denominator), pointsToGeometryMetres(y0, calibration.denominator)],
      [pointsToGeometryMetres(x1, calibration.denominator), pointsToGeometryMetres(y1, calibration.denominator)],
      [pointsToGeometryMetres(x0, calibration.denominator), pointsToGeometryMetres(y1, calibration.denominator)],
    ]];
    return multiPolygonArea(intersection(zonePolygon, [[...outline]])) > 0;
  });
}

export function buildRoomOutlineGeometry(
  outline: readonly RoomOutlinePoint[],
  areaM2: number,
  pageReading: Pick<VectorPageRecord, "location">,
): VectorItemGeometry {
  return {
    schema_version: VECTOR_PERSISTENCE_SCHEMA_VERSION,
    kind: "surface",
    network: null,
    material: null,
    dn: null,
    zone: pageReading.location.zone,
    level: pageReading.location.level,
    groups: [ROOM_OUTLINE_GROUP_ID],
    segments_m: [],
    polygon_m: outline.flat(),
    length_m: null,
    area_m2: areaM2,
    transform: null,
  };
}
