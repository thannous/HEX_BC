export function toUnitToken(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/²/g, "2")
    .replace(/³/g, "3")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/**
 * The units that count pieces, as normalised tokens: the rule of a count in the preparation's checks, and the only items
 * a set of marks gives a quantity to (the database's private.takeoff_count_unit_counts holds the same list).
 */
export const TAKEOFF_COUNT_UNIT_TOKENS = ["u", "un", "unite", "unites", "unit", "units", "pce", "piece", "pieces", "pcs", "pc",
  "nb", "ens", "ensemble", "lot"] as const;

export function isTakeoffCountUnit(value: string | null | undefined) {
  return typeof value === "string" && (TAKEOFF_COUNT_UNIT_TOKENS as readonly string[]).includes(toUnitToken(value));
}


/** Metres in one of each length unit, by normalised token (« ml », the mètre linéaire, is a metre). */
const METRES_PER_LENGTH_UNIT: Readonly<Record<string, number>> = { m: 1, ml: 1, mm: 0.001, cm: 0.01, km: 1000, ft: 0.3048, in: 0.0254 };
const LENGTH_TOKENS: readonly string[] = Object.keys(METRES_PER_LENGTH_UNIT);
const AREA_TOKENS: readonly string[] = ["m2", "mm2", "cm2", "km2", "ft2", "ha"];

/** Whether a unit measures a length (m, ml, mm, cm, km, ft, in); a missing unit is none. */
export function isTakeoffLengthUnit(value: string | null | undefined) {
  return typeof value === "string" && LENGTH_TOKENS.includes(toUnitToken(value));
}

/** Metres in one of a length unit, or null for a unit that is no length. */
export function metresPerLengthUnit(value: string | null | undefined): number | null {
  return isTakeoffLengthUnit(value) ? METRES_PER_LENGTH_UNIT[toUnitToken(value!)]! : null;
}

export function isTakeoffAreaUnit(value: string) {
  return AREA_TOKENS.includes(toUnitToken(value));
}
