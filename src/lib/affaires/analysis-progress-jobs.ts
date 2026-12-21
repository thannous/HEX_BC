import "server-only";

import type { analysisProgressPages, PageRequest } from "@/lib/affaires/analysis-progress-pages";
import type { ServerSupabaseClient } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";
import type { Database } from "@/types/database";
import { CONTROL_HOLD } from "@/lib/takeoff/control-hold";
import { checkDurationMs, currentItemCheck } from "@/lib/takeoff/item-recheck";
import type { ControlAddress } from "./analysis-progress-contract";

const PROJECT_PREFILTER_LIMIT = 32;
const RETRY_FILTER = "status.eq.failed,execution_provider.eq.chatgpt_local,next_retry_at.not.is.null";
const ENDED_FILTER = "status.neq.failed,execution_provider.neq.chatgpt_local,next_retry_at.is.null";
export const JOB_COLUMNS = "id, status, estimate_version_id, processing_strategy, provider_batch_state, error_code, created_at, completed_at, analysis_finished_at, analysis_completion_event_id, execution_provider, next_retry_at, plan_set_id, launch_unit_key, started_at, analysis_outcome, reading_progress, exceptions:takeoff_dpgf_review_decisions!takeoff_dpgf_review_decisions_takeoff_job_id_fkey(id)";
export const REQUEST_JOB_COLUMNS = `${JOB_COLUMNS}, error_message, method:preparation_snapshot->preparation->measurement_method->>kind, unit_ordinal:preparation_snapshot->launch_unit->ordinal, held:takeoff_items!takeoff_items_job_id_fkey(id)`;
export function boundHeld(request: EmbedRequest, jobs: string) {
  const held = jobs + ".held";
  request.eq(held + ".is_excluded", "true");
  request.eq(held + ".exclusion_reason", CONTROL_HOLD);
  request.not(held + ".metadata->>interrupted_control", "is", null);
  request.limit(1, { referencedTable: held });
}
export type Job = Pick<Database["public"]["Tables"]["takeoff_jobs"]["Row"],
  "id" | "status" | "estimate_version_id" | "processing_strategy" | "provider_batch_state" | "error_code" |
  "created_at" | "completed_at" | "analysis_finished_at" | "execution_provider" | "next_retry_at" |
  "plan_set_id" | "launch_unit_key" | "started_at" | "analysis_outcome" | "reading_progress"> & { held?: Array<{ id: string }>; error_message?: string | null; exceptions: Array<{ id: string }> };
export type StandaloneJob = Job & Pick<Database["public"]["Tables"]["takeoff_jobs"]["Row"],
  "analysis_completion_event_id" | "created_by" | "analysis_requested_by" | "updated_at"> & {
  project: { id: string; name: string };
};
export const STANDALONE_JOB_LANES = ["jobLive", "jobRetry", "jobAnalysisEnd", "jobCompletedEnd", "jobLegacyEnd"] as const;
export type StandaloneJobLane = (typeof STANDALONE_JOB_LANES)[number];

export type StandaloneJobScope = {
  supabase: ServerSupabaseClient;
  tenantId: string;
  /** The owner the affaires must have, or null when the member reads every affaire of the tenant. */
  owner: string | null;
  /** Ends after this instant are discoverable. */
  cutoff: string;
  /** Live work updated after this instant is discoverable. */
  activityCutoff: string;
  pages: ReturnType<typeof analysisProgressPages>;
  onControls?: (controls: ControlAddress[], changesAt: number) => void;
};

function emptyLanes(): Record<StandaloneJobLane, StandaloneJob[]> {
  return { jobLive: [], jobRetry: [], jobAnalysisEnd: [], jobCompletedEnd: [], jobLegacyEnd: [] };
}

