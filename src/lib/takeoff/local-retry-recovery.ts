import "server-only";

import { randomUUID } from "node:crypto";

import { startLocalHostPulse } from "@/lib/workflows/local-host-pulse";
import { startRecoveryPoll } from "@/lib/workflows/recovery-poll";
import { isLocalChatGptEnabled } from "@/lib/ai/chatgpt-local-auth";
import { getChatGptHostId } from "@/lib/ai/chatgpt-local-store";
import { createOptionalServiceRoleClient } from "@/lib/supabase/service-role";
import { takeoffPaymentHostId } from "@/lib/takeoff/payment-mandate-server";
import { TAKEOFF_RETRY_MAX } from "@/lib/takeoff/constants";
import { isTakeoffPlanDispatchActive, runLocalTakeoffDispatcherPass } from "@/lib/takeoff/local-dispatcher";

const POLL_INTERVAL_MS = 15_000;
const BATCH_SIZE = 5;

type ServiceRoleClient = NonNullable<ReturnType<typeof createOptionalServiceRoleClient>>;

/** A timestamp in microseconds, the precision of both rows' default `now()`; NaN when unreadable. */
function timestampMicros(value: string | null) {
  const parts = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(value ?? "");
  if (!parts) return Number.NaN;
  const zone = parts[3];
  const offset = zone === "Z" || zone.includes(":") ? zone : `${zone.slice(0, 3)}:${zone.slice(3) || "00"}`;
  return Date.parse(`${parts[1].replace(" ", "T")}${offset}`) * 1_000 + Number((parts[2] ?? "").padEnd(6, "0"));
}

/**
 * The pending jobs whose admission has finished: this creation's record is written. It commits after the row in the
 * application's creation, or with it once the admission is one transaction: either way it is dated by `now()` at or
 * after the row's own `created_at`. A creation whose record fails withdraws its pending row; a retry of the same
 * preparation inserts the same identifier again, later than the record an earlier attempt may have left, so that
 * record does not admit it. A relaunched job keeps its row and the record of its creation.
 */
async function readAdmittedJobIds(client: ServiceRoleClient,
  pending: Array<{ id: string; tenant_id: string; created_at: string }>) {
  if (pending.length === 0) return new Set<string>();
  // A short range of audit_logs_tenant_table_created_idx: records written since the oldest row of this page.
  const earliest = pending.reduce((oldest, job) =>
    timestampMicros(job.created_at) < timestampMicros(oldest) ? job.created_at : oldest, pending[0].created_at);
  const { data, error } = await client.from("audit_logs")
    .select("tenant_id, record_id, created_at")
    .in("tenant_id", [...new Set(pending.map((job) => job.tenant_id))])
    .eq("table_name", "takeoff_jobs")
    .gte("created_at", earliest)
    .eq("action", "takeoff.job.created")
    .in("record_id", pending.map((job) => job.id));
  if (error) throw error;
  return new Set(data.filter((receipt) => pending.some((job) => job.id === receipt.record_id
    && job.tenant_id === receipt.tenant_id
    && timestampMicros(receipt.created_at) >= timestampMicros(job.created_at))).map((receipt) => receipt.record_id));
}

export function startLocalTakeoffRetryRecovery() {
  if (!isLocalChatGptEnabled() || process.env.E2E_ARMY_BLOCK_WORKERS === "1") return;
  const client = createOptionalServiceRoleClient();
  if (!client) return;

  let afterId: string | undefined;
  const recover = async () => {
    // The dispatcher serves this Mac's whole queue in the database's order once one analysis per plan is active, and
    // after a withdrawal the plans of one analysis per plan already admitted (one at a time); with none, it answers
    // nothing and this poll keeps its former path for every other job.
    const hostId = await getChatGptHostId();
    const paymentHost = takeoffPaymentHostId(hostId);
    const { error: paymentRecoveryError } = await client.rpc("recover_takeoff_payment_jobs", { p_now: new Date().toISOString(), p_host_id: paymentHost });
    if (paymentRecoveryError && paymentRecoveryError.code !== "PGRST202") console.error("takeoff.api_retry_recovery.deferred");
    const active = await isTakeoffPlanDispatchActive(client).catch(() => false);
    await runLocalTakeoffDispatcherPass({ service: client }).catch(() => console.error("takeoff.local_retry_recovery.dispatch_failed"));
    if (active) return;
    const due = new Date().toISOString();
    // Once active, a retry that has waited past the wait ceiling is only closed by its recovery, never run (the
    // database's floor, public.takeoff_local_retry_floor; null before the activation, when nothing expires).
    const { data: floor, error: floorError } = await client.rpc("takeoff_local_retry_floor");
    if (floorError) throw floorError;
    const unexpired = floor ? `,next_retry_at.gt.${new Date(floor).toISOString()}` : "";
    let query = client.from("takeoff_jobs")
      .select("id, tenant_id, status, created_at, launch_unit_key, tenants!inner(is_active)")
      .eq("tenants.is_active", true)
      .eq("execution_provider", "chatgpt_local")
      .in("execution_host_id", [hostId, paymentHost])
      .is("analysis_outcome", null)
      .or(`status.eq.pending,and(status.eq.failed,retry_count.lt.${TAKEOFF_RETRY_MAX},next_retry_at.lte.${due}${unexpired})`)
      .order("id")
      .limit(BATCH_SIZE);
    if (afterId) query = query.gt("id", afterId);
    const { data, error } = await query;
    if (error) throw error;
    // Advance even when an entire page cannot get a processing lease.
    afterId = data.length === BATCH_SIZE ? data.at(-1)?.id : undefined;
    if (data.length === 0) return;
    const admitted = await readAdmittedJobIds(client, data.filter((job) => job.status === "pending"));
    const { processTakeoffJobAttempt } = await import("@/lib/takeoff/async-worker");
    for (const job of data) {
      // A plan of one analysis per plan is the dispatcher's (above): never a second lane on this Mac.
      if ((job as { launch_unit_key?: string | null }).launch_unit_key?.startsWith("plan:")) continue;
      // A pending row whose creation has not finished may still be withdrawn: the member is told it did not start.
      if (job.status === "pending" && !admitted.has(job.id)) continue;
      try {
        await processTakeoffJobAttempt(job.id, {
          trigger: job.status === "pending" ? "create" : "retry", correlationId: randomUUID(),
        });
      } catch {
        console.error("takeoff.local_retry_recovery.attempt_failed", { jobId: job.id });
      }
    }
  };
  // The pulse records what this Mac last did, on a timer of its own so that a long analysis in the poll above does not
  // silence it (the hosted recovery tells a job waiting its turn on a live Mac from one that nobody will take), and lets
  // this poll sleep while no job of this Mac is open.
  startRecoveryPoll({ intervalMs: POLL_INTERVAL_MS, run: recover, gate: startLocalHostPulse(client).gate("takeoff"),
    onError: () => console.error("takeoff.local_retry_recovery.deferred") });
}
