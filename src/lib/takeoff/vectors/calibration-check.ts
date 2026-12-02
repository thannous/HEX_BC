import { z } from "zod";

import { polygonPoints } from "@/lib/takeoff/rules/rooms";
import { boxContains, boxesOverlap, pointInRing, pointsToGeometryMetres, pointsToMetres, segmentEntersBox, type Box } from "@/lib/takeoff/vectors/geometry";
import { compareDimension, dimensionSpan, dimensionTolerance, sameDimensionLine, toLengthMetres } from "@/lib/takeoff/vectors/scale";

export const CALIBRATION_CHECK_LIMIT = 50;
export const CALIBRATION_CHECK_HISTORY_LIMIT = 2 * CALIBRATION_CHECK_LIMIT;
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const point = z.strictObject({ x: z.number().nonnegative(), y: z.number().nonnegative() });
export const calibrationLineSchema = z.tuple([point, point]);
const lengthUnit = z.enum(["m", "cm", "mm"]);
export const calibrationCheckInputSchema = z.strictObject({
  calibration_line: calibrationLineSchema,
  check_line: calibrationLineSchema,
  zone: calibrationLineSchema.nullable(),
  expected: z.string().trim().regex(/^\d{1,6}(?:[.,]\d{1,6})?$/),
  unit: lengthUnit,
  replaces_check_id: sha256.optional(),
});
export const saveCalibrationCheckInputSchema = calibrationCheckInputSchema.extend({
  source_sha256: sha256,
});
export type CalibrationCheckInput = z.infer<typeof calibrationCheckInputSchema>;

export const storedCoteSchema = z.strictObject({
  text: z.string().max(40),
  value_m: z.number(),
  measured_m: z.number(),
  delta_m: z.number().optional(),
  consistent: z.boolean(),
  tolerance: z.number().nonnegative().optional(),
  tolerance_rate: z.number().nonnegative().optional(),
});
export type StoredCote = z.infer<typeof storedCoteSchema>;

export const calibrationCheckSchema = calibrationCheckInputSchema.extend({
  id: sha256,
  unlocated_surfaces: z.number().int().nonnegative().optional(),
  comparison: storedCoteSchema.required({ tolerance: true, tolerance_rate: true }),
});
export type CalibrationCheck = z.infer<typeof calibrationCheckSchema>;
export const saveCalibrationCheckResultSchema = z.strictObject({
  check: calibrationCheckSchema,
  reopened: z.number().int().nonnegative(),
});

export function activeCalibrationChecks(checks: readonly CalibrationCheck[] = []) {
  const replaced = new Set(checks.map(check => check.replaces_check_id));
  return checks.filter(check => !replaced.has(check.id));
}

export function calibrationZone([one, two]: NonNullable<CalibrationCheckInput["zone"]>) {
  return { x0: Math.min(one.x, two.x), y0: Math.min(one.y, two.y), x1: Math.max(one.x, two.x), y1: Math.max(one.y, two.y) };
}

type CalibrationPerimeter = [number, number, number, number];

export function calibrationPerimeter(zone: NonNullable<CalibrationCheck["zone"]>, denominator: number): CalibrationPerimeter {
  const { x0, y0, x1, y1 } = calibrationZone(zone);
  return [x0, y0, x1, y1].map(point => pointsToGeometryMetres(point, denominator)) as CalibrationPerimeter;
}

type SurfaceCalibrationGeometry = {
  polygon_m: readonly number[] | null;
  holes_m?: ReadonlyArray<readonly number[]> | null;
  calibration_outline_m?: readonly number[];
  bounds_m?: readonly [number, number, number, number];
  area_m2: number | null;
};

/** Null when the saved geometry cannot locate the measured floor relative to the check. */
export function calibrationZoneTouchesSurface(geometry: SurfaceCalibrationGeometry, [left, top, right, bottom]: CalibrationPerimeter) {
  if (left >= right || top >= bottom) return false;
  const polygon = geometry.polygon_m ?? geometry.calibration_outline_m;
  if (!polygon) {
    if (geometry.area_m2 === null) return false;
    const bounds = geometry.bounds_m;
    if (!bounds) return null;
    // The extent proves containment or disjointness. A partial overlap requires the full outline.
    if (bounds[0] >= left && bounds[1] >= top && bounds[2] <= right && bounds[3] <= bottom) return true;
    if (bounds[0] >= right || bounds[1] >= bottom || bounds[2] <= left || bounds[3] <= top) return false;
    return null;
  }
  const box = { x0: left, y0: top, x1: right, y1: bottom };
  for (const ring of [polygon, ...(geometry.holes_m ?? [])]) {
    const points = polygonPoints(ring);
    if (points.length >= 3 && points.some(([x, y], i) => segmentEntersBox(x, y, ...points[(i + 1) % points.length], box))) return true;
  }
  // With no boundary inside the box, its centre is either on the floor, in a hole, or outside.
  const centre = { x: (left + right) / 2, y: (top + bottom) / 2 };
  return pointInRing(centre, polygon, 0, polygon.length / 2) &&
    !(geometry.holes_m ?? []).some(ring => pointInRing(centre, ring, 0, ring.length / 2));
}