type DateColumn = "updated_at" | "completed_at" | "analysis_finished_at";
type Windows = Pick<StandaloneJobScope, "cutoff" | "activityCutoff">;
/** The filters of one lane, on the takeoff_jobs resource the lane embeds. */
type LaneFilter = {
  eq(column: string, value: string): LaneFilter;
  is(column: string, value: null | boolean): LaneFilter;
  not(column: string, operator: "in" | "is", value: string | null): LaneFilter;
  gt(column: string, value: string): LaneFilter;
  or(filter: string): LaneFilter;
};
export type EmbedRequest = {
  eq(column: string, value: string): unknown;
  is(column: string, value: null | boolean): unknown;
  not(column: string, operator: string, value: string | null): unknown;
  gt(column: string, value: string): unknown;
  in(column: string, values: readonly string[]): unknown;
  or(filter: string, options: { referencedTable: string }): unknown;
  limit(count: number, options: { referencedTable: string }): unknown;
};

const ended = (filter: LaneFilter) => filter.not("status", "in", "(pending,processing)").or(ENDED_FILTER);
const JOB_LANES: ReadonlyArray<{ lane: StandaloneJobLane; date: DateColumn; filter(filter: LaneFilter, windows: Windows): LaneFilter }> = [
  // The indexed updated_at range keeps old undated ends out of the live scan.
  { lane: "jobLive", date: "updated_at", filter: (filter, { activityCutoff }) => filter.is("analysis_finished_at", null)
    .is("completed_at", null).gt("updated_at", activityCutoff).or(`status.in.(pending,processing),and(${RETRY_FILTER})`) },
  { lane: "jobRetry", date: "completed_at", filter: (filter, { activityCutoff }) => filter.is("analysis_finished_at", null)
    .not("completed_at", "is", null).gt("completed_at", activityCutoff).eq("status", "failed")
    .eq("execution_provider", "chatgpt_local").not("next_retry_at", "is", null) },
  { lane: "jobAnalysisEnd", date: "analysis_finished_at", filter: (filter, { cutoff }) => ended(filter)
    .not("analysis_finished_at", "is", null).gt("analysis_finished_at", cutoff) },
  { lane: "jobCompletedEnd", date: "completed_at", filter: (filter, { cutoff }) => ended(filter)
    .is("analysis_finished_at", null).not("completed_at", "is", null).gt("completed_at", cutoff) },
  { lane: "jobLegacyEnd", date: "updated_at", filter: (filter, { cutoff }) => ended(filter)
    .is("analysis_finished_at", null).is("completed_at", null).gt("updated_at", cutoff) },
];
const JOB_LANE_COLUMNS = `${JOB_COLUMNS}, error_message, created_by, analysis_requested_by, updated_at, project:estimate_projects!takeoff_jobs_project_tenant_fkey!inner(id,name)`;

/** The filters of the lane embedded as `alias` in a request on the member's tenant. */
function embeddedLane(request: EmbedRequest, alias: string): LaneFilter {
  const column = (name: string) => `${alias}.${name}`;
  const filter: LaneFilter = {
    eq: (name, value) => (request.eq(column(name), value), filter),
    is: (name, value) => (request.is(column(name), value), filter),
    not: (name, operator, value) => (request.not(column(name), operator, value), filter),
    gt: (name, value) => (request.gt(column(name), value), filter),
    or: (condition) => (request.or(condition, { referencedTable: alias }), filter),
  };
  return filter;
}

/**
 * The standalone jobs of each lane on the current page, for the member's readable affaires of the tenant.
 * The lanes are read in one PostgREST request: the member's tenant row embeds takeoff_jobs once per lane,
 * each embedding with the lane's own filters, keyset, order and limit. Every embedded row stays under the
 * RLS of its own table, so the tenant row adds no visibility; it only groups the lanes in one round trip.
 */
