import "server-only";

import { getChatGptHostId } from "@/lib/ai/chatgpt-local-store";
import type { createOptionalServiceRoleClient } from "@/lib/supabase/service-role";
import { takeoffPaymentHostId } from "@/lib/takeoff/payment-mandate-server";
import type { RecoveryGate } from "@/lib/workflows/recovery-poll";

type ServiceRoleClient = NonNullable<ReturnType<typeof createOptionalServiceRoleClient>>;

export type HostPulseLane = "takeoff" | "launch" | "intake";
const LANES: HostPulseLane[] = ["takeoff", "launch", "intake"];

// A job created while every flag was false is seen by the next pulse, which wakes its loop at once.
const PULSE_INTERVAL_MS = 30_000;
// Before the migration is applied (PostgREST PGRST202), look again now and then: an apply is picked up without a restart.
const PULSE_MISSING_RETRY_MS = 600_000;
const PULSE_MAX_FAILURE_DELAY_MS = 120_000;
// A pulse that has not answered by then counts as failed: every loop goes back to its own cadence until one answers,
// and the next pulse is sent on time. Half the interval, so that a flag is never trusted for more than 45 seconds.
const PULSE_DEADLINE_MS = 15_000;
// The database reads a Mac as live for five minutes after its last sign (private.takeoff_local_host_live_window). The
// pulse is that sign; when it has not answered for this long (a database without the function, an error, a slow call),
// the former signal is sent, so that one is sent at least once a minute.
const ACTIVITY_CHECK_MS = 5_000;
const ACTIVITY_SILENCE_MS = 55_000;

export type LocalHostPulse = { gate(lane: HostPulseLane): RecoveryGate };

let current: LocalHostPulse | null = null;

/**
 * The pulse of this Mac (migration 20261130223249_local_takeoff_host_pulse.sql), one per process: every 30 seconds one
 * call records the Mac's activity and says, for each of its three loops, whether its pass could find work. A loop
 * sleeps while its flag is false (recovery-poll.ts) and is woken when the flag turns true. Without an answer (the
 * function missing, an error) every loop keeps its own cadence and the activity is recorded on its own, as before.
 * The pulse runs on its own timer, so a long analysis in a loop silences neither the pulse nor the activity, and has a
 * deadline, so a slow database neither keeps the loops asleep on an old answer nor holds back the next pulse.
 */
export function startLocalHostPulse(client: ServiceRoleClient): LocalHostPulse {
  if (current) return current;
  let flags: Record<HostPulseLane, boolean> | null = null;
  const wakers: Record<HostPulseLane, Array<() => void>> = { takeoff: [], launch: [], intake: [] };
  let lastSignalAt = Number.NEGATIVE_INFINITY;
  let failureDelayMs = PULSE_INTERVAL_MS;
  let reportedMissing = false;

  const beat = async () => {
    const startedAt = Date.now();
    let nextDelayMs: number;
    const controller = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = (async () => {
        const hostId = await getChatGptHostId();
        return client.rpc("local_takeoff_host_pulse", { p_host_id: hostId, p_payment_host_id: takeoffPaymentHostId(hostId) })
          .abortSignal(controller.signal);
      })();
      answer.catch(() => {});
      const { data, error } = await Promise.race([answer, new Promise<never>((_, reject) => {
        deadline = setTimeout(() => {
          // Named: without a reason, the database that does not answer would read as a caller who left, and go unreported.
          controller.abort(new DOMException("The pulse ran out of time", "TimeoutError"));
          reject(new Error("takeoff.local_host_pulse.deadline"));
        }, PULSE_DEADLINE_MS);
        deadline.unref?.();
      })]);
      if (error) throw error;
      const row = data?.[0];
      if (!row) throw new Error("takeoff.local_host_pulse.empty");
      lastSignalAt = startedAt;
      const previous = flags;
      flags = { takeoff: row.takeoff_due === true, launch: row.launch_due === true, intake: row.intake_due === true };
      failureDelayMs = PULSE_INTERVAL_MS;
      reportedMissing = false;
      for (const lane of LANES) {
        if (flags[lane] && previous && !previous[lane]) for (const wake of wakers[lane]) wake();
      }
      nextDelayMs = PULSE_INTERVAL_MS - (Date.now() - startedAt);
    } catch (cause) {
      flags = null;
      if ((cause as { code?: string } | null)?.code === "PGRST202") {
        if (!reportedMissing) console.error("takeoff.local_host_pulse.unavailable");
        reportedMissing = true;
        nextDelayMs = PULSE_MISSING_RETRY_MS;
      } else {
        console.error("takeoff.local_host_pulse.deferred");
        failureDelayMs = Math.min(failureDelayMs * 2, PULSE_MAX_FAILURE_DELAY_MS);
        nextDelayMs = failureDelayMs;
      }
    } finally {
      clearTimeout(deadline);
    }
    setTimeout(() => void beat(), Math.max(0, nextDelayMs)).unref();
  };

  const recordActivity = async () => {
    try {
      const { error } = await client.rpc("record_local_takeoff_host_activity", { p_host_id: await getChatGptHostId() });
      if (error) throw error;
    } catch {
      console.error("takeoff.local_host_activity.deferred");
    }
  };

  void beat();
  setInterval(() => {
    if (Date.now() - lastSignalAt < ACTIVITY_SILENCE_MS) return;
    lastSignalAt = Date.now();
    void recordActivity();
  }, ACTIVITY_CHECK_MS).unref();

  current = {
    gate: (lane) => ({
      due: () => flags === null || flags[lane],
      onDue: (wake) => void wakers[lane].push(wake),
    }),
  };
  return current;
}
