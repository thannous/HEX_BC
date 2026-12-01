import "server-only";

import { createHash } from "node:crypto";

import { canAccessAffaire } from "@/lib/affaires/access-server";
import { getAuthenticatedContext, type AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { forbidden, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TAKEOFF_LAUNCH_TRANSIENT_REASONS } from "@/lib/takeoff/launch-request";
import type { TakeoffActivityPace } from "@/lib/takeoff/activity-marker";
import { readTakeoffExecution } from "@/lib/takeoff/resume-viewer-server";

export type { TakeoffActivityPace } from "@/lib/takeoff/activity-marker";

const VERSION = "tam1";
/**
 * Beyond this many launch requests, or analyses that can still move, the marker cannot vouch for the affaire: each
 * collection asks for one row more, so one cut short is recognised and the marker is withheld (null).
 */
const ROW_LIMIT = 50;
/** Every column of a request the takeoff screens show or decide from; never its manifest, never its updated_at. */
const REQUEST_COLUMNS = "id, state, reason_code, reason_details, outcome, mandate_revision, payer_id, created_at, admitted_at, "
  + "closed_at, units_expected, units_succeeded, units_failed, units_canceled, units_not_started, completion_event_id";
/**
 * The columns of an analysis that can still move by itself (queued, read, or awaiting a programmed retry) that its
 * states are derived from. Never updated_at or a lease: an analysis renews them while it runs, and nothing shown moves.
 */
const MOVING_JOB_COLUMNS = "id, status, launch_request_id, launch_unit_key, estimate_version_id, started_at, next_retry_at, "
  + "retry_count, error_code, analysis_outcome, processing_strategy, provider_batch_state, execution_host_id";
const MOVING_JOB_FILTER = "status.in.(pending,processing),and(status.eq.failed,next_retry_at.not.is.null)";
const TRANSIENT_REASONS = new Set<string>(TAKEOFF_LAUNCH_TRANSIENT_REASONS);
const PROVIDER_WAITING = new Set(["submitted", "pending", "running"]);

type RequestRow = { state: string; reason_code: string | null };
type MovingJobRow = { status: string; next_retry_at: string | null; processing_strategy: string | null; provider_batch_state: string | null };
type MarkerRow = {
  id: string; user_id: string; is_archived: boolean;
  requests?: RequestRow[]; moving?: MovingJobRow[]; jobs?: Array<{ count?: number }>; applied?: Array<{ count?: number }>;
};

export type TakeoffActivityMarker = {
  /** Null when the marker cannot vouch for the affaire (too many rows): every check then counts as a change. */
  marker: string | null;
  pace: TakeoffActivityPace;
};

/**
 * How the affaire's takeoff can move by itself: a plan read or queued (reading); a request evaluated, admitted and not
 * closed yet, held for a reason that resolves by itself, a provider's batch or a programmed retry (waiting); else
 * nothing, and nothing is read on a timer. The same rule as the zone's « live ».
 */
export function takeoffActivityPace(requests: readonly RequestRow[], moving: readonly MovingJobRow[]): TakeoffActivityPace {
  const providerBatch = (job: MovingJobRow) => job.processing_strategy === "batch" && PROVIDER_WAITING.has(job.provider_batch_state ?? "");
  if (moving.some((job) => (job.status === "pending" || job.status === "processing") && !providerBatch(job))) return "reading";
  if (moving.length > 0) return "waiting";
  return requests.some((request) => request.state === "evaluating" || request.state === "admitted"
    || (request.state === "blocked" && TRANSIENT_REASONS.has(request.reason_code ?? ""))) ? "waiting" : null;
}

/**
 * One read of the affaire by the server, after the member's own context: its owner and archive state, every launch
 * request with the columns the screens read, the analyses that can still move by themselves with theirs, the count of
 * its analyses and of those reported to the estimate. The digest also binds the member (tenant, user, role) and their
 * Mac (its id and the state of their subscription, read without SQL). Read by the service role, so that an analysis
 * hidden from the member by its version's rule still moves the marker when its unit's state, shown to them, moves.
 *
 * Covered: a request created, evaluated, blocked, admitted, closed or set aside, its units' counts and its payer; an
 * analysis created, deleted, queued, started, ended, failed, scheduled for a retry or reported to the estimate. Not
 * covered (read again on the member's own gestures, and on focus every 5 minutes): the dossier's pieces, the brief, the
 * flags, the rights on each plan.
 */
async function readMarkerRow(tenantId: string, projectId: string) {
  const service = createServiceRoleClient();
  const query = service.from("estimate_projects").select([
    "id", "user_id", "is_archived",
    `requests:takeoff_launch_requests!takeoff_launch_requests_project_fkey(${REQUEST_COLUMNS})`,
    `moving:takeoff_jobs!takeoff_jobs_project_tenant_fkey(${MOVING_JOB_COLUMNS})`,
    "jobs:takeoff_jobs!takeoff_jobs_project_tenant_fkey(count)",
    "applied:takeoff_jobs!takeoff_jobs_project_tenant_fkey(count)",
  ].join(", ") as "id")
    .eq("tenant_id", tenantId).eq("id", projectId)
    .order("created_at", { referencedTable: "requests", ascending: false }).order("id", { referencedTable: "requests" })
    .limit(ROW_LIMIT + 1, { referencedTable: "requests" })
    .or(MOVING_JOB_FILTER, { referencedTable: "moving" })
    .order("id", { referencedTable: "moving" }).limit(ROW_LIMIT + 1, { referencedTable: "moving" })
    .eq("applied.status", "applied");
  const { data, error } = await query.maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire le métré de l’affaire.");
  return data as unknown as MarkerRow | null;
}

function digest(context: Pick<AuthenticatedTenantContext, "tenantId" | "userId" | "tenantRole">, row: MarkerRow,
  execution: unknown): TakeoffActivityMarker {
  const requests = row.requests ?? [];
  const moving = row.moving ?? [];
  const pace = takeoffActivityPace(requests, moving);
  if (requests.length > ROW_LIMIT || moving.length > ROW_LIMIT) return { marker: null, pace: pace ?? "waiting" };
  const marker = createHash("sha256").update(JSON.stringify([
    VERSION, context.tenantId, context.userId, context.tenantRole, execution, row,
  ])).digest("base64url");
  return { marker, pace };
}

/**
 * The marker of an affaire whose read access the caller already checked (its payload reads it first, so that a change
 * made during the payload's own reads moves the next marker, never hides behind this one).
 */
export async function readTakeoffActivityMarker(context: AuthenticatedTenantContext, projectId: string): Promise<TakeoffActivityMarker> {
  const [row, execution] = await Promise.all([readMarkerRow(context.tenantId, projectId), readTakeoffExecution(context)]);
  if (!row) return { marker: null, pace: "waiting" };
  return digest(context, row, execution);
}

/**
 * The marker for the signed-in member, with the affaire read rule of requireAffaireAccess applied to the row the
 * marker reads: an affaire outside their active tenant or archived is not found, one their role and ownership do not
 * let them read is refused. Two requests: the member's tenant, then the marker.
 */
export async function readTakeoffActivityMarkerForMember(projectId: string) {
  const context = await getAuthenticatedContext();
  const [row, execution] = await Promise.all([readMarkerRow(context.tenantId, projectId), readTakeoffExecution(context)]);
  if (!row || row.is_archived) throw notFound("Affaire introuvable.");
  if (!canAccessAffaire(context, row.user_id, "read")) throw forbidden("Accès refusé à cette affaire.");
  return { ...digest(context, row, execution), viewer: { tenantId: context.tenantId, userId: context.userId } };
}