export async function readStandaloneJobLanes(scope: StandaloneJobScope, withList = true): Promise<Record<StandaloneJobLane, StandaloneJob[]>> {
  const { supabase, tenantId, owner, pages } = scope;

  async function readJobProjectPrefilter() {
    if (!owner) return null;
    const { data, error } = await supabase.from("estimate_projects").select("id")
      .eq("tenant_id", tenantId).eq("user_id", owner).is("is_archived", false).limit(PROJECT_PREFILTER_LIMIT + 1);
    if (error) throw mapSupabaseError(error, "Impossible de lire les affaires du suivi.");
    return data.length <= PROJECT_PREFILTER_LIMIT ? data.map(({ id }) => id) : null;
  }

  const result = emptyLanes();
  const projectIds = await readJobProjectPrefilter();
  if (projectIds?.length === 0) return result;
  const lanes = standaloneJobLanePages(pages);
  if (!lanes.length) return result;
  const request = supabase.from("tenants").select(["id", ...standaloneJobLaneSelects(lanes),
    ...(scope.onControls ? [controlColumns(withList)] : [])].join(", ")).eq("id", tenantId);
  boundStandaloneJobLanes(request, lanes, scope, projectIds);
  if (scope.onControls) boundControls(request, tenantId, owner, withList);
  const { data, error } = await request.maybeSingle();
  if (withList && missingHoldView(error)) return readStandaloneJobLanes(scope, false);
  if (error) throw mapSupabaseError(error, "Impossible de lire le suivi des analyses.");
  // Without a readable tenant row, no job of the tenant is readable either.
  const row = data as (Partial<Record<StandaloneJobLane, StandaloneJob[]>> & ControlRows) | null;
  if (scope.onControls) {
    const { controls, changesAt } = controlAddresses(row);
    scope.onControls(controls, changesAt);
  }
  for (const { lane, page } of lanes) result[lane] = page.settle(row?.[lane] ?? null);
  return result;
}

// Unlike the 24-hour history, a held line stays actionable until a decision.
// Read the same bounded window under RLS for both the marker and the payload.
type ControlRecord = { id: string; designation: string; unit: string; quantity: number; source_page: number | null;
  check_data: unknown; file_id: string | null;
  job: { id: string; project: { id: string; name: string } } };
export const CONTROL_COLUMNS = "controls:takeoff_items!takeoff_items_tenant_id_fkey(id,updated_at,designation,quantity,unit,source_page,file_id:metadata->source_document->>plan_file_id,check_data:metadata->item_check,job:takeoff_jobs!takeoff_items_job_id_fkey!inner(id,project:estimate_projects!takeoff_jobs_project_tenant_fkey!inner(id,name)))";
export const CONTROL_LIMIT = 40;
type ControlRows = { controls?: ControlRecord[]; gaps?: { id: string; item_id: string; job_id: string; project_id: string;
  designation: string; name: string }[] };
