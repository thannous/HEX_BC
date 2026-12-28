import { ITEM_AGGREGATE_STATES, type ItemAggregateState } from "./item-answer-aggregation";
import type { ItemAnswerAnomaly, ItemIneligibility, ItemLineDecision, ItemSetAsideReason, ItemTableLine } from "./item-table";
import type { TakeoffUnitState } from "./launch-request-coverage";
import { sameTakeoffDpgfUnit } from "./dpgf-unit";
import { describePosteStatus, describeStoredPosteReason } from "./poste-aggregation";
import { HAND_ANALYSIS_ITEM_STATE, HAND_ANALYSIS_REASON } from "./hand-analysis-contracts";
import { COUNT_FORMAT, QUANTITY_FORMAT as quantityFormat } from "@/lib/format/fr";

/** The words of the table of items, in French: every code its contract carries has its label here, never on screen as is. */

/** The item's state, in the reading's words (describePosteStatus). */
export const ITEM_STATE_LABELS = Object.fromEntries(ITEM_AGGREGATE_STATES.map((state) => [state, describePosteStatus(state)])) as
  Record<ItemAggregateState, string>;

type StatedLine = Pick<ItemTableLine, "state"> & { readings?: ReadonlyArray<{ answer?: { reasonCode: string | null } | null }> };

/**
 * A line whose every answer is a plan opened for measuring by hand (« Mesurer ce plan à la main »), nothing measured yet:
 * no reading doubted it, it waits for the member's marks or tracés.
 */
export function isHandMeasureLine(line: StatedLine) {
  const answers = (line.readings ?? []).flatMap(({ answer }) => answer ? [answer] : []);
  return line.state === "uncertain" && answers.length > 0 && answers.every(({ reasonCode }) => reasonCode === HAND_ANALYSIS_REASON);
}

/** The line's state in French: « À mesurer à la main » for a line opened by hand, never a reading's « incertain ». */
export function describeItemLineState(line: StatedLine) {
  return isHandMeasureLine(line) ? HAND_ANALYSIS_ITEM_STATE : ITEM_STATE_LABELS[line.state];
}

export const ITEM_DECISION_LABELS: Record<ItemLineDecision, string> = {
  pending: "À décider",
  accepted: "Accepté",
  set_aside: "Écarté",
  entered: "Saisi",
  none: "Rien à décider",
};

export const ITEM_SET_ASIDE_REASON_LABELS: Record<ItemSetAsideReason, string> = {
  out_of_scope: "Hors périmètre",
  duplicate: "Doublon",
  reading_error: "Erreur de lecture",
  other: "Autre",
};

export const ITEM_ANOMALY_LABELS: Record<ItemAnswerAnomaly, string> = {
  hypothesis: "Hypothèse",
  low_confidence: "Confiance faible",
  missing_evidence: "Preuve localisée manquante",
  rule_failed: "Contrôle en échec",
  rules_stale: "Contrôles à recalculer",
  alert: "Alerte à trancher",
  unit_mismatch: "Unité différente de l'unité attendue",
};

/** Why a gesture leaves a line out, as the confirmation lists it. */
export const ITEM_INELIGIBILITY_LABELS: Record<ItemIneligibility, string> = {
  not_measured: "pas mesuré",
  coverage_incomplete: "des plans restent à lire",
  anomaly: "à vérifier ligne à ligne",
  dpgf_gap: "écart de la quantité à retenir à la DPGF à vérifier",
  unit_conflict: "unités différentes selon les plans",
  already_decided: "déjà décidé",
  quantity_choice: "choisir la quantité sur le plan",
  entered: "quantité saisie",
  no_answer: "aucune lecture à écarter",
  already_set_aside: "déjà écarté",
  not_set_aside: "pas écarté",
  not_entry_state: "ni non trouvé ni incertain",
  no_entry_to_include: "aucune hypothèse à inclure",
  reading: "en lecture",
  no_plan: "aucun plan à lire",
  sent: "plan déjà envoyé au devis",
};

export const ITEM_UNIT_STATE_LABELS: Record<TakeoffUnitState, string> = {
  queued: "En attente de lecture",
  running: "En lecture",
  succeeded: "Lu",
  failed: "Lecture en échec",
  canceled: "Lecture arrêtée",
  not_started: "Non lu",
};

/** A reason code of a line (item-table.ts), in French; a code of the reading the table does not know is said generically. */
export function itemReasonLabel(reason: string): string {
  if (reason.startsWith("anomaly:")) {
    return ITEM_ANOMALY_LABELS[reason.slice("anomaly:".length) as ItemAnswerAnomaly] ?? "À vérifier";
  }
  if (reason === `answer_reason:${HAND_ANALYSIS_REASON}`) return HAND_ANALYSIS_ITEM_STATE;
  if (reason.startsWith("answer_reason:")) return describeStoredPosteReason(reason.slice("answer_reason:".length)) ?? "Motif de la lecture";
  switch (reason) {
    case "dpgf_gap": return ITEM_RETAINED_GAP_LABEL;
    case "unit_conflict": return "Unités différentes selon les plans";
    case "quantity_choice": return "Choisir la quantité sur le plan";
    case "hypothesis_to_include": return "Hypothèse saisie, à inclure";
    case "unreadable_pages": return "Pages illisibles";
    case "reading_ended": return "Un plan n'a pas répondu";
    case "sent": return "Plan déjà envoyé au devis";
    default: return "À vérifier";
  }
}

