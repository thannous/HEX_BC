import { PLAN_SELECTION_LIMIT } from "@/lib/takeoff/plan-selection-limit";
import "server-only";

import { createHash } from "node:crypto";

import { affaireOwnerFilter } from "@/lib/affaires/access-server";
import { briefProgressLine, briefProgressPages, type BriefRows } from "@/lib/affaires/analysis-progress-briefs";
import { boundHeld, CONTROL_LIMIT, REQUEST_JOB_COLUMNS, readStandaloneJobLanes, type Job } from "@/lib/affaires/analysis-progress-jobs";
import {
  ANALYSIS_PROGRESS_HISTORY_WINDOW_MS,
  analysisProgressWindows,
  DOCUMENT_COLUMNS,
  documentLaneFilter,
  REQUEST_COLUMNS,
  REQUEST_REASON_FILTER,
  requestLaneFilter,
} from "@/lib/affaires/analysis-progress-lanes";
import {
  ANALYSIS_PROGRESS_SAFETY_MS,
  formatAnalysisProgressEtag,
  formatUnmarkedAnalysisProgressEtag,
  matchingAnalysisProgressEtag,
  matchingUnmarkedAnalysisProgressEtag,
  readAnalysisProgressMarker,
} from "@/lib/affaires/analysis-progress-marker";
import { analysisProgressPages } from "@/lib/affaires/analysis-progress-pages";
import type { AnalysisProgress, AnalysisProgressLine, ControlAddress } from "@/lib/affaires/analysis-progress-contract";
import {
  AFFAIRE_INTAKE_ANALYSIS_STALE_MS,
  AFFAIRE_INTAKE_PROCESSING_LABEL,
  intakeSelectionPosition,
  isAffaireIntakeAnalysisStale,
  isAffaireIntakeReanalysisPending,
} from "@/lib/affaires/intake";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { readFeatureEnabled } from "@/lib/feature-flags";
import { internalError, mapSupabaseError } from "@/lib/http/api-response";
import {
  describeAffaireTakeoffJob,
  describeAffaireTakeoffPlanProgress,
  describeAffaireTakeoffRequest,
  type AffaireTakeoffZoneJob,
} from "@/lib/takeoff/affaire-takeoff-zone";
import { TAKEOFF_COMPLETION_LABELS, toTakeoffNoticeOutcome } from "@/lib/takeoff/completion-outcome";
import { TAKEOFF_MODULE_ENABLED_FLAG_KEY } from "@/lib/takeoff/constants";
import { readOutlineAlerts } from "@/lib/takeoff/estimate-outline-alerts";
import { takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import { isTakeoffLaunchReason, TAKEOFF_LAUNCH_REQUEST_STATES, type TakeoffLaunchRequestState } from "@/lib/takeoff/launch-request";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";
import { describeTakeoffRequestOrigin } from "@/lib/takeoff/request-activity";
import { readingLine, readingOrder } from "@/lib/takeoff/reading-progress";
import { readingIssue } from "@/lib/takeoff/reading-interruption";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { recoveryOf } from "@/lib/takeoff/reading-recovery";
import { savedReadings } from "@/lib/takeoff/reading-recovery-server";
import { readingSteps } from "@/lib/takeoff/reading-steps";
import { controlFailure, progressFailureMessage, resolveTakeoffVisibleJobStatus,
  TAKEOFF_API_RESPONSE_LOST_MESSAGE, TAKEOFF_API_KEY_LOST_MESSAGE } from "@/lib/takeoff/visible-status";

const HISTORY_WINDOW_MS = ANALYSIS_PROGRESS_HISTORY_WINDOW_MS;
type AuthenticatedContext = Awaited<ReturnType<typeof getAuthenticatedContext>>;
type Project = { id: string; name: string };
type ProgressGroup = { project: Project; lines: Array<{ line: AnalysisProgressLine; own: boolean; updatedAt: string }> };

function failureKind(job: Job, reason?: string) {
  if (reason === TAKEOFF_API_RESPONSE_LOST_MESSAGE) return "uncertain";
  if (reason === TAKEOFF_API_KEY_LOST_MESSAGE) return "access";
  return readingIssue(job.error_code, !!controlFailure(job.error_code, job.error_message));
}

function zoneJob(projectId: string, job: Job): AffaireTakeoffZoneJob {
  const retries = job.status === "failed" && readingLine(job, "", null).state === "waiting";
  const visible = resolveTakeoffVisibleJobStatus({
    status: retries ? "pending" : job.status,
    processingStrategy: job.processing_strategy,
    providerBatchState: job.provider_batch_state,
    exceptionCount: job.exceptions.length,
  });
  const reviewable = job.status === "completed" || job.status === "applied";
  return {
    id: job.id,
    name: null,
    status: visible.status,
    statusLabel: visible.label,
    failure: job.status === "failed" && !retries ? progressFailureMessage(job.error_code, job.error_message) : null,
    reviewHref: reviewable ? takeoffReviewHref({ projectId, jobId: job.id, versionId: job.estimate_version_id }) : null,
    createdAt: job.created_at,
    finishedAt: job.analysis_finished_at ?? job.completed_at,
  };
}

function jobState(job: AffaireTakeoffZoneJob): AnalysisProgressLine["state"] {
  if (job.status === "processing") return "reading";
  if (job.status === "queued" || job.status === "provider_pending") return "waiting";
  return "finished";
}

function isLaunchState(state: string): state is TakeoffLaunchRequestState {
  return (TAKEOFF_LAUNCH_REQUEST_STATES as readonly string[]).includes(state);
}

function pieceCount(count: number, singular: string, plural = singular) {
  return count === 1 ? `1 pièce ${singular}` : `${count} pièces ${plural}`;
}

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function unitPlanId(job: Job) {
  // A format-2 unit is keyed by its plan copy. Its job has no source_file_path.
  const key = job.launch_unit_key;
  if (!key?.startsWith("plan:")) return null;
  const id = key.slice(5);
  return UUID.test(id) ? id : null;
}

function singlePreparedPlan(sources: unknown) {
  if (!Array.isArray(sources)) return null;
  const plans = sources.filter((entry) => entry?.kind === "plan" && entry.active === true);
  const id = plans[0]?.document_id;
  return plans.length === 1 && typeof id === "string" && UUID.test(id) ? id : null;
}

function latestRows<Row extends { id: string; updated_at: string }>(live: Row[], ended: Row[]) {
  const rows = new Map(live.map((row) => [row.id, row]));
  for (const row of ended) {
    const prior = rows.get(row.id);
    if (!prior || Date.parse(row.updated_at) >= Date.parse(prior.updated_at)) rows.set(row.id, row);
  }
  return [...rows.values()];
}

function completionKey(...parts: Array<string | string[] | null>) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/**
 * The poll's answer to a conditional read. The marker is read before the payload, so a change committed between
 * the two reads changes the next marker. The entity tag expires at the first instant the clock alone could change
 * the payload, and after the safety interval in any case.
 */
export async function readAffaireAnalysisProgressConditional(
  cursor: string | undefined, ifNoneMatch: string | null,
): Promise<{ notModified: true; etag: string } | { notModified: false; etag: string | null; data: AnalysisProgress }> {
  const context = await getAuthenticatedContext();
  const now = Date.now();
  let pending = false;
  let briefRows: BriefRows | undefined;
  // The marker could not vouch for this page recently: read the payload alone, as before the marker existed.
  const unmarked = ifNoneMatch ? matchingUnmarkedAnalysisProgressEtag(ifNoneMatch, now) : null;
  if (unmarked) return { notModified: false, etag: unmarked, data: (await readAnalysisProgressSnapshot(context, cursor)).progress };
  const marker = await readAnalysisProgressMarker({
    onQuestionMarker: value => { pending = value; },
    onBriefRows: rows => { briefRows = rows; },
    includeControls: !cursor && (context.tenantRole === "admin" || context.tenantRole === "engineer"),
    supabase: context.supabase, tenantId: context.tenantId, userId: context.userId,
    owner: affaireOwnerFilter(context, "read"), cursor, takeoffDefault: takeoffModuleDefault(), now,
  });
  const current = marker && ifNoneMatch ? matchingAnalysisProgressEtag(ifNoneMatch, marker, now) : null;
  if (current) return { notModified: true, etag: current };
  const { progress, changesAt } = await readAnalysisProgressSnapshot(context, cursor, pending, briefRows);
  const etag = marker ? formatAnalysisProgressEtag(marker, Math.min(now + ANALYSIS_PROGRESS_SAFETY_MS, changesAt))
    : formatUnmarkedAnalysisProgressEtag(now + ANALYSIS_PROGRESS_SAFETY_MS);
  return { notModified: false, etag, data: progress };
}

export async function readAffaireAnalysisProgress(cursor: string | undefined): Promise<AnalysisProgress> {
  const context = await getAuthenticatedContext();
  return (await readAnalysisProgressSnapshot(context, cursor)).progress;
}

/** The payload, and the first instant at which the clock alone could change it. */
async function readAnalysisProgressSnapshot(
  { supabase, tenantId, userId, tenantRole }: AuthenticatedContext, cursor: string | undefined,
  pending = true, briefRows?: BriefRows,
): Promise<{ progress: AnalysisProgress; changesAt: number }> {
  const observedAt = new Date();
  const pages = analysisProgressPages(cursor);
  const owner = affaireOwnerFilter({ userId, tenantRole }, "read");
  const now = observedAt.getTime();
  const windows = analysisProgressWindows(now);
  const { cutoff, activityCutoff, staleBefore } = windows;
  let changesAt = Number.POSITIVE_INFINITY;

  const readDocuments = (live: boolean) => {
    const query = supabase.from("affaire_intake_documents").select(DOCUMENT_COLUMNS)
      .eq("tenant_id", tenantId).eq("project.tenant_id", tenantId).eq("project.is_archived", false)
      .eq("upload_status", "uploaded").is("deleted_at", null).is("deletion_started_at", null);
    query.or(documentLaneFilter(live, windows));
    return owner ? query.eq("project.user_id", owner) : query;
  };

  const readRequests = (live: boolean) => {
    const query = supabase.from("takeoff_launch_requests").select(
      `${REQUEST_COLUMNS}, jobs:takeoff_jobs!takeoff_jobs_launch_request_fkey(${REQUEST_JOB_COLUMNS}, metrics:takeoff_run_metrics!takeoff_run_metrics_job_id_fkey(chunk_index,created_at,duration_ms,status:metadata->>status)), project:estimate_projects!takeoff_launch_requests_project_fkey!inner(id,name)`,
    ).eq("tenant_id", tenantId).eq("project.tenant_id", tenantId).eq("project.is_archived", false)
      .or(REQUEST_REASON_FILTER)
      // Each review needs only an existence witness.
      .order("id", { referencedTable: "jobs" }).limit(PLAN_SELECTION_LIMIT, { referencedTable: "jobs" }).limit(1, { referencedTable: "jobs.exceptions" })
      .or(requestLaneFilter(live ? "live" : "ended", windows));
    boundHeld(query, "jobs");
    return owner ? query.eq("project.user_id", owner) : query;
  };

  let controls: ControlAddress[] = [];
  async function readStandaloneJobs() {
    const lanes = await readStandaloneJobLanes({ supabase, tenantId, owner, cutoff, activityCutoff, pages,
      onControls: !cursor && (tenantRole === "admin" || tenantRole === "engineer") ? (items, nextExpiry) => {
        controls = items;
        changesAt = Math.min(changesAt, nextExpiry);
      } : undefined });
    return {
      live: latestRows(lanes.jobLive, lanes.jobRetry),
      ended: [...lanes.jobAnalysisEnd, ...lanes.jobCompletedEnd, ...lanes.jobLegacyEnd],
    };
  }

  const enabled = takeoffModuleDefault() || readFeatureEnabled(tenantId, TAKEOFF_MODULE_ENABLED_FLAG_KEY, { supabase }).then((flag) => {
    if (flag.failed) throw internalError("Impossible de lire le suivi des analyses.");
    return flag.enabled;
  });
  const [liveDocuments, endedDocuments, briefs, takeoff] = await Promise.all([
    pages.read("documentLive", () => readDocuments(true)),
    pages.read("documentEnd", () => readDocuments(false)),
    briefProgressPages(pages).read(supabase, { tenantId, owner, cutoff }, briefRows),
    Promise.resolve(enabled).then((takeoffEnabled) => takeoffEnabled ? Promise.all([
      pages.read("requestLive", () => readRequests(true)),
      pages.read("requestEnd", () => readRequests(false)),
      readStandaloneJobs(),
      !cursor && pending ? readOutlineAlerts(tenantId, userId) : [],
    ]) : null),
  ]);
  const [liveRequests, endedRequests, standaloneJobs, questions] = takeoff ?? [[], [], { live: [], ended: [] }, []];
  const requests = latestRows(liveRequests, endedRequests);
  const jobsByState = latestRows(standaloneJobs.live, standaloneJobs.ended);
  const requestJobs = requests.flatMap(row => row.jobs);
  const recoveries = await savedReadings(tenantId, userId, [...requestJobs, ...jobsByState]
    .filter(job => job.status === "failed" && job.analysis_outcome === "failure").map(job => job.id));
  // An old failure remains in history, but is no longer an instruction to re-read the plan.
  const latest = new Map<string, Job>();
  for (const job of requestJobs) {
    const file = unitPlanId(job);
    if (!file) continue;
    const prior = latest.get(file);
    if (!prior || job.created_at > prior.created_at || (job.created_at === prior.created_at && job.id > prior.id)) {
      latest.set(file, job);
    }
  }
  const singleUnit = requests.filter((row) => row.units_expected === 1);
  const groupedJobs = singleUnit.flatMap(({ jobs }) => jobs[0]?.launch_unit_key === "grouped" ? [jobs[0].id] : []);
  const groupedPlans = new Map<string, string | null>();
  if (groupedJobs.length) {
    const { data, error } = await supabase.from("takeoff_jobs").select("id, sources:preparation_snapshot->preparation->sources")
      .eq("tenant_id", tenantId).in("id", groupedJobs).limit(32);
    if (error) throw mapSupabaseError(error, "Impossible de lire le périmètre de la relance.");
    for (const job of data ?? []) groupedPlans.set(job.id, singlePreparedPlan(job.sources));
  }
  const targeted = singleUnit.flatMap((row) => {
    const job = row.jobs[0];
    const id = job && (unitPlanId(job) ?? groupedPlans.get(job.id));
    return id && job ? [[row.id, { id, setId: job.plan_set_id }] as const] : [];
  });
  const planIdByRequest = new Map(targeted);
  const planNames = new Map<string, { name: string; setId: string }>();
  const planIds = [...new Set(requests.flatMap((row) => row.jobs.flatMap((job) => {
    const id = unitPlanId(job) ?? groupedPlans.get(job.id);
    return id ? [id] : [];
  })))];
  for (let offset = 0; offset < planIds.length; offset += 32) {
    // Only the member's readable plan file can supply the label, never a job's copy of its name.
    const { data, error } = await supabase.from("plan_files").select("id, plan_set_id, file_name, metadata")
      .eq("tenant_id", tenantId).in("id", planIds.slice(offset, offset + 32)).limit(32);
    if (error) throw mapSupabaseError(error, "Impossible de vérifier l’accès aux plans de l’affaire.");
    for (const file of data ?? []) {
      const metadata = file.metadata && typeof file.metadata === "object" && !Array.isArray(file.metadata) ? file.metadata : null;
      planNames.set(file.id, { setId: file.plan_set_id, name: getPlanFileDisplayName({ ...file, metadata }) });
    }
  }

  const groups = new Map<string, ProgressGroup>();
  function add(project: Project, line: AnalysisProgressLine, own: boolean) {
    const group = groups.get(project.id) ?? { project, lines: [] };
    group.lines.push({ line, own, updatedAt: line.updatedAt });
    groups.set(project.id, group);
  }

  for (const row of briefs) {
    const line = briefProgressLine(row, now, completionKey);
    if (!line) continue;
    if (line.state === "reading" && row.processing_lease_expires_at) {
      changesAt = Math.min(changesAt, Date.parse(row.processing_lease_expires_at));
    }
    if (row.completed_at) changesAt = Math.min(changesAt, Date.parse(row.completed_at) + HISTORY_WINDOW_MS);
    add({ id: row.project.id, name: row.project.name }, line, row.created_by === userId);
  }

  type Dossier = {
    positions: string[];
    project: Project; reading: number; waiting: number; classified: number; failed: number; review: number;
    updatedAt: string; own: boolean; completionKeys: string[];
  };
  const dossiers = new Map<string, Dossier>();
  for (const row of latestRows(liveDocuments, endedDocuments)) {
    const facts = { classificationStatus: row.classification_status, classificationUpdatedAt: row.updated_at, issues: row.issues };
    const processing = row.classification_status === "processing" || isAffaireIntakeReanalysisPending(facts);
    const stale = Date.parse(row.updated_at) < Date.parse(staleBefore) && isAffaireIntakeAnalysisStale(facts);
    const bucket = stale ? "failed"
      : processing ? "reading"
      : row.classification_status === "queued" ? "waiting"
      : row.classification_status === "classified" ? "classified"
      : row.classification_status === "failed" ? "failed" : "review";
    const finished = bucket !== "reading" && bucket !== "waiting";
    const proposalAt = typeof row.proposal_at === "string" ? row.proposal_at : null;
    const classifiedAt = row.classified_at && Date.parse(row.classified_at) >= Date.parse(proposalAt ?? row.classified_at)
      ? row.classified_at : proposalAt;
    const resultTime = stale ? Date.parse(row.updated_at) + AFFAIRE_INTAKE_ANALYSIS_STALE_MS
      : Date.parse(finished && bucket !== "failed" ? classifiedAt ?? row.updated_at : row.updated_at);
    const updatedAt = new Date(Number.isFinite(resultTime) ? resultTime : Date.parse(row.updated_at)).toISOString();
    if (finished && updatedAt <= cutoff) continue;
    // A finished piece leaves the window, and a piece being read turns stale, without any write.
    const clockChange = finished ? Date.parse(updatedAt) + HISTORY_WINDOW_MS
      : processing ? Date.parse(row.updated_at) + AFFAIRE_INTAKE_ANALYSIS_STALE_MS : Number.POSITIVE_INFINITY;
    if (clockChange > now && clockChange < changesAt) changesAt = clockChange;
    const id = `${row.project.id}:${finished ? "finished" : "live"}`;
    const dossier = dossiers.get(id) ?? {
      project: row.project, positions: [], reading: 0, waiting: 0, classified: 0, failed: 0, review: 0, updatedAt, own: false,
      completionKeys: [],
    };
    dossier[bucket]++;
    const position = bucket === "reading" && intakeSelectionPosition(row.issues);
    if (position) dossier.positions.push(position);
    if (finished) dossier.completionKeys.push(completionKey("dossier", row.id, bucket, classifiedAt, stale ? row.updated_at : null, row.issues));
    if (updatedAt > dossier.updatedAt) dossier.updatedAt = updatedAt;
    dossier.own ||= row.created_by === userId;
    dossiers.set(id, dossier);
  }

  for (const [id, dossier] of dossiers) {
    const { project, reading, waiting, classified, failed, review, updatedAt, own, completionKeys } = dossier;
    const counts = [
      reading && pieceCount(reading, "en cours"),
      waiting && pieceCount(waiting, "en attente"),
      classified && pieceCount(classified, "classée", "classées"),
      failed && pieceCount(failed, "en échec"),
      review && pieceCount(review, "à vérifier"),
    ].filter(Boolean);
    add(project, {
      id, kind: "dossier", state: reading ? "reading" : waiting ? "waiting" : "finished",
      status: reading || waiting ? AFFAIRE_INTAKE_PROCESSING_LABEL : counts.join(" · "),
      detail: dossier.positions.length ? dossier.positions.join(" · ") : reading || waiting ? counts.join(" · ") : null,
      attention: failed ? "documents" : review ? "classification" : undefined,
      updatedAt, href: `/dashboard/affaires/${project.id}?view=dossier`, completionKeys,
    }, own);
  }

  // A partial control: units the reading held back, or a control still to answer on this analysis.
  const openControlJobs = new Set(controls.flatMap(control => control.answerId ? [] : [control.jobId]));
  const isHeld = (job: Pick<Job, "id" | "held">) => Boolean(job.held?.length) || openControlJobs.has(job.id);
  for (const row of requests) {
    if (!isLaunchState(row.state)) continue;
    const { project } = row;
    const jobs = row.jobs.map((job) => zoneJob(project.id, job));
    const units = { expected: row.units_expected, succeeded: row.units_succeeded, failed: row.units_failed, canceled: row.units_canceled };
    const reason = isTakeoffLaunchReason(row.reason_code) ? row.reason_code : null;
    const presentation = describeAffaireTakeoffRequest({
      state: row.state, reason, pieces: [], hasPayer: row.payer_id !== null,
      createdAt: row.created_at, admittedAt: row.admitted_at, closedAt: row.closed_at,
      outcome: toTakeoffNoticeOutcome(row.outcome), units, jobs,
    });
    const state = row.state === "closed" || row.state === "superseded" ? "finished" :
      row.state === "evaluating" || jobs.some((job) => jobState(job) === "reading") ? "reading" : "waiting";
    const reviews = jobs.filter((job) => job.reviewHref);
    const reviewLinks = new Map(reviews.map(job => [job.id, job.reviewHref]));
    const reviewRequired = row.state === "closed" && row.outcome === "success" &&
      jobs.find((job) => job.status === "review_required");
    const plan = planIdByRequest.get(row.id);
    const name = plan && planNames.get(plan.id);
    const scope = plan
      ? `${describeTakeoffRequestOrigin(row)} — ${name?.setId === plan.setId && name ? name.name : "plan sélectionné"}`
      : row.origin === "manual" ? describeTakeoffRequestOrigin(row) : null;
    const planProgress = describeAffaireTakeoffPlanProgress(units);
    // The marker and payload both embed only jobs this member may read. Never take names from the private manifest.
    const readings = row.intent === "hand_measure" ? [] : readingOrder(row.jobs).map((job, index) => {
      const fileId = unitPlanId(job) ?? groupedPlans.get(job.id);
      const file = fileId && planNames.get(fileId);
      const label = file && file.setId === job.plan_set_id ? file.name
        : job.launch_unit_key === "grouped" && !fileId ? "Analyse groupée" : `Plan ${index + 1}`;
      const line = readingLine(job, label, job.status === "failed" ? progressFailureMessage(job.error_code, job.error_message) : null);
      if (line.state === "failed" && fileId && unitPlanId(job) && latest.get(fileId)?.id !== job.id) {
        return { name: label, state: "stopped" as const, label: "Plan déjà relancé", replaced: true };
      }
      const saved = recoveries.saved.get(job.id);
      const canReadAgain = line.state === "failed" && file && file.setId === job.plan_set_id &&
        job.launch_unit_key?.startsWith("plan:") && (tenantRole === "admin" || (tenantRole === "engineer" && row.payer_id === userId));
      const issue = line.state === "failed" ? failureKind(job, line.reason) : undefined;
      const unavailable = issue && canReadAgain && (recoveries.unavailable || recoveries.missing.has(job.id) ||
        (saved && (saved.planId !== fileId || saved.requestId !== row.id)));
      // Checkpoint availability is not in the database marker. Re-check it at the very next poll.
      if (unavailable) changesAt = now;
      const reviewHref = line.state === "review" && reviewLinks.get(job.id);
      const held = isHeld(job);
      return { ...line, ...(held && { label: "Revue ouverte · contrôle partiel" }),
        steps: readingSteps(job, line, row, saved, recoveries.stops.get(job.id), held),
        ...(reviewHref && { reviewHref }),
        ...(issue && { issue: unavailable ? "unavailable" as const : issue }),
        ...(canReadAgain && !unavailable && (saved ? { recovery: recoveryOf(saved) }
          : { rereadJobId: job.id })) };
    });
    const historical = readings.length > 0 && readings.every(line => "replaced" in line);
    const partial = state === "finished" && row.outcome === "success" && row.jobs.some(isHeld);
    const updatedAt = new Date(row.closed_at ?? row.updated_at).toISOString();
    add(project, {
      id: row.id, kind: "takeoff", state,
      ...(readings.length && { readings }),
      attention: !readings.length && (row.state === "blocked" || row.state === "not_eligible" || presentation.tone === "danger")
        ? "request" : undefined,
      status: historical ? "Tentative précédente" : partial ? "Contrôle partiel" : reviewRequired ? describeAffaireTakeoffJob(reviewRequired).status : presentation.status,
      detail: historical ? null : [scope, planProgress, presentation.message].filter(Boolean).join(" · ") || null,
      updatedAt,
      completionKeys: state === "finished" ? [completionKey("request", row.completion_event_id ?? row.id, updatedAt)] : [],
      href: (row.outcome === "success" && reviews.length === 1 && reviews[0].reviewHref)
        || `/dashboard/affaires/${project.id}/takeoff?request=${row.id}`,
    }, row.confirmed_by === userId || row.payer_id === userId);
  }

  for (const row of jobsByState) {
    const project = row.project;
    const job = zoneJob(project.id, row);
    const state = jobState(job);
    const reading = readingLine(row, "Analyse", job.failure);
    const updatedAt = new Date(job.finishedAt ?? row.updated_at).toISOString();
    add(project, {
      id: job.id, kind: "takeoff", state,
      ...(state !== "finished" || reading.state === "failed" ? { readings: [{ ...reading,
        ...(reading.state === "failed" && { issue: failureKind(row, reading.reason) }),
        steps: readingSteps(row, reading, undefined, undefined, recoveries.stops.get(row.id)) }] } : {}),
      attention: reading.state === "review" && job.reviewHref ? "review" : undefined,
      status: row.status === "canceled" ? TAKEOFF_COMPLETION_LABELS.canceled :
        job.status === "provider_pending" ? job.statusLabel : describeAffaireTakeoffJob(job).status,
      detail: job.failure,
      updatedAt,
      completionKeys: state === "finished" ? [completionKey("job", row.analysis_completion_event_id ?? job.id, updatedAt)] : [],
      href: job.reviewHref ?? `/dashboard/affaires/${project.id}/takeoff?job=${job.id}`,
    }, (row.analysis_requested_by ?? row.created_by) === userId);
  }

  const compare = (a: { own: boolean; updatedAt: string }, b: { own: boolean; updatedAt: string }) =>
    Number(b.own) - Number(a.own) || b.updatedAt.localeCompare(a.updatedAt);
  const affaires = [...groups.values()].map(({ project, lines }) => ({
    project, own: lines.some((line) => line.own),
    updatedAt: lines.reduce((latest, line) => line.updatedAt > latest ? line.updatedAt : latest, ""),
    lines: lines.sort(compare).map(({ line }) => line),
  })).sort(compare).map(({ project, lines }) => ({ ...project, lines }));
  return {
    progress: { viewer: { tenantId, userId }, observedAt: observedAt.toISOString(), nextCursor: pages.nextCursor(), affaires,
      ...(controls.length > 0 && { controls: controls.slice(0, CONTROL_LIMIT), moreControls: controls.length > CONTROL_LIMIT }),
      ...(takeoff && questions.length > 0 && { questions }) },
    changesAt,
  };
}
