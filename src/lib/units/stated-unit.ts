import { MEASUREMENT_UNITS, normalizeMeasurementUnit } from "@/lib/units/normalize";

/**
 * The unit a designation states at its very end, for a row whose unit cell is empty or absent (an article of a price
 * list, a supplier price): « Tube cuivre 14/16 (ml) », « Coude PVC 100 /u », « Plinthe/ml », « Tube PER 16 le ml »,
 * « Calorifuge, par ml ». A unit the row gives in its own cell always wins: the caller asks here only without one.
 *
 * Three clean forms count, each closing the designation:
 * - a unit in parentheses: « (ml) », « (m²) »;
 * - a unit after a slash, unless what stands before the slash is a measure: a unit, or a number with a symbol of
 *   measure even one the referential does not know (« 25 m³/h », « 25 dm³/h », « 12 gal/h », « 25 m³/(h) »,
 *   « (25 m³)/h », « kg/m »), is a ratio, a flow or a size, never the unit of the price. A bare number is no measure:
 *   « Té réduit 28/u » is priced by the unit, as « Coude PVC 100 /u ». A slash glued to a word on both sides is
 *   one token: only a unit's symbol closes it (« Plinthe/ml »), never a word (« date/heure », « laiton/pièce »);
 * - a unit after « le » or « par »: « le ml », « par u ».
 *
 * What is read must be a unit of the referential (src/lib/units/units.json). Never a number or a size (« 14/16 »,
 * « (DN 100) », « (2,5 mm) »), an inch mark, a pricing status (« (PM) »), nor a lone capital letter other than « U »:
 * « (M) » is a male thread, « (T) » a tee. A lone « m » is read after « le » or « par » only: in parentheses or after
 * a slash it is as often « mâle » (« (m) », « m/f ») as a metre.
 *
 * Returns the referential's unit code, or null. The designation itself is never changed: the caller keeps its source.
 */
export function unitFromDesignationEnd(designation: string | null | undefined): string | null {
  if (typeof designation !== "string") return null;
  const text = designation.trimEnd();

  const parenthesised = /\(\s*([^()]{1,24}?)\s*\)$/.exec(text);
  if (parenthesised) {
    // « 25 m³/(h) » is a flow written with its parentheses.
    const before = text.slice(0, parenthesised.index).trimEnd();
    if (before.endsWith("/") && measureBefore(before.slice(0, -1))) return null;
    return unitOf(parenthesised[1], { loneMetre: false });
  }

  // « Tube 1/2 le ml »: the last « le » or « par » closes the designation with its unit, whatever slash comes before.
  const per = [...text.matchAll(/(?:^|[\s,;:])(?:le|par)\s+/gi)].at(-1);
  const perUnit = per ? unitOf(text.slice(per.index + per[0].length), { loneMetre: true }) : null;
  if (perUnit) return perUnit;

  const slashed = /^(.*?)(\s*)\/(\s*)([^/()]{1,24}?)$/.exec(text);
  if (!slashed || measureBefore(slashed[1])) return null;
  // A slash glued to the words on both sides makes one token (« date/heure »): only a unit's symbol closes it
  // (« Plinthe/ml »), never a unit written out in full, which is a word of the designation.
  const glued = /\p{L}$/u.test(slashed[1]) && slashed[2] === "" && slashed[3] === "";
  if (glued && !UNIT_SYMBOL.test(slashed[4].trim())) return null;
  return unitOf(slashed[4], { loneMetre: false });
}

/** How a unit is abbreviated: three letters at most, with its power (« ml », « u », « m² », « fft »). */
const UNIT_SYMBOL = /^[\p{L}°]{1,3}[²³23]?$/u;

/** Physical measures the referential does not price but that make a slash a ratio on their own (« kW/h », « bar/m »). */
const OTHER_MEASURES = new Set(["mm", "cm", "dm", "km", "w", "kw", "mw", "wh", "kwh", "bar", "mbar", "pa", "kpa", "s", "min", "mn"]);

const NUMBER = /^\d+(?:[.,]\d+)?$/;
/** A short symbol of measure, known or not: « m³ », « m3 », « dm³ », « gal », « kW », « l ». */
const SYMBOL = /^[\p{L}°]{1,4}[²³23]?$/u;

/**
 * Whether the text before a slash ends with a measure, which makes the slash a ratio: a number glued to a symbol
 * (« 25m3 », « 12gal »), a number then a symbol (« 25 dm³ », « 12 gal »), or a unit alone (« m³ », « kg », « kW »),
 * parentheses aside (« (25 m³) »). A bare number (« 28 », « 100 ») or a word (« Plinthe ») is none.
 */
function measureBefore(text: string): boolean {
  const words = text.trim().split(/\s+/).map((word) => word.replace(/^[([]+|[)\]]+$/g, "")).filter(Boolean);
  const last = words.at(-1) ?? "";
  const glued = /^(\d+(?:[.,]\d+)?)(.+)$/.exec(last);
  if (glued && SYMBOL.test(glued[2])) return true;
  if (SYMBOL.test(last) && NUMBER.test(words.at(-2) ?? "")) return true;
  if (!SYMBOL.test(last)) return false;
  const folded = last.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  return OTHER_MEASURES.has(folded) || normalizeMeasurementUnit(last).unitCode !== null;
}

function unitOf(stated: string, { loneMetre }: { loneMetre: boolean }): string | null {
  const raw = stated.trim();
  if (!raw) return null;
  // A number is never a unit; « m2 » and « m3 » are the only units written with a digit.
  if (/\d/.test(raw) && !/^m\s?[23]$/i.test(raw)) return null;
  // A lone capital letter names a thread, a shape or a tee (« (M) », « (T) »), not a unit, « U » aside.
  if (/^\p{Lu}$/u.test(raw) && raw !== "U") return null;
  if (raw === "m" && !loneMetre) return null;
  const code = normalizeMeasurementUnit(raw).unitCode;
  if (!code) return null;
  // An inch mark sizes a fitting (« 1/2" »): it is a dimension, never the unit an article is priced in.
  return MEASUREMENT_UNITS.find((unit) => unit.code === code)?.dimension === "inch" ? null : code;
}
