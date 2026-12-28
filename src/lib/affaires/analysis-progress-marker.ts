import { PLAN_SELECTION_LIMIT } from "@/lib/takeoff/plan-selection-limit";
import "server-only";

import { createHash } from "node:crypto";
import { briefLaneSelects, briefProgressPages, type BriefRows } from "@/lib/affaires/analysis-progress-briefs";

import {
  boundStandaloneJobLanes,
  boundControls,
  boundHeld, controlColumns, missingHoldView,
  REQUEST_JOB_COLUMNS,
  standaloneJobLanePages,
  standaloneJobLaneSelects,
} from "@/lib/affaires/analysis-progress-jobs";
import {
  analysisProgressWindows,
  DOCUMENT_COLUMNS,
  documentLaneFilter,
  REQUEST_COLUMNS,
  REQUEST_REASON_FILTER,
  requestLaneFilter,
} from "@/lib/affaires/analysis-progress-lanes";
import { analysisProgressPages } from "@/lib/affaires/analysis-progress-pages";
import type { ServerSupabaseClient } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";
import { TAKEOFF_MODULE_ENABLED_FLAG_KEY } from "@/lib/takeoff/constants";

/** An entity tag is never trusted longer than this: a marker that missed a change costs at most this staleness. */
export const ANALYSIS_PROGRESS_SAFETY_MS = 30 * 60_000;
const VERSION = "ap1";
/** Beyond this many affaires with launch requests in the window, the marker cannot vouch for all of them. */
const REQUEST_AFFAIRE_LIMIT = 64;
/**
 * Beyond this many launch requests of one affaire in the window, the marker cannot vouch for them: they are read in
 * another order than the payload's pages. Each embedded collection asks for one row more than it can account for,
 * so a collection cut short by PostgREST's row limit (1,000 here, unknown elsewhere but never set this low) or by
 * these limits is recognised and the page gets no tag.
 */
const LAUNCHES_PER_AFFAIRE_LIMIT = 50;
/** The largest collection the marker asks for: the database's row limit must exceed it. */
export const ANALYSIS_PROGRESS_MARKER_LARGEST_EMBED = Math.max(REQUEST_AFFAIRE_LIMIT, LAUNCHES_PER_AFFAIRE_LIMIT) + 1;
const ETAG = /"ap1\.([A-Za-z0-9_-]{43})\.([0-9a-z]{1,9})"/g;
const UNMARKED_ETAG = /"ap1\.none\.([0-9a-z]{1,9})"/g;
const DOCUMENT_LANES = [{ lane: "documentLive", live: true }, { lane: "documentEnd", live: false }] as const;

export type AnalysisProgressMarkerScope = {
  supabase: ServerSupabaseClient;
  tenantId: string;
  userId: string;
  /** The owner the affaires must have, or null when the member reads every affaire of the tenant. */
  owner: string | null;
  cursor: string | undefined;
  /** The takeoff module is on without reading the tenant's flag. */
  takeoffDefault: boolean;
  now: number;
  onQuestionMarker?: (pending: boolean) => void;
  onBriefRows?: (rows: BriefRows) => void;
  includeControls?: boolean;
};

/** Review decisions are read as an existence witness: only their presence is part of the payload. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
    [key, key === "exceptions" && Array.isArray(entry) ? entry.length > 0 : canonical(entry)]));
}

/**
 * A digest of every row the poll's payload is computed from, in one PostgREST request on the member's tenant row,
 * or null when the marker cannot vouch for the payload. The document and standalone job lanes are embedded with the
 * filters, keyset and look-ahead of the payload's own reads, so each window boundary the clock crosses changes their
 * rows. Launch requests have no tenant key: they are embedded through their affaire, every page of both lanes at once.
 * Each embedded row stays under the RLS of its own table. Plan file names are not covered: the safety interval is.
 */
