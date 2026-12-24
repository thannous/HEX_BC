import { isTakeoffAreaToken, toUnitToken } from "@/lib/takeoff/units";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";

/** TI-680: percentage of the reference of this estimate line, never the whole project. */
export const QUANTITY_REVIEW_PERCENT = 1;

export type QuantityPair = { reference: number; measured: number };

/** Only real pairs: a total DPGF reference must not be distributed over invented segments. */
export function compareQuantityPairs(pairs: readonly QuantityPair[]) {
  if (pairs.length === 0) return null;
  let reference = 0;
  let measured = 0;
  let priced = 0;
  let absoluteGap = 0;
  for (const pair of pairs) {
    if (!Number.isFinite(pair.reference) || !Number.isFinite(pair.measured) || pair.reference < 0 || pair.measured < 0) {
      throw new Error("Quantités comparées invalides.");
    }
    reference += pair.reference;
    measured += pair.measured;
    priced += Math.max(pair.reference, pair.measured);
    absoluteGap += Math.abs(pair.measured - pair.reference);
  }
  const percentGap = reference > 0 ? absoluteGap / reference * 100 : null;
  return { reference, measured, priced, absoluteGap, percentGap,
    requiresReview: absoluteGap > reference * QUANTITY_REVIEW_PERCENT / 100 + 1e-9 };
}

export const SURFACE_BASES = { net_floor: "Sol net", shab: "SHAB", equipped: "Surface équipée", other: "Autre base" } as const;
export type SurfaceBasis = keyof typeof SURFACE_BASES;

function normalized(text: string) {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export function surfaceBasisMentions(text: string): SurfaceBasis[] {
  return readSurfaceBases(normalized(text));
}

function readSurfaceBases(plain: string): SurfaceBasis[] {
  const mentions: SurfaceBasis[] = [];
  if (/\bshab\b|\bsurface\s+habitable\b/.test(plain)) mentions.push("shab");
  if (/\bsol\s+net\b|\bsurface\s+nette\s+(?:au|de)\s+sol\b/.test(plain)) mentions.push("net_floor");
  if (/\bsurface\s+(?:reellement\s+)?equipee\b/.test(plain)) mentions.push("equipped");
  if (/\bsurface\s+(?:utile|brute|de\s+plancher)\b/.test(plain)) mentions.push("other");
  return mentions;
}

/** A bare room name or m² does not establish the basis of its printed area. */
export function surfaceBasis(text: string): SurfaceBasis | null {
  const [basis, conflictingBasis] = surfaceBasisMentions(text);
  return conflictingBasis ? null : basis ?? null;
}

/** Default belongs to the priced work. The area of a heated floor is its equipped area. */
export function surfaceLineBasis(designation: string): SurfaceBasis | null {
  const plain = normalized(designation);
  const floor = /\bchapes?\b|\brevetements?\s+(?:de\s+)?sol\b|\bcarrelages?\b|\bparquets?\b|^surface\s+[«"]/.exec(plain);
  const heating = /\bplanchers?\s+chauffants?\b/.exec(plain);
  if (heating && (!floor || heating.index < floor.index)) return "equipped";
  const [explicit, conflictingBasis] = readSurfaceBases(plain);
  if (explicit) return conflictingBasis ? null : explicit;
  return floor ? "net_floor" : null;
}

export type EquippedSurfaceSource = {
  designation: string;
  unit: string;
  equipped_surface?: true;
  rule_results?: readonly ({ rule: string; details?: { expected_basis?: SurfaceBasis } } | null)[] | null;
};

/** The areas an equipped surface is asked in: the units takeoff_internal.requires_equipped_surface reads in the database. */
export function isEquippedSurfaceUnit(unit: string) {
  return isTakeoffAreaToken(unit) || isSquareMetres(unit);
}

export function requiresEquippedSurface(item: EquippedSurfaceSource) {
  return isEquippedSurfaceUnit(item.unit) && (item.equipped_surface === true
    || surfaceLineBasis(item.designation) === "equipped"
    || item.rule_results?.some(entry => entry?.rule === "area_printed" && entry.details?.expected_basis === "equipped") === true);
}

/** A vector contour and an area label are both measured in square metres. */
export function isSquareMetres(unit: string) {
  const token = toUnitToken(unit);
  return token === "m2" || token === "sqm" || normalizeMeasurementUnit(unit).unitCode === "m2";
}

export function supportsPrintedAreaComparison(scaleStatus: string | undefined) {
  return scaleStatus === "verified" || scaleStatus === "format" || scaleStatus === "calibrated";
}
