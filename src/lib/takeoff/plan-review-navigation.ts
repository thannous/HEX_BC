import type { PlanAnchor } from "./plan-reading-provenance";
import { UUID_PATTERN } from "@/lib/value-guards";
import { atelierAnalysisReturnHref, TAKEOFF_ANALYSIS_PARAM } from "./atelier-proof";
import { PLAN_REVIEW_CONTEXT_PARAMS, takeoffReviewHref } from "./review-href";

const SELECTION = PLAN_REVIEW_CONTEXT_PARAMS.selection;
const RETURN_QUERY = PLAN_REVIEW_CONTEXT_PARAMS.returnQuery;
export const PLAN_REVIEW_RESUME_ITEM = PLAN_REVIEW_CONTEXT_PARAMS.resumeItem;
export const PLAN_REVIEW_RETURN_JOB = "planSuivi";
export const PLAN_SHEET_PENDING = "plansAVerifier";
const PLAN_SHEET_ALERTS = "plansAnomalies";
const PLAN_SHEET_SORT = "triPlans";
export type PlanFilter = "all" | "pending" | "alerts";
export type PlanSort = "level" | "remaining" | "alerts";
export const PLAN_REVIEW_RETURN_FILE = "copieSuivie";

export const TAKEOFF_ACTIVITY_FILTER_KEYS = ["version", "lot", "planSet", "status", "level", "period"] as const;
const RETURN_FILTERS = ["tab", ...TAKEOFF_ACTIVITY_FILTER_KEYS, "request", "job", "offset", "ends", "postes"] as const;
type Progress = { jobId: string; itemId: string };
const unavailableStorage = new Map<string, Progress>();

export function planSheetView(query: Pick<URLSearchParams, "getAll">): { filter: PlanFilter; sort: PlanSort } {
  const pending = query.getAll(PLAN_SHEET_PENDING);
  const alerts = query.getAll(PLAN_SHEET_ALERTS);
  const order = query.getAll(PLAN_SHEET_SORT);
  return {
    filter: pending.length === 1 && pending[0] === "1" && !alerts.length ? "pending"
      : alerts.length === 1 && alerts[0] === "1" && !pending.length ? "alerts" : "all",
    sort: order.length !== 1 ? "level" : order[0] === "postes" ? "remaining" : order[0] === "anomalies" ? "alerts" : "level",
  };
}

export function setPlanSheetView(query: URLSearchParams, { filter, sort }: ReturnType<typeof planSheetView>) {
  query.delete(PLAN_SHEET_PENDING);
  query.delete(PLAN_SHEET_ALERTS);
  query.delete(PLAN_SHEET_SORT);
  if (filter === "pending") query.set(PLAN_SHEET_PENDING, "1");
  if (filter === "alerts") query.set(PLAN_SHEET_ALERTS, "1");
  if (sort !== "level") query.set(PLAN_SHEET_SORT, sort === "remaining" ? "postes" : "anomalies");
}

/** A link of the Métrés page with the plans' filter and sort as they are now: filtering the sheet moves the address alone. */
export function planSheetHref(href: string, search: Pick<URLSearchParams, "getAll">) {
  const url = new URL(href, "https://mergeone.invalid");
  setPlanSheetView(url.searchParams, planSheetView(search));
  return url.pathname + url.search + url.hash;
}

function returnFilters(query: string) {
  const source = new URLSearchParams(query);
  const filters = new URLSearchParams();
  if (source.get("view") === "takeoff") filters.set("view", "takeoff");
  if (source.get("metreDetails") === "1") filters.set("metreDetails", "1");
  setPlanSheetView(filters, planSheetView(source));
  for (const name of RETURN_FILTERS) {
    const values = source.getAll(name);
    if (values.length === 1 && values[0] && values[0].length <= 128) filters.set(name, values[0]);
  }
  return filters;
}

export function planReviewHref({ projectId, jobId, versionId, selectionKey, returnQuery, itemId, file }: {
  projectId: string; jobId: string; versionId?: string | null; selectionKey: string; returnQuery: string; itemId?: string | null; file?: PlanAnchor | null;
}): string {
  const href = takeoffReviewHref({ projectId: encodeURIComponent(projectId), jobId: encodeURIComponent(jobId), versionId });
  const params = new URLSearchParams({ [SELECTION]: selectionKey, [RETURN_QUERY]: returnFilters(returnQuery).toString() });
  if (file) {
    params.set("planLu", file.id);
    if (file.name) params.set("nomPlanLu", file.name);
  }
  // A soft resume hint is separate from the strict `poste` used in normal review links.
  if (itemId) params.set(PLAN_REVIEW_RESUME_ITEM, itemId);
  return `${href}${versionId ? "&" : "?"}${params}`;
}

export function readPlanReviewContext(projectId: string, jobId: string, params: URLSearchParams) {
  const selections = params.getAll(SELECTION);
  const queries = params.getAll(RETURN_QUERY);
  if (selections.length !== 1 || queries.length !== 1 || queries[0].length > 4096) return null;
  const [kind, id, extra] = selections[0].split(":");
  if ((kind !== "request" && kind !== "job") || !id || !UUID_PATTERN.test(id) || extra !== undefined) return null;
  if (kind === "job" && id.toLowerCase() !== jobId.toLowerCase()) return null;
  const selectionKey = `${kind}:${id.toLowerCase()}`;
  const filters = returnFilters(queries[0]);
  filters.set(TAKEOFF_ANALYSIS_PARAM, selectionKey);
  filters.set(PLAN_REVIEW_RETURN_JOB, jobId);
  const file = params.get("planLu");
  if (file && UUID_PATTERN.test(file)) filters.set(PLAN_REVIEW_RETURN_FILE, file);
  const returnHref = atelierAnalysisReturnHref(encodeURIComponent(projectId), filters.toString()) + (filters.has("view") ? "#metre" : "");
  const items = params.getAll(PLAN_REVIEW_RESUME_ITEM);
  const resumedItemId = items.length === 1 && UUID_PATTERN.test(items[0]) ? items[0].toLowerCase() : null;
  return { selectionKey, returnHref, resumedItemId };
}

function progressKey(viewerKey: string, projectId: string, selectionKey: string) {
  return `mergeone:plan-review:v1:${JSON.stringify([viewerKey, projectId, selectionKey])}`;
}

export function readPlanReviewProgress(viewerKey: string, projectId: string, selectionKey: string): Progress | null {
  if (typeof window === "undefined") return null;
  const key = progressKey(viewerKey, projectId, selectionKey);
  if (unavailableStorage.has(key)) return unavailableStorage.get(key) ?? null;
  try {
    const value = JSON.parse(window.localStorage.getItem(key) ?? "null") as Progress | null;
    if (typeof value?.jobId !== "string" || typeof value.itemId !== "string"
      || !UUID_PATTERN.test(value.jobId) || !UUID_PATTERN.test(value.itemId)) return null;
    return { jobId: value.jobId, itemId: value.itemId };
  } catch {
    return null;
  }
}

export function rememberPlanReviewProgress(viewerKey: string, projectId: string, selectionKey: string, progress: Progress) {
  if (typeof window === "undefined") return;
  const key = progressKey(viewerKey, projectId, selectionKey);
  try {
    window.localStorage.setItem(key, JSON.stringify(progress));
    unavailableStorage.delete(key);
  } catch {
    unavailableStorage.set(key, progress);
  }
}