export async function readAnalysisProgressMarker(scope: AnalysisProgressMarkerScope): Promise<string | null> {
  const { supabase, tenantId, userId, owner, cursor, takeoffDefault, now } = scope;
  const windows = analysisProgressWindows(now);
  const pages = analysisProgressPages(cursor);
  const briefs = briefProgressPages(pages);
  const documentLanes = DOCUMENT_LANES.flatMap(({ lane, live }) => {
    const page = pages.page(lane);
    return page ? [{ lane, live, page }] : [];
  });
  const readsRequests = pages.page("requestLive") !== null || pages.page("requestEnd") !== null;
  const jobLanes = standaloneJobLanePages(pages);
  const request = supabase.from("tenants").select([
    "id",
    ...cursor ? [] : ["takeoff_outline_marker"],
    ...scope.includeControls ? [controlColumns(true)] : [],
    ...briefLaneSelects(briefs.lanes),
    ...documentLanes.map(({ lane }) => `${lane}:affaire_intake_documents!affaire_intake_documents_tenant_id_fkey(${DOCUMENT_COLUMNS})`),
    ...readsRequests ? [`requests:estimate_projects!estimate_projects_tenant_id_fkey(id, name, launches:takeoff_launch_requests!takeoff_launch_requests_project_fkey!inner(${REQUEST_COLUMNS}, jobs:takeoff_jobs!takeoff_jobs_launch_request_fkey(${REQUEST_JOB_COLUMNS})))`] : [],
    ...standaloneJobLaneSelects(jobLanes),
    ...takeoffDefault ? [] : ["flag:feature_flags!feature_flags_tenant_id_fkey(enabled)"],
  ].join(", ")).eq("id", tenantId);

  briefs.bound(request, { tenantId, owner, cutoff: windows.cutoff });
  for (const { lane, live, page } of documentLanes) {
    request.eq(`${lane}.tenant_id`, tenantId).eq(`${lane}.project.tenant_id`, tenantId).eq(`${lane}.project.is_archived`, false)
      .eq(`${lane}.upload_status`, "uploaded").is(`${lane}.deleted_at`, null).is(`${lane}.deletion_started_at`, null)
      .or(documentLaneFilter(live, windows), { referencedTable: lane });
    if (owner) request.eq(`${lane}.project.user_id`, owner);
    page.bound(request, lane);
  }
  if (readsRequests) {
    request.eq("requests.is_archived", false).eq("requests.launches.tenant_id", tenantId)
      .or(REQUEST_REASON_FILTER, { referencedTable: "requests.launches" })
      .or(requestLaneFilter("both", windows), { referencedTable: "requests.launches" })
      .order("id", { referencedTable: "requests" }).limit(REQUEST_AFFAIRE_LIMIT + 1, { referencedTable: "requests" })
      .order("id", { referencedTable: "requests.launches" })
      .limit(LAUNCHES_PER_AFFAIRE_LIMIT + 1, { referencedTable: "requests.launches" })
      // Each review needs only an existence witness.
      .order("id", { referencedTable: "requests.launches.jobs" }).limit(PLAN_SELECTION_LIMIT, { referencedTable: "requests.launches.jobs" })
      .limit(1, { referencedTable: "requests.launches.jobs.exceptions" });
    boundHeld(request, "requests.launches.jobs");
    if (owner) request.eq("requests.user_id", owner);
  }
  boundStandaloneJobLanes(request, jobLanes, { tenantId, owner, ...windows }, null);
  if (scope.includeControls) boundControls(request, tenantId, owner);
  if (!takeoffDefault) request.eq("flag.flag_key", TAKEOFF_MODULE_ENABLED_FLAG_KEY);

  const { data, error } = await request.maybeSingle();
  // An application deployed ahead of this computed field must still serve the full progress page.
  if (missingHoldView(error) || (error?.code === "42703" && error.message.includes("takeoff_outline_marker"))) return null;
  if (error) throw mapSupabaseError(error, "Impossible de lire le suivi des analyses.");
  const row = data as Record<string, unknown> | null;
  scope.onQuestionMarker?.(Boolean(row?.takeoff_outline_marker));
  scope.onBriefRows?.(row ?? {});
  const affaires = Array.isArray(row?.requests) ? row.requests as Array<{ launches?: unknown[] }> : [];
  if (affaires.length > REQUEST_AFFAIRE_LIMIT
    || affaires.some(({ launches }) => (launches?.length ?? 0) > LAUNCHES_PER_AFFAIRE_LIMIT)) return null;
  return createHash("sha256")
    .update(JSON.stringify([VERSION, "reading-recovery-v4", tenantId, userId, owner, cursor ?? null, takeoffDefault, scope.includeControls, canonical(row)]))
    .digest("base64url");
}

export function formatAnalysisProgressEtag(marker: string, validUntil: number) {
  return `"${VERSION}.${marker}.${Math.floor(validUntil / 1000).toString(36)}"`;
}

/** The entity tag of `If-None-Match` that carries this marker and has not expired, or null. */
export function matchingAnalysisProgressEtag(ifNoneMatch: string, marker: string, now: number) {
  for (const [tag, hash, expiry] of ifNoneMatch.matchAll(ETAG)) {
    if (hash === marker && Number.parseInt(expiry, 36) * 1000 > now) return tag;
  }
  return null;
}

/**
 * The tag of a payload the marker could not vouch for. Until it expires, a poll that sends it back skips the marker
 * and reads the payload alone: never more requests than before the marker existed, plus one marker per interval.
 */
export function formatUnmarkedAnalysisProgressEtag(validUntil: number) {
  return `"${VERSION}.none.${Math.floor(validUntil / 1000).toString(36)}"`;
}

/** The unexpired unmarked tag of `If-None-Match`, or null. */
export function matchingUnmarkedAnalysisProgressEtag(ifNoneMatch: string, now: number) {
  for (const [tag, expiry] of ifNoneMatch.matchAll(UNMARKED_ETAG)) {
    if (Number.parseInt(expiry, 36) * 1000 > now) return tag;
  }
  return null;
}
