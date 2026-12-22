import "server-only";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { AffaireTakeoffZoneData, AffaireTakeoffZoneJob, AffaireTakeoffZoneRequest } from "@/lib/takeoff/affaire-takeoff-zone";
import { toTakeoffAnalysisOutcome } from "@/lib/takeoff/completion-outcome";
import type { TakeoffLaunchManifest } from "@/lib/takeoff/launch-request";
import { takeoffRequestStoppedAtKeyLimit } from "@/lib/takeoff/launch-request";
import { readTakeoffActivityMarker } from "@/lib/takeoff/activity-marker-server";
import { isTakeoffLaunchActive, readAffaireTakeoffLaunchState } from "@/lib/takeoff/launch-request-server";
import { isTakeoffPlanDispatchActive } from "@/lib/takeoff/local-dispatcher";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import { isTakeoffSourceVisible, type TakeoffVisibleSources } from "@/lib/takeoff/request-activity";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { recoveryOf } from "./reading-recovery";
import { savedReadings } from "./reading-recovery-server";
import { readingSteps } from "./reading-steps";
import { readingLine } from "./reading-progress";
import { readTakeoffVisibleSources } from "@/lib/takeoff/source-visibility-server";
import {
  progressFailureMessage, resolveTakeoffVisibleJobStatus, takeoffCompletionFailureReason,
} from "@/lib/takeoff/visible-status";
import { UUID_PATTERN as UUID } from "@/lib/value-guards";

const JOB_SELECT = "id, status, estimate_version_id, plan_set_id, launch_request_id, launch_unit_key, source_file_name, source_file_path, processing_strategy, provider_batch_state, error_code, created_at, completed_at, analysis_finished_at, started_at, next_retry_at, analysis_outcome, reading_progress, execution_provider";
// The request's own jobs also read their stored message, under the member's rights, only for the note of its end: it
// never leaves this server (toZoneJob copies none of it).
const REQUEST_JOB_SELECT = `${JOB_SELECT}, error_message, method:preparation_snapshot->preparation->measurement_method->>kind, metrics:takeoff_run_metrics!takeoff_run_metrics_job_id_fkey(chunk_index,created_at,duration_ms,status:metadata->>status)` as const;

type JobRow = {
  reading_progress?: unknown; next_retry_at?: string | null; analysis_outcome?: string | null; started_at?: string | null;
  execution_provider?: string | null;
  id: string; status: string; estimate_version_id: string | null; plan_set_id: string | null; launch_request_id?: string | null;
  launch_unit_key?: string | null;
  source_file_name: string | null; source_file_path: string | null;
  processing_strategy: string | null; provider_batch_state: string | null; error_code: string | null;
  created_at: string; completed_at: string | null; analysis_finished_at: string | null;
  error_message?: string | null;
};

function readError(error: { code?: string; message: string }): never {
  throw mapSupabaseError({ ...error, code: error.code ?? "UNKNOWN" }, "Impossible de lire le métré de l’affaire.");
}

/**
 * The plan file an analysis is named after: the first plan of its set, whose copy's path is
 * `<tenant>/<plan set>/<plan file>/<name>` (read here, never answered). None for any other source (an upload).
 */
function namedPlanFileOf(row: JobRow) {
  const [, planSetId, planFileId] = (row.source_file_path ?? "").split("/");
  return planSetId && planSetId === row.plan_set_id && planFileId && UUID.test(planFileId) ? planFileId : null;
}

/**
 * The plan each analysis of a request reads, by its unit (format 2: one plan per unit), from the manifest the request
 * sealed: its plan file and its name. A request job's own source names nothing (its copy's path is not recorded).
 */
function unitPlansOf(manifest: unknown) {
  const sealed = manifest as Partial<{ units: Array<{ key?: unknown; plans?: unknown }>; plans: Array<{ entry_key?: unknown; name?: unknown;
    plan_file_id?: unknown }> }> | null;
  const plans = new Map((Array.isArray(sealed?.plans) ? sealed.plans : []).flatMap((plan) =>
    typeof plan.entry_key === "string" && typeof plan.name === "string" && typeof plan.plan_file_id === "string"
      ? [[plan.entry_key, { id: plan.plan_file_id, name: plan.name }] as const] : []));
  return new Map((Array.isArray(sealed?.units) ? sealed.units : []).flatMap((unit) => {
    const keys = Array.isArray(unit.plans) ? unit.plans : [];
    const plan = keys.length === 1 && typeof keys[0] === "string" ? plans.get(keys[0]) : undefined;
    return typeof unit.key === "string" && plan ? [[unit.key, plan] as const] : [];
  }));
}

