import { measurementUnitToken, normalizeMeasurementUnit } from "@/lib/units/normalize";

/**
 * A unit as the units referential (src/lib/units/units.json) codes it, with the takeoff's own aliases: « m », « mètre »,
 * « lm » and « ml » are one code, « u » and « pce » another, « ens » and « lot » each their own. Every comparison of a
 * takeoff quantity with a DPGF quantity compares these codes.
 */
export function normalizeTakeoffDpgfUnit(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;

  const known = normalizeMeasurementUnit(value).unitCode;
  if (known) return known;
  const token = measurementUnitToken(value);
  const takeoffAliases: Record<string, string> = { un: "u", unit: "u", mlt: "ml", lm: "ml", sqm: "m2", for: "fft" };
  return token ? takeoffAliases[token] ?? token : null;
}

/** Two units the referential codes alike (`normalizeTakeoffDpgfUnit`): never a count against a set or a lot, nor m against m2. */
export function sameTakeoffDpgfUnit(left: string | null | undefined, right: string | null | undefined) {
  const code = normalizeTakeoffDpgfUnit(left);
  return code !== null && code === normalizeTakeoffDpgfUnit(right);
}
