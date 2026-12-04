import { compareQuantityPairs } from "./quantity-policy";
import { isTakeoffCountUnit, toUnitToken } from "./units";
import type { ItemTableLine } from "./item-table";
import { formatItemPercent, formatItemQuantity } from "./item-table-labels";

/**
 * What the takeoff measured on the plans, set beside what the DPGF planned, in Affaire → Métrés (TI-775): the plan
 * measures, the DPGF compares after. The gap shown is the reading minus the DPGF, on the reading (`observed`), never on
 * what an acceptance would retain: it stays the same before and after the member's decision. The gap that keeps a line
 * out of the bulk acceptance (`line.gap`, on what an acceptance would retain, and its SQL twin) is another rule.
 */

/** What the affaire's list was made from, as its latest revision records it (`takeoff_list_revisions.sources.kind`). */
export const ITEM_LIST_ORIGINS = ["dpgf", "template", "dossier", "other"] as const;
export type ItemListOrigin = (typeof ITEM_LIST_ORIGINS)[number];

/** A revision's recorded sources, read as the origin of the list; anything unknown (a pending source) is « other ». */
export function itemListOriginOf(sources: unknown): ItemListOrigin {
  const kind = sources && typeof sources === "object" && !Array.isArray(sources) ? (sources as { kind?: unknown }).kind : null;
  return kind === "dpgf" || kind === "template" || kind === "dossier" ? kind : "other";
}

export const ITEM_COMPARISON_LABELS = {
  measured: "Mesuré sur plan",
  reference: "Prévu à la DPGF",
  gap: "Écart",
  retained: "Retenu au devis",
  toVerify: "À vérifier",
  toDecide: "À décider",
  referenceMissing: "Quantité DPGF non renseignée",
  referenceAbsent: "Poste absent de la DPGF",
  examine: "Examiner l’écart",
} as const;

type ComparedLine = Pick<ItemTableLine, "state" | "observed" | "coverage" | "reference" | "expectedUnit" | "origin">;

export type ItemComparison = {
  /** value: the plans' reading; to_verify: a reading the plan leaves uncertain or unreadable; none: nothing measured. */
  measured: { kind: "value"; quantity: number; unit: string; partial: boolean } | { kind: "to_verify" } | { kind: "none" };
  /** value: the DPGF's quantity; missing: an item of the DPGF without one; absent: an item of a DPGF list not in it. */
  reference: { kind: "value"; quantity: number; unit: string | null; dpgfReference: string | null }
    | { kind: "missing" } | { kind: "absent" } | { kind: "none" };
  /** The reading minus the DPGF, in the reading's unit; null when the two cannot be compared. */
  gap: { quantity: number; unit: string; percent: number | null; requiresReview: boolean } | null;
};

const SCALE = 1e6;

/** Two units that measure the same thing the same way (« m » and « ml », « u » and « pce »). */
export function sameMeasureUnit(left: string | null, right: string | null) {
  if (!left?.trim() || !right?.trim()) return false;
  const token = (unit: string) => {
    const value = toUnitToken(unit);
    return value === "ml" ? "m" : isTakeoffCountUnit(unit) ? "u" : value;
  };
  return token(left) === token(right);
}

/**
 * The comparison of one line. `wholeAffaire`: the line covers every plan the item was asked about (the affaire's
 * scope); a line read on one plan is another perimeter than the DPGF's and has no gap.
 */
export function itemComparison(line: ComparedLine, options: { listOrigin?: ItemListOrigin | null; wholeAffaire: boolean }): ItemComparison {
  const measured: ItemComparison["measured"] = line.state === "uncertain" ? { kind: "to_verify" }
    : line.observed ? { kind: "value", ...line.observed } : { kind: "none" };
  const reference: ItemComparison["reference"] = line.reference
    ? { kind: "value", quantity: line.reference.quantity, unit: line.expectedUnit, dpgfReference: line.reference.dpgfReference }
    : line.origin === "dpgf" ? { kind: "missing" }
      : options.listOrigin === "dpgf" ? { kind: "absent" } : { kind: "none" };
  const complete = line.coverage.expected > 0 && line.coverage.answered === line.coverage.expected;
  if (!options.wholeAffaire || measured.kind !== "value" || measured.partial || !complete || reference.kind !== "value"
    || reference.quantity < 0 || !sameMeasureUnit(measured.unit, reference.unit)) {
    return { measured, reference, gap: null };
  }
  const quantity = (Math.round(measured.quantity * SCALE) - Math.round(reference.quantity * SCALE)) / SCALE;
  const pair = compareQuantityPairs([{ reference: reference.quantity, measured: measured.quantity }])!;
  return { measured, reference, gap: { quantity, unit: measured.unit,
    percent: reference.quantity > 0 ? Math.round(quantity / reference.quantity * 100 * 100) / 100 : null,
    requiresReview: pair.requiresReview } };
}

/** « 10 m de plus », « 20 m de moins », « Aucun écart »: the quantity first. */
export function describeItemGap(gap: NonNullable<ItemComparison["gap"]>) {
  if (gap.quantity === 0) return "Aucun écart";
  return `${formatItemQuantity(Math.abs(gap.quantity), gap.unit)} de ${gap.quantity > 0 ? "plus" : "moins"}`;
}

/** The gap's percentage, said after its quantity; null without a DPGF quantity to divide by, or without a gap. */
export function describeItemGapPercent(gap: NonNullable<ItemComparison["gap"]>) {
  return gap.percent === null || gap.quantity === 0 ? null : formatItemPercent(gap.percent);
}

/** What the « Prévu à la DPGF » cell says: the quantity, or why there is none. */
export function describeItemReference(reference: ItemComparison["reference"]) {
  switch (reference.kind) {
    case "value": return formatItemQuantity(reference.quantity, reference.unit);
    case "missing": return ITEM_COMPARISON_LABELS.referenceMissing;
    case "absent": return ITEM_COMPARISON_LABELS.referenceAbsent;
    case "none": return null;
  }
}
