import { sameTakeoffDpgfUnit } from "./dpgf-unit";
import type { ItemTableLine } from "./item-table";
import { describeDpgfGap, formatItemPercent, formatItemQuantity } from "./item-table-labels";

/**
 * What the takeoff measured on the plans, set beside what the DPGF planned, in Affaire → Métrés (TI-775): the plan
 * measures, the DPGF compares after. The gap shown is the reading minus the DPGF, on the reading (`observed`), never on
 * what an acceptance would retain: it stays the same before and after the member's decision, and it alerts nobody. The
 * gap that keeps a line out of the bulk acceptance (`line.gap`, on the quantity an acceptance would retain, and its SQL
 * twin) is another rule, said under another name (ITEM_RETAINED_GAP_LABEL).
 */

/** What the affaire's list was made from, as its latest revision records it (`takeoff_list_revisions.sources.kind`). */
export const ITEM_LIST_ORIGINS = ["dpgf", "template", "dossier", "other"] as const;
export type ItemListOrigin = (typeof ITEM_LIST_ORIGINS)[number];

/** A revision's recorded sources, read as the origin of the list; anything unknown (a pending source) is « other ». */
export function itemListOriginOf(sources: unknown): ItemListOrigin {
  const kind = sources && typeof sources === "object" && !Array.isArray(sources) ? (sources as { kind?: unknown }).kind : null;
  return kind === "dpgf" || kind === "template" || kind === "dossier" ? kind : "other";
}

/** The retained quantity includes this poste’s vertical part, independently of its status in each draft. */
export const ITEM_VERTICAL_PART_SUFFIX = "dont liaisons verticales";

export const ITEM_COMPARISON_LABELS = {
  measured: "Mesuré sur plan",
  reference: "Prévu à la DPGF",
  gap: "Écart",
  retained: "Quantité retenue",
  toVerify: "À vérifier",
  toDecide: "À décider",
  referenceMissing: "Quantité DPGF non renseignée",
  referenceAbsent: "Poste absent de la DPGF",
  examine: "Examiner l’écart",
  /** When the list has no DPGF quantity to compare with, said once above the table. */
  noDpgfList: "Cette liste ne vient pas d’une DPGF : aucune quantité prévue à comparer.",
  noDpgfListWithReferences: "Cette liste ne vient pas d’une DPGF : seuls les postes qui portent une quantité prévue sont comparés.",
} as const;

type ComparedLine = Pick<ItemTableLine, "state" | "observed" | "coverage" | "reference" | "expectedUnit" | "origin">;

export type ItemComparison = {
  /** value: the plans' reading; to_verify: a reading the plan leaves uncertain or unreadable; none: nothing measured. */
  measured: { kind: "value"; quantity: number; unit: string; partial: boolean } | { kind: "to_verify" } | { kind: "none" };
  /** value: the DPGF's quantity; missing: an item of the DPGF without one; absent: an item of a DPGF list not in it. */
  reference: { kind: "value"; quantity: number; unit: string | null; dpgfReference: string | null }
    | { kind: "missing" } | { kind: "absent" } | { kind: "none" };
  /** The reading minus the DPGF, in the reading's unit, at the precision shown; null when the two cannot be compared. */
  gap: { quantity: number; unit: string; percent: number | null } | null;
  /** Why there is no gap, null with one: « no comparison possible » is said, never read as « no gap » (TI-854). */
  unavailable: ItemGapUnavailable | null;
};

/**
 * Why a line has no gap to the DPGF, the first that holds: nothing planned to compare with (the DPGF's item without a
 * quantity, an item the DPGF does not hold, a list that comes from no DPGF), a line read on one plan (another perimeter
 * than the DPGF's), a reading to verify, nothing measured, plans still to read, two units, a quantity no gap is read on.
 */
export const ITEM_GAP_UNAVAILABLE = ["reference_missing", "reference_absent", "no_reference", "plan_scope", "to_verify",
  "not_measured", "incomplete", "unit", "unreadable"] as const;
export type ItemGapUnavailable = (typeof ITEM_GAP_UNAVAILABLE)[number];

/** Each reason in a few words, said in the « Écart » cell of a table or of a poste's panel in place of a figure. */
const ITEM_GAP_UNAVAILABLE_LABELS: Record<ItemGapUnavailable, string> = {
  reference_missing: "DPGF sans quantité",
  reference_absent: "Absent de la DPGF",
  no_reference: "Sans DPGF",
  plan_scope: "Sur l’affaire entière",
  to_verify: "Mesure à vérifier",
  not_measured: "Non mesuré",
  incomplete: "Mesure partielle",
  unit: "Unités différentes",
  unreadable: "Non comparable",
};