export function surfaceScaleUsable(scale: {
  status: string;
  denominator: number | null;
  calibration?: { denominator: number; checks?: readonly CalibrationCheck[] } | null;
}, geometry: SurfaceCalibrationGeometry): boolean {
  if (scale.status === "unverified" || scale.denominator === null) return false;
  const calibration = scale.calibration;
  return !calibration || !activeCalibrationChecks(calibration.checks).some(check => !check.comparison.consistent && (check.zone === null ||
    calibrationZoneTouchesSurface(geometry, calibrationPerimeter(check.zone, calibration.denominator)) !== false));
}

export function calibrationCheckOf(input: CalibrationCheckInput, page: {
  size: [number, number]; denominator: number; referenceSpan?: number;
  referenceLine?: CalibrationCheckInput["calibration_line"]; zoneRequired: boolean;
  zones?: readonly { bounds_pt: Box | null }[];
}): { comparison: CalibrationCheck["comparison"] } | { error: string } {
  const { check_line, zone, expected, unit } = input;
  const calibration_line = page.referenceLine ?? input.calibration_line;
  const [width, height] = page.size;
  if (page.zoneRequired && !zone) return { error: "Délimitez la zone d’échelle commune aux deux cotes." };
  const pageBox = { x0: 0, y0: 0, x1: width, y1: height };
  if ([...calibration_line, ...check_line, ...(zone ?? [])].some(point => !boxContains(pageBox, point))) {
    return { error: "Les points du contrôle doivent se trouver sur la feuille affichée." };
  }
  if (zone) {
    const bounds = calibrationZone(zone);
    if (bounds.x1 <= bounds.x0 || bounds.y1 <= bounds.y0 || [...calibration_line, ...check_line].some(point => !boxContains(bounds, point))) {
      return { error: "Les deux cotes doivent se trouver dans la même zone d’échelle." };
    }
    if (page.zones?.some(({ bounds_pt: frame }) => frame && boxesOverlap(frame, bounds) &&
      !zone.every(corner => boxContains(frame, corner)))) {
      return { error: "Délimitez une seule échelle pour contrôler les deux cotes. La zone traverse le cadre d’un détail." };
    }
  }
  const referenceSpan = dimensionSpan(calibration_line);
  const checkSpan = dimensionSpan(check_line);
  if (!(referenceSpan > 0) || !(checkSpan > 0) || sameDimensionLine(calibration_line, check_line)) {
    return { error: "Pointez deux endroits distincts sur chacune de deux lignes de cote différentes." };
  }
  if (page.referenceSpan !== undefined && Math.abs(referenceSpan - page.referenceSpan) > dimensionTolerance(page.referenceSpan, 0)) {
    return { error: "Repointez les extrémités de la première cote, utilisée pour calibrer cette feuille." };
  }
  const normalized = expected.replace(",", ".");
  const value = toLengthMetres(Number(normalized), unit);
  if (!(value > 0)) return { error: "La longueur attendue doit être strictement positive." };
  if (!page.referenceLine) {
    const savedSpan = page.referenceSpan ?? referenceSpan;
    const reference = pointsToMetres(savedSpan, page.denominator);
    if (Math.abs(checkSpan - savedSpan) <= Math.max(1, dimensionTolerance(savedSpan, 0)) ||
        Math.abs(value - reference) <= dimensionTolerance(reference, 0)) {
      return { error: "Cette calibration garde seulement une portée. Choisissez une cote de longueur différente ou enregistrez la première ligne dans la préparation." };
    }
  }
  const precision = normalized.split(".")[1]?.length ?? 0;
  const roundingUnit = toLengthMetres(10 ** -precision, unit);
  const { text, value_m, measured_m, delta_m, tolerance, consistent } = compareDimension(`${expected} ${unit}`, value,
    pointsToMetres(checkSpan, page.denominator), roundingUnit, true);
  return { comparison: { text, value_m, measured_m, delta_m, tolerance, consistent,
    tolerance_rate: dimensionTolerance(value, roundingUnit) / value } };
}
