import "server-only";

// Bound the delay after a failed pass so a Mac discovers a recovering database.
const MAX_RECOVERY_DELAY_MS = 120_000;
// A loop whose gate says nothing is due still runs this often: a gate that missed a case costs minutes, never a stuck job.
const SAFETY_PASS_MS = 600_000;

/**
 * Whether a loop's pass could find work now, and who wakes the loop when it could (local-host-pulse.ts). A gate wakes
 * only from an answer of the database, never from a failure.
 */
export type RecoveryGate = { due(): boolean; onDue(wake: () => void): void };

export function startRecoveryPoll({
  intervalMs, initialDelayMs = intervalMs, run, onError, gate,
}: {
  intervalMs: number;
  initialDelayMs?: number;
  /** A successful pass may choose its next delay for a busy or idle queue. */
  run: () => Promise<number | void>;
  onError: () => void;
  /** Without one, every tick runs a pass. With one, a tick sleeps while it says nothing is due. */
  gate?: RecoveryGate;
}) {
  let failureDelayMs = intervalMs;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let lastPassAt = Number.NEGATIVE_INFINITY;
  // The end of the backoff of the last failed pass (#697): no pass starts before it, a wake included.
  let backoffUntil = Number.NEGATIVE_INFINITY;
  // A pass that asked to come back sooner than the interval found work: its follow-up runs whatever the gate says.
  let followUp = false;

  function schedule(delayMs: number) {
    timer = setTimeout(() => {
      timer = null;
      void poll();
    }, delayMs);
    timer.unref?.();
  }

  async function poll() {
    if (gate && !followUp && !gate.due() && Date.now() - lastPassAt < SAFETY_PASS_MS) {
      schedule(failureDelayMs);
      return;
    }
    let nextDelayMs: number;
    running = true;
    lastPassAt = Date.now();
    const startedAt = performance.now();
    try {
      const requestedDelay = await run();
      // Fixed-interval workers skip ticks while busy and resume at the next tick.
      // A queue with a variable cadence supplies its delay from the end of its pass.
      nextDelayMs = requestedDelay ?? (intervalMs - ((performance.now() - startedAt) % intervalMs));
      followUp = requestedDelay !== undefined && requestedDelay < intervalMs;
      failureDelayMs = intervalMs;
    } catch {
      failureDelayMs = Math.min(failureDelayMs * 2, MAX_RECOVERY_DELAY_MS);
      nextDelayMs = failureDelayMs;
      backoffUntil = Date.now() + failureDelayMs;
      followUp = false;
      onError();
    } finally {
      running = false;
    }
    schedule(nextDelayMs);
  }

  // Work seen by the gate while the loop sleeps runs now, unless a pass is running; after a failed pass, as soon as its
  // backoff ends, never sooner (a flag that keeps turning true must not beat #697's cap). A pass that fails again
  // continues that backoff; one that succeeds ends it.
  gate?.onDue(() => {
    if (running || !timer) return;
    clearTimeout(timer);
    schedule(Math.max(0, backoffUntil - Date.now()));
  });
  schedule(initialDelayMs);
}