function toZoneJob(projectId: string, row: JobRow, sources: TakeoffVisibleSources,
  unitPlan?: { id: string; name: string }, fallback = "Analyse"): AffaireTakeoffZoneJob {
  const name = unitPlan && isTakeoffSourceVisible(sources, unitPlan.id) ? unitPlan.name
    : isTakeoffSourceVisible(sources, namedPlanFileOf(row)) ? row.source_file_name : null;
  const failure = row.status === "failed" ? progressFailureMessage(row.error_code, row.error_message) : null;
  const reading = readingLine(row, name ?? (row.launch_unit_key === "grouped" ? "Analyse groupée" : fallback), failure);
  const retry = row.status === "failed" && reading.state === "waiting";
  const visible = resolveTakeoffVisibleJobStatus({ status: retry ? "pending" : row.status,
    processingStrategy: row.processing_strategy === "batch" ? "batch" : row.processing_strategy === "sync" ? "sync" : null,
    providerBatchState: row.provider_batch_state as Parameters<typeof resolveTakeoffVisibleJobStatus>[0]["providerBatchState"] });
  const readable = row.status === "completed" || row.status === "applied";
  return {
    // Named after its plan only for a member who may read that plan's copy; anyone else reads no name. A request's
    // analysis is named after the plan its unit reads.
    id: row.id, name,
    ...(row.execution_provider !== "hand" && { reading }),
    status: visible.status, statusLabel: visible.label,
    failure: row.status === "canceled" ? "Analyse annulée." : retry ? null : failure,
    // A job read without a version opens its review without one: never « ?versionId=null ».
    reviewHref: readable ? takeoffReviewHref({ projectId, jobId: row.id, versionId: row.estimate_version_id }) : null,
    createdAt: row.created_at, finishedAt: row.analysis_finished_at ?? row.completed_at,
  };
}

type OmittedEntry<T extends string> = { id: string; name: string; reason: T };

function omittedEntries<T extends string>(entries: unknown, reasons: readonly T[]): OmittedEntry<T>[] {
  return (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    const piece = entry as { id?: unknown; name?: unknown; reason?: unknown };
    return typeof piece.id === "string" && typeof piece.name === "string" && reasons.includes(piece.reason as T)
      ? [{ id: piece.id, name: piece.name, reason: piece.reason as T }] : [];
  });
}

const PLAN_REASONS = ["alternate", "identical_copy", "unsupported_format", "not_requested", "not_selected"] as const;
const REFERENCE_REASONS = ["unreadable", "unsupported_format", "limit", "no_text", "no_prescription"] as const;

/**
 * The references of a manifest's coverage attached less a part (M653-02), as it recorded them: the passages the reading
 * rule withheld, the pages whose text was not read whole.
 */
function withheldEntries(entries: unknown) {
  const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0 ? value as number : 0;
  return (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    const piece = entry as { id?: unknown; name?: unknown; passages?: unknown; unread_pages?: unknown };
    const passages = count(piece.passages);
    const unreadPages = count(piece.unread_pages);
    return typeof piece.id === "string" && typeof piece.name === "string" && (passages || unreadPages)
      ? [{ id: piece.id, name: piece.name, passages, unreadPages }] : [];
  });
}

/**
 * A request's analyses in the order its manifest records (one analysis per plan: its plans' names), so that its first unit
 * is the analysis a later command replaces by default; by their keys otherwise, as read.
 */
