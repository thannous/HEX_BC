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

/**
 * The spellings a reading may give a unit, by the unit its line is stored in. The guards on a length or an area
 * (isTakeoffLengthUnit, isTakeoffAreaUnit) and the conversion that follows them (exchange-normalization.ts) read this one
 * table: a spelling the conversion turns into metres is a length for the guard too.
 */
const UNIT_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  m: ["metre", "metres", "meter", "meters"],
  ml: ["mètre linéaire", "mètres linéaires", "m linéaire", "m linéaires", "mètre lin.", "mètres lin.", "m lin.",
    "linear meter", "linear meters", "linear metre", "linear metres"],
  mm: ["millimètre", "millimètres", "millimeter", "millimeters"],
  cm: ["centimètre", "centimètres", "centimeter", "centimeters"],
  km: ["kilomètre", "kilomètres", "kilometer", "kilometers"],
  m2: ["m²", "mètre carré", "mètres carrés", "m carré", "m carrés", "sqm", "square meter", "square meters", "square metre",
    "square metres"],
  m3: ["m³", "mètre cube", "mètres cubes", "cbm", "cubic meter"],
  u: ["unite", "unit", "piece", "pieces", "pcs", "pc", "ea"],
  kg: ["kilogramme", "kilogrammes", "kilo", "kilogram"],
  t: ["tonne", "tonnes", "ton", "tons"],
  l: ["litre", "litres", "liter", "liters"],
  h: ["heure", "heures", "hour", "hours"],
  m2j: ["m²/j"],
  forfait: ["lot", "ens", "ensemble", "package"],
};

const UNIT_LOOKUP = new Map(Object.entries(UNIT_SYNONYMS).flatMap(([canonical, aliases]) =>
  [canonical, ...aliases].map((alias) => [toUnitToken(alias), canonical] as const)));

/** The unit a line is stored in, from any known spelling; null for a unit the takeoff does not know. */
export function canonicalTakeoffUnit(value: string) {
  return UNIT_LOOKUP.get(toUnitToken(value)) ?? null;
}

const LENGTH_TOKENS: readonly string[] = ["m", "ml", "mm", "cm", "km", "ft", "in"];
const AREA_TOKENS: readonly string[] = ["m2", "mm2", "cm2", "km2", "ft2", "ha"];

/** The unit's own token first, so that « ft » and « in » keep their meaning here, then its spelling in words. */
function measuredIn(value: string, tokens: readonly string[]) {
  return tokens.includes(toUnitToken(value)) || tokens.includes(canonicalTakeoffUnit(value) ?? "");
}

export function isTakeoffLengthUnit(value: string) {
  return measuredIn(value, LENGTH_TOKENS);
}

export function isTakeoffAreaUnit(value: string) {
  return measuredIn(value, AREA_TOKENS);
}

/** An area written as a symbol. The database holds this list too (takeoff_internal.requires_equipped_surface). */
export function isTakeoffAreaToken(value: string) {
  return AREA_TOKENS.includes(toUnitToken(value));
}
