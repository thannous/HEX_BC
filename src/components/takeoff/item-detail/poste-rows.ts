import type { StateSignKind } from "@/components/ui/state-sign";
import type { AnalysisReview, AnalysisReviewEvidence } from "@/lib/takeoff/analysis-review";
import { itemTotalPlanCount, type ItemDetailLine, type ItemDetailLineRead } from "@/lib/takeoff/item-detail";
import { ITEM_DETAIL_OUTCOME_LABELS } from "@/lib/takeoff/item-detail-labels";
import { ITEM_DECISION_LABELS, describeItemLineState, formatItemQuantity } from "@/lib/takeoff/item-table-labels";
import { MANUAL_POSTE_REASON } from "@/lib/takeoff/manual-poste-contracts";

/**
 * A row of the list: the item, its state in words (the sign says it without colour) and its quantity, else « — ».
 * `plans`: how many plans that quantity adds up (itemTotalPlanCount); said under it from two on, so that the item's total
 * is never read as the plan shown's.
 */
export type ItemDetailPosteRow = { itemId: string; label: string; state: string; sign: StateSignKind | null; quantity: string | null;
  plans?: number;
  /**
   * A poste the member added on this plan (« Nouveau poste »): said under its quantity, « à la main ». A poste of the DPGF
   * used on a plan (« Utiliser ») is not one, though its answer there carries the same reason.
   */
  manual?: boolean; unit?: string | null; waitingUnit?: string | null };

/** The sign of an item's state: validated once accepted, entered by hand, to decide, or failed. */
export function itemDetailPosteSign(line: ItemDetailLine, decided: boolean): StateSignKind | null {
  if (decided && line.decision === "accepted") return "validated";
  if (decided && line.decision === "entered") return "manual";
  if (line.state === "failed") return "blocking";
  if ((decided && line.decision === "pending") || line.state === "uncertain") return "proposed";
  return null;
}

/** Preserve the order and separate earlier readings from the current plan's measurement state. */
export function posteRows({ shownLines, analysis, fresh, evidence, listTotal, showPosteDecision, outsideId, plan }: {
  shownLines: readonly ItemDetailLine[];
  analysis?: AnalysisReview;
  fresh: Record<string, ItemDetailLineRead | null>;
  evidence?: Record<string, AnalysisReviewEvidence>;
  listTotal: number | null;
  showPosteDecision: boolean;
  outsideId?: string;
  plan: string | null;
}) {
  // Group by the refreshed answers in one pass. They do not change the order of the frozen queue.
  const visibleLines: ItemDetailLine[] = [];
  const nonFound: ItemDetailLine[] = [];
  for (const entry of shownLines) {
    const current = analysis && entry.readings.find(({ planKey, answer }) =>
      planKey === analysis.planKey && answer?.jobId === analysis.jobId)?.answer;
    if (analysis && (current?.outcome ?? evidence?.[entry.itemId]?.outcome) === "not_found") nonFound.push(entry);
    else visibleLines.push(entry);
  }

  const rows: ItemDetailPosteRow[] = visibleLines.map((entry) => {
    const earlier = analysis && !entry.readings.some(({ answer }) => answer?.jobId === analysis.jobId);
    const historicalEntry = fresh[entry.itemId]?.evidence?.[entry.itemId] ?? evidence?.[entry.itemId];
    const quantity = earlier ? historicalEntry?.quantity && { quantity: historicalEntry.quantity.value, unit: historicalEntry.quantity.unit }
      : entry.observed;
    const state = earlier ? (historicalEntry ? ITEM_DETAIL_OUTCOME_LABELS[historicalEntry.outcome] : "Lecture antérieure")
      : analysis && entry.decision !== "none" ? ITEM_DECISION_LABELS[entry.decision] : describeItemLineState(entry);
    return { itemId: entry.itemId, label: entry.label, quantity: quantity ? formatItemQuantity(quantity.quantity, quantity.unit) : null,
      state: `${state}${entry.itemId === outsideId ? " - hors du filtre" : ""}`,
      // An earlier reading's quantity is that one plan's; the item's own is its total over the plans it adds up.
      plans: earlier ? 0 : itemTotalPlanCount(entry),
      unit: entry.expectedUnit,
      waitingUnit: !quantity && !entry.entry && entry.decision !== "set_aside" && entry.readings.some(({ answer, planKey }) =>
        answer?.reasonCode === MANUAL_POSTE_REASON && planKey === plan) ? entry.expectedUnit : null,
      manual: entry.origin === "manual" && entry.readings.some(({ answer }) => answer?.reasonCode === MANUAL_POSTE_REASON),
      sign: earlier ? null : itemDetailPosteSign(entry, Boolean(analysis) || showPosteDecision) };
  });
  // « N à décider » only when the whole list is read: a count of the pages read so far would mislead.
  const allRead = listTotal !== null && shownLines.length >= listTotal;
  // An old reading can share a poste with its replacement. Its current decision belongs to the new reading.
  const toDecide = allRead ? visibleLines.filter(({ decision, readings }) => decision === "pending" &&
    (!analysis || readings.some(({ planKey, answer }) => planKey === analysis.planKey && answer?.jobId === analysis.jobId))).length : 0;
  return { visibleLines, nonFound, rows, allRead, toDecide };
}