function inManifestOrder(jobs: JobRow[], manifest: unknown) {
  const units = (manifest as { units?: unknown } | null)?.units;
  const ordinal = new Map((Array.isArray(units) ? units : []).flatMap((unit) => {
    const entry = unit as { key?: unknown; ordinal?: unknown };
    return typeof entry.key === "string" && typeof entry.ordinal === "number" ? [[entry.key, entry.ordinal] as const] : [];
  }));
  const place = (job: JobRow) => ordinal.get(job.launch_unit_key ?? "") ?? Number.MAX_SAFE_INTEGER;
  return jobs.map((job, index) => ({ job, index })).sort((left, right) => place(left.job) - place(right.job) || left.index - right.index)
    .map((entry) => entry.job);
}

/** The plans and pieces a request's coverage names, whose read rights decide what the member sees of them. */
function coverageSourceIds(manifest: unknown) {
  const coverage = (manifest as Partial<TakeoffLaunchManifest> | null)?.coverage;
  return [...omittedEntries(coverage?.plans_omitted, PLAN_REASONS), ...omittedEntries(coverage?.references_omitted, REFERENCE_REASONS),
    ...withheldEntries(coverage?.references_withheld)].map((entry) => entry.id);
}

/**
 * What the request sealed, by name only: the manifest itself (digests, files, budget) never reaches a member, nor the ids
 * of its pieces. A piece is named only to a member who may read its plan file or its dossier piece (`visible`); anyone
 * else reads « Plan N » or « Pièce N », its rank in its list.
 */
export function toAffaireTakeoffCoverage(manifest: unknown, visible: TakeoffVisibleSources, read = new Set<string>()): AffaireTakeoffZoneRequest["coverage"] {
  const coverage = (manifest as Partial<TakeoffLaunchManifest> | null)?.coverage;
  if (!coverage || typeof coverage.plans_retained !== "number") return null;
  const named = <T extends string>(entries: OmittedEntry<T>[], neutral: string) => entries.map((entry, index) => ({
    name: isTakeoffSourceVisible(visible, entry.id) ? entry.name : `${neutral} ${index + 1}`, reason: entry.reason }));
  const withheld = withheldEntries(coverage.references_withheld).map((entry, index) => ({
    name: isTakeoffSourceVisible(visible, entry.id) ? entry.name : `Pièce ${index + 1}`, passages: entry.passages,
    ...(entry.unreadPages ? { unreadPages: entry.unreadPages } : {}) }));
  return {
    plansRetained: coverage.plans_retained,
    plansOmitted: named(omittedEntries(coverage.plans_omitted, PLAN_REASONS)
      .filter(piece => !read.has("plan:" + piece.id) || !isTakeoffSourceVisible(visible, piece.id)), "Plan"),
    referencesOmitted: named(omittedEntries(coverage.references_omitted, REFERENCE_REASONS), "Pièce"),
    ...(withheld.length ? { referencesWithheld: withheld } : {}),
  };
}

/**
 * The takeoff's zone on the affaire's page, for the member who reads it: the latest launch request with every analysis of
 * it and its coverage, the affaire's latest analysis and latest readable one (whatever their request or version), and its
 * latest end of analysis, the event the members' notifications show. Reading never spends and never writes.
 */
