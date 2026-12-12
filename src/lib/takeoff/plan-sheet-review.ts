import type { PlanFilter, PlanSort } from "./plan-review-navigation";
import { planReadingState, type PlanSheet } from "./plan-sheet";
import { listMismatchesPlan, type FindsView } from "./unlisted-finds";

type Notice = FindsView["notices"][number];

/** The list can have several readings of one plan. Its mismatch rule applies to one
 * complete reading at a time, never to the sum of those readings or to the current list size. */
export function planReviewRows(sheet: PlanSheet, notices: Notice[]) {
  const mismatches = new Map<string, Notice>();
  const truncated = new Set<string>();
  for (const notice of notices) {
    if (listMismatchesPlan(notice) && !mismatches.has(notice.planKey)) mismatches.set(notice.planKey, notice);
    if (notice.truncated) truncated.add(notice.planKey);
  }
  return sheet.rows.map((row) => {
    const state = planReadingState(row.attempts);
    const mismatch = mismatches.get(row.key);
    const incomplete = truncated.has(row.key);
    const revision = state.effective?.revision;
    return {
      row, ...state, mismatch, incomplete,
      alert: Boolean(mismatch || incomplete || state.failures.length || row.uncertainCoverage),
      outdated: revision != null && sheet.revision !== null && sheet.revision > revision,
      remaining: state.effective ? row.pending : null,
    };
  });
}

export type ReviewRow = ReturnType<typeof planReviewRows>[number];

export function visiblePlanRows(plans: ReviewRow[], filter: PlanFilter, sort: PlanSort) {
  // Retain the server's floor/zone order for ties. Never reorder the source used by « Tout relire ».
  const rows = plans.filter((plan) => filter === "all" || (filter === "alerts" ? plan.alert : (plan.remaining ?? 0) > 0));
  if (sort === "remaining") rows.sort((a, b) => (b.remaining ?? -1) - (a.remaining ?? -1));
  if (sort === "alerts") rows.sort((a, b) => Number(b.alert) - Number(a.alert));
  return rows;
}
