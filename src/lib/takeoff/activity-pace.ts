import type { TakeoffActivityPace } from "@/lib/takeoff/activity-marker";
import { TAKEOFF_LAUNCH_TRANSIENT_REASONS } from "@/lib/takeoff/launch-request";

/** A launch request as the pace reads it: the shown one, and each open one with the instant it last changed. */
export type TakeoffPaceRequest = {
  id: string; state: string; reason_code: string | null; admitted_at?: string | null; updated_at?: string | null;
};
/** An analysis that can still move by itself (queued, read, or awaiting a programmed retry). */
export type TakeoffPaceJob = {
  status: string; launch_request_id: string | null; processing_strategy: string | null; provider_batch_state: string | null;
  created_at?: string | null; analysis_queued_at?: string | null; started_at?: string | null; next_retry_at?: string | null;
};

const PROVIDER_WAITING = new Set(["submitted", "pending", "running"]);
const TRANSIENT_REASONS = new Set<string>(TAKEOFF_LAUNCH_TRANSIENT_REASONS);
/**
 * A queue that has not moved for this long awaits a Mac that does not claim it (asleep, away): the plan is no longer read
 * every 8 s (request-activity's QUEUE_MOVED_MS, the rule the activity page followed before the marker).
 */
export const TAKEOFF_QUEUE_STALLED_MS = 60_000;

const time = (value: string | null | undefined) => (value ? Date.parse(value) : Number.NaN);

/**
 * How the affaire's takeoff can move by itself, hence how often the screens check its marker:
 * - reading (8 s): a plan is read, or queued in a queue that moved within the last minute;
 * - watching (15 s): what the affaire's zone re-read every 15 s before the marker (it was « live »): the request it shows
 *   evaluated by its Mac, admitted (its plans queued while no Mac claims them, or its closure awaited) or blocked for a
 *   reason that passes by itself; an analysis outside any request that the database still counts as running (queued,
 *   read, or awaiting its retry);
 * - waiting (30 s): any other open request (held on its dossier, its brief or a member, not eligible, not the one shown)
 *   or analysis that can still move: what the activity page alone followed, every 30 s;
 * - null: nothing moves by itself, and nothing is read on a timer.
 * `unrequestedRunning`: the database's own answer for the analyses outside any request
 * (public.takeoff_running_analysis_outside_request), when one awaits a retry; `now`: the server's clock.
 */
export function takeoffActivityPace(input: {
  open: readonly TakeoffPaceRequest[];
  shown: TakeoffPaceRequest | null;
  moving: readonly TakeoffPaceJob[];
  unrequestedRunning: boolean;
  now: number;
}): TakeoffActivityPace {
  const { open, shown, moving, now } = input;
  const providerBatch = (job: TakeoffPaceJob) => job.processing_strategy === "batch" && PROVIDER_WAITING.has(job.provider_batch_state ?? "");
  const moved = (job: TakeoffPaceJob) => {
    const request = job.launch_request_id ? open.find((entry) => entry.id === job.launch_request_id) : undefined;
    const retry = time(job.next_retry_at);
    return Math.max(...[job.created_at, job.analysis_queued_at, job.started_at, request?.admitted_at, request?.updated_at]
      .map(time).filter(Number.isFinite), retry <= now ? retry : Number.NEGATIVE_INFINITY);
  };
  if (moving.some((job) => !providerBatch(job)
    && (job.status === "processing" || (job.status === "pending" && now - moved(job) < TAKEOFF_QUEUE_STALLED_MS)))) {
    return "reading";
  }
  const outsideRequest = input.unrequestedRunning
    || moving.some((job) => job.launch_request_id === null && (job.status === "pending" || job.status === "processing"));
  if (outsideRequest || (shown && (shown.state === "evaluating" || shown.state === "admitted"
    || (shown.state === "blocked" && TRANSIENT_REASONS.has(shown.reason_code ?? ""))))) {
    return "watching";
  }
  return moving.length > 0 || open.length > 0 ? "waiting" : null;
}