/** Why no gap is shown. */
export function describeItemGapUnavailable(reason: ItemGapUnavailable) {
  return ITEM_GAP_UNAVAILABLE_LABELS[reason];
}

/** The precision quantities are shown at (QUANTITY_FORMAT): a gap below it is no gap. */
const SHOWN = 1e3;
const shown = (quantity: number) => Math.round(quantity * SHOWN) / SHOWN;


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
  const unavailable: ItemGapUnavailable | null = reference.kind === "missing" ? "reference_missing"
    : reference.kind === "absent" ? "reference_absent"
      : reference.kind === "none" ? "no_reference"
        : !options.wholeAffaire ? "plan_scope"
          : measured.kind === "to_verify" ? "to_verify"
            : measured.kind === "none" ? "not_measured"
              : measured.partial || !complete ? "incomplete"
                : !Number.isFinite(measured.quantity) || !Number.isFinite(reference.quantity) || measured.quantity < 0
                  || reference.quantity < 0 ? "unreadable"
                  : !sameTakeoffDpgfUnit(measured.unit, reference.unit) ? "unit" : null;
  if (unavailable || measured.kind !== "value" || reference.kind !== "value") {
    return { measured, reference, gap: null, unavailable: unavailable ?? "unreadable" };
  }
  const quantity = shown(measured.quantity - reference.quantity);
  return { measured, reference, unavailable: null, gap: { quantity, unit: measured.unit,
    percent: reference.quantity > 0 && quantity !== 0 ? Math.round(quantity / reference.quantity * 100 * 100) / 100 : null } };
}

/**
 * « Examiner l’écart » is offered when a gap is said on screen: the reading's gap to the DPGF, not nil at the precision
 * shown, or the gap of the quantity to retain (`line.gap`) when the guard asks for its review (over 1 %).
 */
export function hasItemGapToExamine(line: Pick<ItemTableLine, "gap">, comparison: ItemComparison) {
  return (comparison.gap !== null && comparison.gap.quantity !== 0) || line.gap?.requiresReview === true;
}

/** « 10 m de plus », « 20 m de moins », « Aucun écart »: the quantity first. */
export function describeItemGap(gap: NonNullable<ItemComparison["gap"]>) {
  return describeDpgfGap(gap.quantity, gap.unit, null);
}

/** The gap whole, « 10 m de plus · +100 % », as the table's « Écart » column and the poste's detail say it. */
export function describeItemGapFigure(gap: NonNullable<ItemComparison["gap"]>) {
  return describeDpgfGap(gap.quantity, gap.unit, gap.percent);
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

type ProofReading = { answer: { observations: ReadonlyArray<{ role: string; page: number | null; row: { isExcluded: boolean } | null;
  vectorItemId?: string | null }> } | null; decision: { kind: string } | null };

/**
 * The observation « Voir page N » opens, the same in the table and in the detail: on an answer that is not set aside, a
 * paginated contribution that counts (its row not excluded) first, otherwise the first paginated observation.
 */
export function itemProofObservation<R extends ProofReading>(readings: readonly R[]) {
  const kept = readings.filter(({ answer, decision }) => answer && decision?.kind !== "set_aside");
  const find = (keep: (observation: NonNullable<R["answer"]>["observations"][number]) => boolean) => {
    for (const reading of kept) {
      const observation = reading.answer!.observations.find((entry) => entry.page !== null && keep(entry));
      if (observation) return { reading, observation: observation as NonNullable<R["answer"]>["observations"][number] & { page: number } };
    }
    return null;
  };
  return find(({ role, row }) => role === "contribution" && !row?.isExcluded) ?? find(() => true);
}

/**
 * The page « Voir page N » opens, the same in the table and in the detail, never on an answer set aside: the first page
 * of a verified count of marks (`observation` null), unless an observation of those answers carries a vector reference,
 * which the workshop shows; otherwise the observation `itemProofObservation` chooses.
 */
export function itemProofPage<R extends ProofReading & { verifiedMarks?: { pages: readonly number[] } | null }>(readings: readonly R[]) {
  const kept = readings.filter(({ answer, decision }) => answer && decision?.kind !== "set_aside");
  const vector = kept.some(({ answer }) => answer!.observations.some(({ page, vectorItemId }) => page !== null && vectorItemId));
  const counted = vector ? undefined : kept.find(({ verifiedMarks }) => verifiedMarks?.pages.length);
  if (counted) return { reading: counted, page: counted.verifiedMarks!.pages[0], observation: null };
  const found = itemProofObservation(kept);
  return found ? { reading: found.reading, page: found.observation.page, observation: found.observation } : null;
}
