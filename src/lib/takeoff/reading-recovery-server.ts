import "server-only";
import { z } from "zod";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Json } from "@/types/database";
import { TakeoffError, TakeoffErrorCode } from "./errors";
import type { TakeoffJobProcessingRow } from "./job-lifecycle";
import { readTakeoffLaunchUnit } from "./launch-request";
import type { Supabase } from "./processing-context";
import type { TakeoffPreparationSnapshot } from "./preparation";
import { readingSignal, type ReadingProgress } from "./reading-progress";
import { recoverySchema, type ReadingRecovery } from "./reading-recovery";
import { READING_RECOVERY_REFUSED } from "./visible-status";

const stored = z.object({ mode: recoverySchema.shape.mode, planId: z.uuid(), requestId: z.uuid(), revision: z.int().positive(), calls: z.number(), total: z.number() });
type Saved = ReadingRecovery & z.infer<typeof stored>;

/** Call only for jobs already read under the viewer's RLS. Never send the answers to the UI. */
export async function savedReadings(tenantId: string, userId: string, jobs: string[]) {
  const saved = new Map<string, Saved>();
  const stops = new Map<string, ReadingProgress>();
  const missing = new Set(jobs);
  if (!jobs.length) return { saved, stops, missing, unavailable: false };
  try {
    const { data, error } = await createServiceRoleClient().rpc("takeoff_reading_recovery", {
      p_tenant_id: tenantId, p_actor: userId, p_jobs: jobs,
    }).abortSignal(AbortSignal.timeout(3000));
    if (error || !data) return { saved, stops, missing, unavailable: true };
    for (const row of data) {
      if (!missing.has(row.job_id)) continue;
      const signal = readingSignal.safeParse(row.stopped);
      if (signal.success) stops.set(row.job_id, signal.data);
      if (row.recovery === null) {
        missing.delete(row.job_id);
        continue;
      }
      const info = stored.safeParse(row.recovery);
      if (!info.success) continue;
      const parsed = recoverySchema.safeParse({ jobId: row.job_id, mode: info.data.mode, calls: info.data.calls, total: info.data.total });
      if (parsed.success) {
        saved.set(row.job_id, { ...info.data, ...parsed.data });
        missing.delete(row.job_id);
      }
    }
  } catch { return { saved, stops, missing, unavailable: true }; }
  return { saved, stops, missing, unavailable: false };
}

export function recoveryRefused() {
  return new TakeoffError({ status: 409, code: TakeoffErrorCode.TAKEOFF_JOB_NOT_RETRIABLE,
    retryable: false, message: READING_RECOVERY_REFUSED });
}

/** Before a new request can replace an interrupted plan, compare its effective sealed reading.
 * The first reading may have no per-plan overrides. Payment and live classification are independent. */
export function sameRecoveryScope(before: TakeoffPreparationSnapshot, after: TakeoffPreparationSnapshot, file: string) {
  function scope(snapshot: TakeoffPreparationSnapshot) {
    const { sources, objective, measurement_method, conventions, scope } = snapshot.preparation;
    const plan = sources.find(s => s.active && s.kind === "plan" && s.document_id === file);
    if (!plan?.content_hash) return null;
    const choices = snapshot.plan_reading_choices;
    return { hash: plan.content_hash, pages: plan.pages, objective, measurement_method, conventions, scope,
      revision: snapshot.preparation_revision, instruction: choices?.instruction ?? "", items: choices?.itemIds ?? null };
  }
  const prior = scope(before);
  return prior !== null && isDeepStrictEqual(prior, scope(after));
}

/** The same job can have saved more batches since the explicit restart. Never add the two counts. */
export async function readingPrefix(client: Supabase, job: TakeoffJobProcessingRow, mode: ReadingRecovery["mode"], resume?: ReadingRecovery) {
  if (resume && resume.mode !== mode) throw recoveryRefused();
  if (!job.retry_count) return resume;
  if (!job.processing_lease_token) throw recoveryRefused();
  try {
    const { data, error } = await client.rpc("takeoff_reading_prefix", {
      p_tenant_id: job.tenant_id, p_job_id: job.id, p_lease: job.processing_lease_token,
    }).abortSignal(AbortSignal.timeout(4000));
    if (!error) {
      const prefix = z.object({ calls: z.int().nonnegative(), total: z.int().positive().nullable() }).parse(data);
      if (!prefix.calls && !resume) return undefined;
      if (!resume || (resume.total === prefix.total && resume.calls <= prefix.calls)) {
        return recoverySchema.parse({ mode, jobId: job.id, ...prefix });
      }
    }
  } catch { /* No budget credit without a verifiable prefix. */ }
  throw recoveryRefused();
}

/** The PDF loader verifies the sealed original hashes. The generated fragment PDF has volatile creation dates. */
export function readingFingerprint(inputs: unknown[]) {
  return createHash("sha256").update(JSON.stringify(["reading-v1", ...inputs])).digest("hex");
}

const measurement = z.object({ measurement: z.object({}).passthrough(), included: z.array(z.string()), received: z.array(z.string()) });
export function restoreMeasurement(value: unknown, included: Set<string>, received: string[]) {
  const saved = measurement.safeParse(value);
  if (!saved.success) throw recoveryRefused();
  included.clear();
  for (const id of saved.data.included) included.add(id);
  received.splice(0, received.length, ...saved.data.received);
  return saved.data.measurement;
}

export function readingJournal(client: Supabase, job: TakeoffJobProcessingRow, total: number, resume?: ReadingRecovery) {
  const lease = job.processing_lease_token;
  const unit = readTakeoffLaunchUnit(job.preparation_snapshot);
  const eligible = !!(job.launch_request_id && unit?.key.startsWith("plan:"));
  let enabled = eligible && !!lease;
  let restored = -1;
  if (resume && (!enabled || resume.total !== total)) throw recoveryRefused();
  return async (position: number, fingerprint: string, answer?: unknown): Promise<Json | null> => {
    const lookup = answer === undefined;
    if (!lookup && restored === position) return null;
    const required = lookup && (position < (resume?.calls ?? 0) || (eligible && job.retry_count > 0));
    if (!enabled || !lease || (lookup && !required)) {
      if (required) throw recoveryRefused();
      return null;
    }
    try {
      const { data, error } = await client.rpc("takeoff_reading_checkpoint", {
        p_tenant_id: job.tenant_id, p_job_id: job.id, p_lease: lease, p_total: total,
        p_position: position, p_fingerprint: fingerprint, ...(!lookup && { p_answer: answer as Json }),
      }).abortSignal(AbortSignal.timeout(5000));
      if (!error && (lookup ? data != null || position >= (resume?.calls ?? 0) : data === true)) {
        if (lookup && data != null) restored = position;
        return data;
      }
    } catch { /* Never replay a paid call on a lost checkpoint reply. */ }
    if (required) throw recoveryRefused();
    console.warn("Sauvegarde intermédiaire du métré indisponible.", { jobId: job.id, position });
    enabled = false;
    return null;
  };
}
