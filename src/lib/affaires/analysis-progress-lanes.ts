import "server-only";

import { AFFAIRE_INTAKE_ANALYSIS_STALE_MS, AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE } from "@/lib/affaires/intake";

/** Ends of the last 24 hours are discoverable. */
export const ANALYSIS_PROGRESS_HISTORY_WINDOW_MS = 24 * 60 * 60_000;
// Standalone work is discoverable after a recent update, including a retry of an
// old job. A dormant standalone job remains available in its affaire.
const STANDALONE_ACTIVITY_WINDOW_MS = 7 * ANALYSIS_PROGRESS_HISTORY_WINDOW_MS;

/** The instants that bound the poll's lanes, from the instant of the read. */
export function analysisProgressWindows(now: number) {
  return {
    cutoff: new Date(now - ANALYSIS_PROGRESS_HISTORY_WINDOW_MS).toISOString(),
    activityCutoff: new Date(now - STANDALONE_ACTIVITY_WINDOW_MS).toISOString(),
    staleBefore: new Date(now - AFFAIRE_INTAKE_ANALYSIS_STALE_MS).toISOString(),
    staleNoticeSince: new Date(now - ANALYSIS_PROGRESS_HISTORY_WINDOW_MS - AFFAIRE_INTAKE_ANALYSIS_STALE_MS).toISOString(),
  };
}
export type AnalysisProgressWindows = ReturnType<typeof analysisProgressWindows>;

export const DOCUMENT_COLUMNS = "id, classification_status, classified_at, updated_at, created_at, issues, created_by, proposal_at:extracted_metadata->aiCategoryProposal->>analyzedAt, project:estimate_projects!affaire_intake_documents_project_id_fkey!inner(id,name)";

/** The disjunction of the live or the ended document lane. */
export function documentLaneFilter(live: boolean, { cutoff, staleBefore, staleNoticeSince }: AnalysisProgressWindows) {
  const reanalysisMarker = `{"${AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE}"}`;
  // The two reads leave room for live work even when the completion page is full.
  return live
    ? `classification_status.eq.queued,and(updated_at.gte.${staleBefore},or(classification_status.eq.processing,issues.cs.${reanalysisMarker}))`
    : `and(classification_status.in.(classified,ambiguous,failed),issues.not.cs.${reanalysisMarker},updated_at.gt.${cutoff}),and(updated_at.gte.${staleNoticeSince},updated_at.lt.${staleBefore},or(classification_status.eq.processing,issues.cs.${reanalysisMarker}))`;
}

/** The launch request columns the poll presents, without its jobs and its affaire. */
export const REQUEST_COLUMNS = "id, origin, intent, state, reason_code, payer_id, confirmed_by, created_at, updated_at, admitted_at, closed_at, outcome, completion_event_id, units_expected, units_succeeded, units_failed, units_canceled";
export const REQUEST_REASON_FILTER = "reason_code.is.null,reason_code.neq.ANALYSIS_NOT_REQUESTED";
const LIVE_REQUEST_FILTER = "state.in.(evaluating,not_eligible,blocked,admitted)";
const endedRequestFilter = (cutoff: string) => `and(state.eq.closed,closed_at.gt.${cutoff}),and(state.eq.superseded,updated_at.gt.${cutoff})`;

/** The disjunction of the live lane, the ended lane, or both lanes of launch requests. */
export function requestLaneFilter(lane: "live" | "ended" | "both", { cutoff }: Pick<AnalysisProgressWindows, "cutoff">) {
  if (lane === "live") return LIVE_REQUEST_FILTER;
  if (lane === "ended") return endedRequestFilter(cutoff);
  return `${LIVE_REQUEST_FILTER},${endedRequestFilter(cutoff)}`;
}