export async function readAffaireTakeoffZone(context: AuthenticatedTenantContext, projectId: string): Promise<AffaireTakeoffZoneData> {
  // The two activations the zone shows, read once: the marker takes them instead of reading them again. Plans are
  // dispatched one by one only once the launch is active (takeoff_plan_dispatch_active requires it): the dispatch is asked
  // only then, as before the marker, beside the marker's own read.
  const launchActive = await isTakeoffLaunchActive();
  const dispatchRead = launchActive ? isTakeoffPlanDispatchActive() : Promise.resolve(false);
  dispatchRead.catch(() => undefined);
  // The marker is read before the zone (a change made meanwhile moves the next one) and answered only once the reads that
  // follow checked the member's access to the affaire. What it read that the zone would read again is handed over.
  const { marker: activityMarker, facts } = await readTakeoffActivityMarker(context, projectId,
    { launchActive, dispatchActive: dispatchRead });
  const dispatchActive = await dispatchRead;
  // Checks the member's access to the affaire first.
  const launch = await readAffaireTakeoffLaunchState(context, projectId, { active: launchActive, shown: facts.shown });
  const requestId = launch.request?.id ?? null;
  // A hand analysis read nothing: it is never the affaire's latest analysis, nor the one a relaunch extends.
  const jobs = () => context.supabase.from("takeoff_jobs").select(JOB_SELECT)
    .eq("tenant_id", context.tenantId).eq("project_id", projectId).neq("execution_provider", "hand");
  const [canOperate, requestRow, sealed, requestJobs, latest, latestReadable, ends, unrequested, planDispatch] = await Promise.all([
    // The preparation's write rule (an administrator, or an engineer who may write the affaire): who sees its options.
    assertPreparationProjectAccess(context, projectId, true).then(() => true, () => false),
    requestId ? context.supabase.from("takeoff_launch_requests").select("completion_event_id")
      .eq("tenant_id", context.tenantId).eq("id", requestId).maybeSingle() : Promise.resolve({ data: null, error: null }),
    // The manifest is not a member's column: read by the server after the access check, projected by name.
    requestId ? createServiceRoleClient().from("takeoff_launch_requests").select("manifest")
      .eq("tenant_id", context.tenantId).eq("project_id", projectId).eq("id", requestId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    requestId ? context.supabase.from("takeoff_jobs").select(REQUEST_JOB_SELECT).eq("tenant_id", context.tenantId)
      .eq("project_id", projectId).eq("launch_request_id", requestId).order("launch_unit_key").order("id")
      : Promise.resolve({ data: [] as JobRow[], error: null }),
    jobs().order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1),
    jobs().in("status", ["completed", "applied"]).order("completed_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false }).limit(1),
    context.supabase.rpc("list_affaire_takeoff_completions", { p_project_id: projectId, p_limit: 5, p_offset: 0 }),
    // An analysis outside any request that something will still move: the database's own rule, the one it applies before
    // admitting a launch (read by the server after the access check; only whether one runs reaches the member).
    facts.unrequestedRunning !== null ? { data: facts.unrequestedRunning, error: null }
      : createServiceRoleClient().rpc("takeoff_running_analysis_outside_request", { p_tenant_id: context.tenantId, p_project_id: projectId }),
    launch.active && dispatchActive,
  ]);
  for (const result of [requestRow, sealed, requestJobs, latest, latestReadable, ends, unrequested]) {
    if (result.error) readError(result.error);
  }

  const completionEventId = (requestRow.data as { completion_event_id?: string | null } | null)?.completion_event_id ?? null;
  const events = ((ends.data ?? []) as Array<{ event_id: string; outcome: string; finished_at: string; reason_code: string | null }>)
    .flatMap((event) => {
      const outcome = toTakeoffAnalysisOutcome(event.outcome);
      return outcome ? [{ eventId: event.event_id, outcome, finishedAt: event.finished_at,
        reason: outcome === "failure" ? takeoffCompletionFailureReason(event.reason_code) : null }] : [];
    });
  const { request } = launch;
  const manifest = (sealed.data as { manifest?: unknown } | null)?.manifest ?? null;
  const unitPlans = unitPlansOf(manifest);
  const omissions = omittedEntries((manifest as Partial<TakeoffLaunchManifest> | null)?.coverage?.plans_omitted, PLAN_REASONS);
  const listedJobs = [...((requestJobs.data ?? []) as JobRow[]), ...((latest.data ?? []) as JobRow[]),
    ...((latestReadable.data ?? []) as JobRow[])];
  // The member's own read rights on every plan and piece the answer would name: its coverage's, and the plan each listed
  // analysis is named after (no read when there is none). Whether the automatic start can still begin, for this member.
  const waits = request !== null && ["evaluating", "not_eligible", "blocked"].includes(request.state);
  const [visible, canStart, canCancel, recoveries, earlier] = await Promise.all([
    readTakeoffVisibleSources({ supabase: context.supabase, tenantId: context.tenantId, projectId,
      ids: [...coverageSourceIds(manifest), ...listedJobs.map(namedPlanFileOf), ...[...unitPlans.values()].map((plan) => plan.id)] }),
    waits && request.origin === "automatic"
      ? facts.shown?.requestId === request.id ? { data: facts.shown.canStart, error: null }
        : createServiceRoleClient().rpc("takeoff_launch_request_can_start", { p_request_id: request.id, p_actor: context.userId })
      : Promise.resolve({ data: false, error: null }),
    // « Annuler ce lancement », for a member who may pay on the affaire (the database's own rule).
    waits && canOperate
      ? createServiceRoleClient().rpc("takeoff_launch_request_can_cancel", { p_request_id: request.id, p_actor: context.userId })
      : Promise.resolve({ data: false, error: null }),
    // Only an analysis of this request shows its recovery.
    savedReadings(context.tenantId, context.userId,
      ((requestJobs.data ?? []) as JobRow[]).filter(job => job.status === "failed").map(job => job.id)),
    // Among the plans this request left out, those another analysis has read.
    omissions.length ? selectInChunks(omissions.map(piece => "plan:" + piece.id), keys =>
      context.supabase.from("takeoff_jobs").select("launch_unit_key")
        .eq("tenant_id", context.tenantId).eq("project_id", projectId).neq("execution_provider", "hand")
        .in("status", ["completed", "applied"]).in("launch_unit_key", keys)) : { data: [], error: null },
  ]);
  if (canStart.error) readError(canStart.error);
  if (canCancel.error) readError(canCancel.error);
  if (earlier.error) readError(earlier.error);
  const read = new Set((earlier.data ?? []).flatMap(row => row.launch_unit_key ? [row.launch_unit_key] : []));
  // Only an analysis of this request is named after its manifest's units: an older one never borrows a plan's name.
  const orderedJobs = inManifestOrder((requestJobs.data ?? []) as JobRow[], manifest);
  const neutralNames = new Map(orderedJobs.map((job, index) => [job.id, `Plan ${index + 1}`]));
  const toJob = (row: unknown) => {
    const job = row as JobRow;
    const own = request !== null && job.launch_request_id === request.id;
    const unit = own ? unitPlans.get(job.launch_unit_key ?? "") : undefined;
    const view = toZoneJob(projectId, job, visible, unit, neutralNames.get(job.id));
    if (own && view.reading && request) {
      const saved = recoveries.saved.get(job.id);
      view.reading.steps = readingSteps({ ...job, started_at: job.started_at ?? null, reading_progress: job.reading_progress },
        view.reading, { created_at: request.createdAt, admitted_at: request.admittedAt }, saved, recoveries.stops.get(job.id));
      if (view.reading.state === "failed" && unit && view.name && canOperate && planDispatch) {
        if (saved) view.reading.recovery = recoveryOf(saved);
        else view.reading.rereadJobId = job.id;
      }
    }
    return view;
  };
  return {
    active: launch.active, planDispatch,
    canOperate,
    confirmedWithoutRequest: launch.confirmedWithoutRequest,
    request: request ? {
      id: request.id, origin: request.origin, state: request.state, mandateRevision: request.mandateRevision,
      reason: request.reason, pieces: request.pieces, readingBounds: request.readingBounds ?? null, hasPayer: request.hasPayer,
      payerIsViewer: request.payerIsViewer,
      createdAt: request.createdAt, admittedAt: request.admittedAt, closedAt: request.closedAt, outcome: request.outcome,
      units: request.units, action: request.action, canStart: canStart.data === true, canCancel: canCancel.data === true,
      canceledBy: request.canceledBy,
      jobs: orderedJobs.map(toJob),
      coverage: toAffaireTakeoffCoverage(manifest, visible, read),
      completionEventId,
      keyLimitReached: takeoffRequestStoppedAtKeyLimit(request.reason, (requestJobs.data ?? []) as JobRow[]),
    } : null,
    dossierChangedSinceAnalysis: launch.dossierChangedSinceAnalysis,
    latestJob: latest.data?.[0] ? toJob(latest.data[0]) : null,
    latestReview: latestReadable.data?.[0] ? toJob(latestReadable.data[0]) : null,
    // The request's own end when it has one, else the affaire's latest.
    latestEnd: events.find((event) => event.eventId === completionEventId) ?? events[0] ?? null,
    unrequestedRunning: Boolean(unrequested.data),
    viewer: { tenantId: context.tenantId, userId: context.userId },
    activityMarker,
  };
}
