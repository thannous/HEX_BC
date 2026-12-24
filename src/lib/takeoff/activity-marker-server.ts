import "server-only";

import { createHash } from "node:crypto";

import { canAccessAffaire } from "@/lib/affaires/access-server";
import { getAuthenticatedContext, type AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { forbidden, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TAKEOFF_ACTIVITY_FOCUS_REFRESH_MS, type TakeoffActivityPace } from "@/lib/takeoff/activity-marker";
import { takeoffActivityPace, type TakeoffPaceJob, type TakeoffPaceRequest } from "@/lib/takeoff/activity-pace";
import { isTakeoffLaunchRequestSetAside } from "@/lib/takeoff/launch-request";
import { readTakeoffExecution } from "@/lib/takeoff/resume-viewer-server";
import type { Database } from "@/types/database";

export type { TakeoffActivityPace } from "@/lib/takeoff/activity-marker";

const VERSION = "tam3";
/**
 * Beyond this many open launch requests, analyses that can still move, analyses of the open requests or plan sets, the
 * marker cannot vouch for the affaire: each of these collections asks for one row more, so one cut short is recognised
 * and the marker is withheld (null), keeping the affaire's own pace. None of them grows with the affaire's history.
 */
const ROW_LIMIT = 50;
/**
 * The newest requests read whatever their state: a closed or set-aside request never changes again, so older ones are
 * accounted for by the count of the affaire's requests alone.
 */
const RECENT_REQUESTS = 20;
const OPEN_STATES = ["evaluating", "not_eligible", "blocked", "admitted"] as const;
/** Every column of a request the takeoff screens show or decide from; never its manifest, never its updated_at. */
const REQUEST_COLUMNS = "id, state, reason_code, reason_details, outcome, mandate_revision, payer_id, created_at, admitted_at, "
  + "closed_at, units_expected, units_succeeded, units_failed, units_canceled, units_not_started, completion_event_id";
/**
 * The columns of an analysis that can still move by itself (queued, read, or awaiting a programmed retry) that its
 * states are derived from. Never updated_at or a lease: an analysis renews them while it runs, and nothing shown moves.
 */
const MOVING_JOB_COLUMNS = "id, status, launch_request_id, launch_unit_key, estimate_version_id, created_at, started_at, next_retry_at, "
  + "analysis_queued_at, retry_count, error_code, analysis_outcome, processing_strategy, provider_batch_state, execution_host_id, "
  + "dispatch_status, reading_progress";
const MOVING_JOB_FILTER = "status.in.(pending,processing),and(status.eq.failed,next_retry_at.not.is.null)";
/** The final states an analysis moves between (a failure stopped, a result reported to the estimate): one count each. */
const FINAL_JOB_STATES = ["completed", "applied", "failed", "canceled"] as const;
const PROJECT_JOBS = "takeoff_jobs!takeoff_jobs_project_tenant_fkey";
const PROJECT_REQUESTS = "takeoff_launch_requests!takeoff_launch_requests_project_fkey";

type MarkerRow = {
  id: string; user_id: string; is_archived: boolean;
  open?: TakeoffPaceRequest[]; recent?: TakeoffPaceRequest[]; moving?: TakeoffPaceJob[]; sets?: unknown[];
} & Record<string, unknown>;

/**
 * The two activations as a payload reads them itself (the zone does): not read again. The dispatch may still be on its
 * way, read beside the marker's own read.
 */
export type TakeoffKnownActivations = { launchActive: boolean; dispatchActive: boolean | Promise<boolean> };

/**
 * What the marker read that its payload would read again just after, handed over (a payload, never the marker route):
 * `unrequestedRunning` null when the marker cannot tell; `shown` the database's answers for the request shown before its
 * admission (public.takeoff_launch_request_action and takeoff_launch_request_can_start, for the member who reads).
 */
export type TakeoffMarkerFacts = {
  unrequestedRunning: boolean | null;
  shown: { requestId: string; action: unknown; canStart: unknown } | null;
};

export type TakeoffActivityMarker = {
  /** Null when the marker cannot vouch for the affaire (too many rows): every check then counts as a change. */
  marker: string | null;
  pace: TakeoffActivityPace;
};

/**
 * The two activation switches of the takeoff (the automatic start and the dispatch of plans): each answer, off or on, is
 * kept 5 minutes by this server process, so a check does not pay two database calls for them. They are an operator's
 * cut-over (an `active_from` instant set ahead in a private table), not a member's event. Before the marker, a screen
 * learned one only when it read its own answer again: the zone every 15 s while it was live, otherwise on a focus or a
 * navigation, the activity page never (it does not read them). 5 minutes is the delay this PR gives the browser's copy
 * of the feature flags and the screens' read on a return to the tab, and a gesture never trusts a screen: the server
 * actions read the activation themselves (_actions/takeoff.ts) before they launch.
 */
const ACTIVATION_REREAD_MS = TAKEOFF_ACTIVITY_FOCUS_REFRESH_MS;
const activations = new Map<string, { value: boolean; at: number }>();

/**
 * One read of the affaire by the server, after the member's own context: its owner and archive state, its open launch
 * requests (with the retained lines of their analyses) and its newest ones with the columns the screens read, the count
 * of its requests, the analyses that can still move by themselves with theirs, the count of its analyses and of those in
 * each final state, the tenant's flags, and the dossier's position (its plan sets and their copies, its pieces: count
 * and latest change). Read by the service role, so that an analysis hidden from the member by its version's rule still
 * moves the marker when its unit's state, shown to them, moves.
 */
async function readMarkerRow(tenantId: string, projectId: string) {
  const service = createServiceRoleClient();
  const query = service.from("estimate_projects").select([
    "id", "user_id", "is_archived",
    `open:${PROJECT_REQUESTS}(${REQUEST_COLUMNS}, updated_at, jobs:takeoff_jobs!takeoff_jobs_launch_request_fkey(id, items:takeoff_items!takeoff_items_job_id_fkey(count)))`,
    `recent:${PROJECT_REQUESTS}(${REQUEST_COLUMNS})`,
    `requests:${PROJECT_REQUESTS}(count)`,
    `moving:${PROJECT_JOBS}(${MOVING_JOB_COLUMNS})`,
    `jobs:${PROJECT_JOBS}(count)`,
    ...FINAL_JOB_STATES.map((state) => `${state}:${PROJECT_JOBS}(count)`),
    "tenant:tenants!estimate_projects_tenant_id_fkey(flags:feature_flags!feature_flags_tenant_id_fkey(flag_key, enabled, value))",
    "sets:plan_sets!plan_sets_project_id_fkey(id, updated_at, files:plan_files!plan_files_plan_set_id_fkey(count), "
      + "file_last:plan_files!plan_files_plan_set_id_fkey(updated_at))",
    "documents:affaire_intake_documents!affaire_intake_documents_project_id_fkey(count)",
    "document_last:affaire_intake_documents!affaire_intake_documents_project_id_fkey(updated_at)",
    // The brief's state: the zone offers to launch a brief confirmed without a request (never its text).
    "brief:affaire_briefs!affaire_briefs_project_id_fkey(status)",
    // Typing this list costs 45 s of type checking: MarkerRow describes the answer, and
    // `npm run check:database-queries` reads the columns.
  ].join(", ") as "id")
    .eq("tenant_id", tenantId).eq("id", projectId)
    .in("open.state", [...OPEN_STATES])
    // A plan opened by hand is no launch: the marker shows the request the zone shows.
    .neq("open.intent", "hand_measure").neq("recent.intent", "hand_measure")
    .order("created_at", { referencedTable: "open", ascending: false }).order("id", { referencedTable: "open", ascending: false })
    .limit(ROW_LIMIT + 1, { referencedTable: "open" })
    .order("id", { referencedTable: "open.jobs" }).limit(ROW_LIMIT + 1, { referencedTable: "open.jobs" })
    .eq("open.jobs.items.is_excluded", false)
    .order("created_at", { referencedTable: "recent", ascending: false }).order("id", { referencedTable: "recent", ascending: false })
    .limit(RECENT_REQUESTS, { referencedTable: "recent" })
    .or(MOVING_JOB_FILTER, { referencedTable: "moving" })
    .order("id", { referencedTable: "moving" }).limit(ROW_LIMIT + 1, { referencedTable: "moving" });
  for (const state of FINAL_JOB_STATES) query.eq(`${state}.status`, state);
  query.order("flag_key", { referencedTable: "tenant.flags" })
    .order("id", { referencedTable: "sets" }).limit(ROW_LIMIT + 1, { referencedTable: "sets" })
    .order("updated_at", { referencedTable: "sets.file_last", ascending: false }).limit(1, { referencedTable: "sets.file_last" })
    .order("updated_at", { referencedTable: "document_last", ascending: false }).limit(1, { referencedTable: "document_last" });
  const { data, error } = await query.maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire le métré de l’affaire.");
  return data as unknown as MarkerRow | null;
}

/**
 * The database calls one check may hold at once. The production pool has four connections, and a pool waiting for one
 * is the incident this marker answers: a check never takes more than half of it.
 */
export const TAKEOFF_MARKER_CONCURRENT_CALLS = 2;

/** Runs the calls at most TAKEOFF_MARKER_CONCURRENT_CALLS at a time, in order, and answers in their order. */
async function inTurn<T>(calls: ReadonlyArray<() => Promise<T>>): Promise<T[]> {
  const answers: T[] = new Array(calls.length);
  let next = 0;
  const lane = async () => {
    while (next < calls.length) {
      const index = next++;
      answers[index] = await calls[index]!();
    }
  };
  await Promise.all(Array.from({ length: Math.min(TAKEOFF_MARKER_CONCURRENT_CALLS, calls.length) }, lane));
  return answers;
}

type Functions = Database["public"]["Functions"];
type ClockFunction = "takeoff_launch_request_action" | "takeoff_launch_request_can_start" | "takeoff_running_analysis_outside_request"
  | "takeoff_launch_is_active" | "takeoff_plan_dispatch_is_active";

/**
 * What the screens show that the database decides by its own clock, read from the database's own functions:
 * - the gesture it offers this member on the request shown (« Prendre en charge », « Reprendre »: 15 minutes after its
 *   last change while its Mac is awaited) and whether its automatic start can still begin;
 * - whether an analysis outside any request still runs (a programmed retry past the wait ceiling no longer does);
 * - the two activation switches, read again when this server's answer is 5 minutes old (ACTIVATION_REREAD_MS).
 * Read only when it can matter: the first for an open request not admitted yet, the second while such an analysis
 * awaits its retry. At most TAKEOFF_MARKER_CONCURRENT_CALLS at once.
 */
async function readClockFacts(tenantId: string, projectId: string, userId: string, shown: TakeoffPaceRequest | null,
  row: MarkerRow, known?: TakeoffKnownActivations) {
  const service = createServiceRoleClient();
  const gesture = shown && ["evaluating", "not_eligible", "blocked"].includes(shown.state);
  const retrying = (row.moving ?? []).some((job) => job.launch_request_id === null && job.status === "failed");
  const rpc = async <Name extends ClockFunction>(name: Name, args?: Functions[Name]["Args"]) => {
    const { data, error } = await service.rpc(name, args);
    if (error) throw mapSupabaseError(error, "Impossible de lire le métré de l’affaire.");
    return data as unknown;
  };
  const now = Date.now();
  const activation = async (name: "takeoff_launch_is_active" | "takeoff_plan_dispatch_is_active", handed: boolean | Promise<boolean> | undefined) => {
    // Read by the payload (the zone reads them for itself): the same answer, kept as this server's.
    if (handed !== undefined) {
      const value = await handed;
      activations.set(name, { value, at: now });
      return value;
    }
    const kept = activations.get(name);
    if (kept && now - kept.at < ACTIVATION_REREAD_MS) return kept.value;
    const value = (await rpc(name)) === true;
    activations.set(name, { value, at: now });
    return value;
  };
  const [action, canStart, unrequested, launch, dispatch] = await inTurn<unknown>([
    async () => (gesture ? rpc("takeoff_launch_request_action", { p_request_id: shown.id, p_actor: userId }) : null),
    async () => (gesture ? rpc("takeoff_launch_request_can_start", { p_request_id: shown.id, p_actor: userId }) : null),
    async () => (retrying ? rpc("takeoff_running_analysis_outside_request", { p_tenant_id: tenantId, p_project_id: projectId }) : null),
    () => activation("takeoff_launch_is_active", known?.launchActive),
    () => activation("takeoff_plan_dispatch_is_active", known?.dispatchActive),
  ]);
  return { action, canStart, unrequested, launch, dispatch };
}

async function digest(context: Pick<AuthenticatedTenantContext, "tenantId" | "userId" | "tenantRole">, projectId: string,
  row: MarkerRow, execution: unknown, known?: TakeoffKnownActivations): Promise<TakeoffActivityMarker & { facts: TakeoffMarkerFacts }> {
  const open = row.open ?? [];
  const moving = row.moving ?? [];
  // The request the screens show: the newest one not set aside, other than a dossier whose analysis was not asked for.
  const shown = (row.recent ?? []).find((request) => !isTakeoffLaunchRequestSetAside(request.state, request.reason_code)
    && request.reason_code !== "ANALYSIS_NOT_REQUESTED") ?? null;
  const clock = await readClockFacts(context.tenantId, projectId, context.userId, shown, row, known);
  const pace = takeoffActivityPace({ open, shown, moving, unrequestedRunning: clock.unrequested != null, now: Date.now() });
  // The dossier's changes since the analysis are shown (and computed) for a request that was admitted, closed since or not
  // (the zone and the request activity tell them for the request shown); before an admission nothing compares them.
  const { sets, documents, document_last: documentLast, ...rest } = row;
  const dossier = shown?.admitted_at ? { sets, documents, documentLast } : null;
  const cutShort = [open, moving, ...open.map((request) => (request as { jobs?: unknown[] }).jobs ?? []),
    ...(dossier ? [sets ?? []] : [])].some((rows) => rows.length > ROW_LIMIT);
  // What the payload would read again just after: whether an analysis outside any request runs, by the database's own
  // rule (public.takeoff_running_analysis_outside_request: one queued or read, or a retry it still counts; read here
  // whenever such a retry is moving, otherwise none is) — unknown when the moving analyses were cut short — and the
  // gesture and automatic start it answered for the request shown.
  const facts: TakeoffMarkerFacts = {
    unrequestedRunning: moving.length > ROW_LIMIT ? null : clock.unrequested != null
      || moving.some((job) => job.launch_request_id === null && (job.status === "pending" || job.status === "processing")),
    shown: shown && clock.action !== null ? { requestId: shown.id, action: clock.action, canStart: clock.canStart } : null,
  };
  if (cutShort) return { marker: null, pace, facts };
  // A request's last change only paces the checks (a queue that stopped moving): the digest never carries it.
  const hashed = { ...rest, open: open.map((request) => Object.fromEntries(Object.entries(request).filter(([key]) => key !== "updated_at"))) };
  const marker = createHash("sha256").update(JSON.stringify([
    VERSION, context.tenantId, context.userId, context.tenantRole, execution, hashed, dossier, { ...clock, shownState: shown?.state ?? null },
  ])).digest("base64url");
  return { marker, pace, facts };
}

/**
 * The marker of an affaire whose read access the caller already checked (its payload reads it first, so that a change
 * made during the payload's own reads moves the next marker, never hides behind this one).
 */
export async function readTakeoffActivityMarker(context: AuthenticatedTenantContext, projectId: string,
  known?: TakeoffKnownActivations): Promise<TakeoffActivityMarker & { facts: TakeoffMarkerFacts }> {
  const [row, execution] = await Promise.all([readMarkerRow(context.tenantId, projectId), readTakeoffExecution(context)]);
  if (!row) return { marker: null, pace: "waiting", facts: { unrequestedRunning: null, shown: null } };
  return digest(context, projectId, row, execution, known);
}

/**
 * The marker for the signed-in member, with the affaire read rule of requireAffaireAccess applied to the row the
 * marker reads: an affaire outside their active tenant or archived is not found, one their role and ownership do not
 * let them read is refused. The member's tenant, the marker, and the database's clock facts when they can matter.
 */
export async function readTakeoffActivityMarkerForMember(projectId: string) {
  const context = await getAuthenticatedContext();
  const [row, execution] = await Promise.all([readMarkerRow(context.tenantId, projectId), readTakeoffExecution(context)]);
  if (!row || row.is_archived) throw notFound("Affaire introuvable.");
  if (!canAccessAffaire(context, row.user_id, "read")) throw forbidden("Accès refusé à cette affaire.");
  const { marker, pace } = await digest(context, projectId, row, execution);
  return { marker, pace, viewer: { tenantId: context.tenantId, userId: context.userId } };
}