/**
 * The gap that keeps a line out of the bulk acceptance (`line.gap`): the quantity an acceptance would retain against the
 * DPGF, never the reading's gap shown in the « Écart » column (item-comparison.ts). It never goes by « Écart » alone.
 */
export const ITEM_RETAINED_GAP_LABEL = "Quantité à retenir : écart à la DPGF à vérifier";
/** The filter on that gap, and its one option. */
export const ITEM_RETAINED_GAP_FILTER = { label: "Quantité à retenir : écart DPGF", review: "À vérifier (> 1 %)" } as const;

/**
 * A gap to the DPGF in the words every screen says it with (N60), the quantity first: « 10 ml de plus · +100 % »,
 * « 2 u de moins », « Aucun écart ». `percent`: null without a DPGF quantity to divide by.
 */
export function describeDpgfGap(quantity: number, unit: string | null, percent: number | null) {
  if (quantity === 0) return "Aucun écart";
  const words = `${formatItemQuantity(Math.abs(quantity), unit)} de ${quantity > 0 ? "plus" : "moins"}`;
  return percent === null ? words : `${words}, soit ${formatItemPercent(percent)}`;
}

/**
 * The gap of `quantity` to the DPGF's `reference`, both in `unit`, at the precision quantities are shown and with the
 * percentage the table computes (item-comparison.ts).
 */
export function describeDpgfGapBetween(quantity: number, reference: number, unit: string | null) {
  const gap = Math.round((quantity - reference) * 1e3) / 1e3;
  return describeDpgfGap(gap, unit, reference > 0 && gap !== 0 ? Math.round(gap / reference * 100 * 100) / 100 : null);
}

/**
 * That gap's figure, « 10 ml de plus · +100 % », in the DPGF's unit (`expectedUnit`); null when the quantity to retain is
 * in a unit the referential codes otherwise (12 u against 1 ens, 30 m against 10 m2): the guard still reads the gap, the
 * screen says no figure between two units.
 */
export function describeItemRetainedGap(gap: NonNullable<ItemTableLine["gap"]>, expectedUnit: string | null) {
  const unit = gap.unit ?? null;
  if (unit !== null && !sameTakeoffDpgfUnit(unit, expectedUnit)) return null;
  return describeDpgfGap(gap.quantity, expectedUnit, gap.percent);
}

/**
 * That gap is to verify while the poste waits for a decision: once its measure is retained (« J’ai vérifié l’écart à la
 * DPGF. »), entered or set aside, the gap is still said, no longer an alert (N60). The Atelier's review signs it the same.
 * The table's filter keeps reading `requiresReview` alone, the decision being a filter of its own.
 */
export function itemGapToVerify(line: Pick<ItemTableLine, "gap" | "decision">) {
  return line.decision === "pending" && line.gap?.requiresReview === true;
}

/** A reason of a line, with the figure of the gap of the quantity to retain when that is the reason and it has one. */
export function itemLineReasonLabel(reason: string, line: Pick<ItemTableLine, "gap" | "expectedUnit">) {
  const figure = reason === "dpgf_gap" && line.gap ? describeItemRetainedGap(line.gap, line.expectedUnit) : null;
  return reason !== "dpgf_gap" ? itemReasonLabel(reason) : figure ? `${ITEM_RETAINED_GAP_LABEL} (${figure})` : ITEM_RETAINED_GAP_LABEL;
}

/** A reason that keeps the line out of the bulk acceptance: said in orange, the colour of what blocks. */
export function itemReasonBlocks(reason: string): boolean {
  return reason.startsWith("anomaly:") || reason === "dpgf_gap" || reason === "unit_conflict";
}

export const formatItemQuantity = (quantity: number, unit: string | null) =>
  `${quantityFormat.format(quantity)}${unit ? ` ${unit}` : ""}`;

// Preserve every significant digit of the number carried by the review command.
const entryFormat = new Intl.NumberFormat("fr-FR", { maximumSignificantDigits: 21 });
export const formatEntryQuantity = (quantity: number, unit: string) => `${entryFormat.format(quantity)} ${unit}`;

const percentFormat = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2, signDisplay: "exceptZero" });
export const formatItemPercent = (percent: number) => `${percentFormat.format(percent)} %`;

export const formatItemCount = (count: number, one: string, many: string) =>
  `${COUNT_FORMAT.format(count)} ${count > 1 ? many : one}`;

/**
 * What a change of an entry's scope did, in the history's words: the history lists it so, and the screen that made the
 * gesture says it so, in place of what it said of the gesture before.
 */
export const ITEM_ENTRY_SCOPE_DONE = {
  attach: "Saisie rattachée au plan",
  withdraw: "Saisie de l'affaire retirée",
  replace: "Saisie du plan remplacée",
} as const;
