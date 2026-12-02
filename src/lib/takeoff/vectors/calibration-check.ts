import { z } from "zod";

import { boxContains, pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { compareDimension, dimensionSpan, dimensionTolerance, sameDimensionLine, toLengthMetres } from "@/lib/takeoff/vectors/scale";

export const CALIBRATION_CHECK_LIMIT = 50;
const point = z.strictObject({ x: z.number().nonnegative(), y: z.number().nonnegative() });
const span = z.tuple([point, point]);
const lengthUnit = z.enum(["m", "cm", "mm"]);
export const calibrationCheckInputSchema = z.strictObject({
  calibration_line: span,
  check_line: span,
  zone: span.nullable(),
  expected: z.string().trim().regex(/^\d{1,6}(?:[.,]\d{1,6})?$/),
  unit: lengthUnit,
});
export const saveCalibrationCheckInputSchema = calibrationCheckInputSchema.extend({
  source_sha256: z.string().regex(/^[0-9a-f]{64}$/),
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
  id: z.string().regex(/^[0-9a-f]{64}$/),
  comparison: storedCoteSchema.required({ tolerance: true, tolerance_rate: true }),
});
export type CalibrationCheck = z.infer<typeof calibrationCheckSchema>;
export const saveCalibrationCheckResultSchema = z.strictObject({
  check: calibrationCheckSchema,
  reopened: z.number().int().nonnegative(),
});

export function calibrationZone([one, two]: NonNullable<CalibrationCheckInput["zone"]>) {
  return { x0: Math.min(one.x, two.x), y0: Math.min(one.y, two.y), x1: Math.max(one.x, two.x), y1: Math.max(one.y, two.y) };
}

export function calibrationCheckOf(input: CalibrationCheckInput, page: {
  size: [number, number]; denominator: number; referenceSpan?: number; zoneRequired: boolean;
}): { comparison: CalibrationCheck["comparison"] } | { error: string } {
  const { calibration_line, check_line, zone, expected, unit } = input;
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
  const precision = normalized.split(".")[1]?.length ?? 0;
  const roundingUnit = toLengthMetres(10 ** -precision, unit);
  const { text, value_m, measured_m, delta_m, tolerance, consistent } = compareDimension(`${expected} ${unit}`, value,
    pointsToMetres(checkSpan, page.denominator), roundingUnit, true);
  return { comparison: { text, value_m, measured_m, delta_m, tolerance, consistent,
    tolerance_rate: dimensionTolerance(value, roundingUnit) / value } };
}