export function missingHoldView(error: { message: string; code: string } | null) {
  return error && ["PGRST200", "42P01"].includes(error.code) && error.message.includes("takeoff_poste_holds");
}
export function controlColumns(withList: boolean) {
  return CONTROL_COLUMNS + (withList ? ",gaps:takeoff_poste_holds(id,item_id,job_id,project_id,designation,name)" : "");
}
function controlAddresses(row: ControlRows | null) {
  let changesAt = Number.POSITIVE_INFINITY;
  const now = Date.now();
  const items = (row?.controls ?? []).map(item => {
    const { id, designation, job } = item;
    const check = currentItemCheck({ ...item, metadata: { item_check: item.check_data,
      source_document: { plan_file_id: item.file_id } } }, now);
    // An abandoned check expires on the clock, with no change to the database marker.
    if (check?.state === "running") changesAt = Math.min(changesAt, check.started + checkDurationMs);
    return { itemId: id, jobId: job.id, designation, projectId: job.project.id, name: job.project.name,
      ...(check && { check: check.state }) };
  });
  const gaps = (row?.gaps ?? []).map(gap => ({ answerId: gap.id, itemId: gap.item_id, jobId: gap.job_id,
    projectId: gap.project_id, name: gap.name, designation: gap.designation }));
  const controls = [...items, ...gaps].sort((a: ControlAddress, b: ControlAddress) =>
    (a.answerId ?? a.itemId).localeCompare(b.answerId ?? b.itemId));
  return { controls, changesAt };
}
export async function readMoreControls({ supabase, tenantId, owner }: Pick<StandaloneJobScope, "supabase" | "tenantId" | "owner">,
  after: string, withList = true): Promise<ControlAddress[]> {
  const request = supabase.from("tenants").select(controlColumns(withList)).eq("id", tenantId);
  boundControls(request, tenantId, owner, withList);
  request.gt("controls.id", after);
  if (withList) request.gt("gaps.id", after);
  const { data, error } = await request.maybeSingle();
  if (withList && missingHoldView(error)) return readMoreControls({ supabase, tenantId, owner }, after, false);
  if (error) throw mapSupabaseError(error, "Impossible de charger les autres ouvrages.");
  return controlAddresses(data as ControlRows | null).controls;
}
export function boundControls(request: EmbedRequest & PageRequest, tenantId: string, owner: string | null, withList = true) {
  if (withList) {
    request.eq("gaps.tenant_id", tenantId);
    if (owner) request.eq("gaps.user_id", owner);
    request.order("id", { referencedTable: "gaps", ascending: true });
    request.limit(CONTROL_LIMIT + 1, { referencedTable: "gaps" });
  }
  request.eq("controls.tenant_id", tenantId);
  request.eq("controls.is_excluded", "true");
  request.eq("controls.exclusion_reason", CONTROL_HOLD);
  request.not("controls.metadata->>interrupted_control", "is", null);
  request.eq("controls.job.tenant_id", tenantId);
  request.eq("controls.job.status", "completed");
  request.eq("controls.job.project.tenant_id", tenantId);
  request.is("controls.job.project.is_archived", false);
  if (owner) request.eq("controls.job.project.user_id", owner);
  request.order("id", { referencedTable: "controls", ascending: true });
  request.limit(CONTROL_LIMIT + 1, { referencedTable: "controls" });
}

/** The lanes the cursor has not depleted, each with its page. */
export function standaloneJobLanePages(pages: StandaloneJobScope["pages"]) {
  return JOB_LANES.flatMap((lane) => {
    const page = pages.page<StandaloneJob>(lane.lane, lane.date);
    return page ? [{ ...lane, page }] : [];
  });
}

/** The embeddings of these lanes in a request on the member's tenant row. */
export function standaloneJobLaneSelects(lanes: ReturnType<typeof standaloneJobLanePages>) {
  return lanes.map(({ lane }) => `${lane}:takeoff_jobs!takeoff_jobs_tenant_id_fkey(${JOB_LANE_COLUMNS})`);
}

/**
 * The filters, keyset, order and limit of each lane embedded in a request on the member's tenant row.
 * `projectIds` narrows the lanes to the member's readable affaires when the prefilter listed them; without it
 * the owner filter on the embedded affaire selects the same rows.
 */
export function boundStandaloneJobLanes(
  request: EmbedRequest & PageRequest, lanes: ReturnType<typeof standaloneJobLanePages>,
  scope: Pick<StandaloneJobScope, "tenantId" | "owner" | "cutoff" | "activityCutoff">, projectIds: string[] | null,
) {
  const { tenantId, owner } = scope;
  for (const { lane, page, filter } of lanes) {
    const embedded = embeddedLane(request, lane);
    embedded.eq("tenant_id", tenantId).eq("project.tenant_id", tenantId).is("project.is_archived", false)
      .is("launch_request_id", null);
    // Each review needs only an existence witness.
    request.limit(1, { referencedTable: `${lane}.exceptions` });
    if (projectIds) request.in(`${lane}.project_id`, projectIds);
    if (owner) embedded.eq("project.user_id", owner);
    filter(embedded, scope);
    page.bound(request, lane);
  }
}
