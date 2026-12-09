import { ANALYSIS_PROGRESS_WAKE_EVENT } from "@/lib/affaires/analysis-progress-wake";
import {
  TAKEOFF_ACTIVITY_MARKER_PATH,
  TAKEOFF_ACTIVITY_READING_MS,
  TAKEOFF_ACTIVITY_WAITING_MS,
  TAKEOFF_ACTIVITY_WATCHING_MS,
  type TakeoffActivityMarkerAnswer,
  type TakeoffActivityPace,
} from "@/lib/takeoff/activity-marker";

/** A failed check is tried again within 30 s, then less and less often: a slow or failing database is not read every 8 s. */
const RETRY_MS = [30_000, 60_000, 110_000];
/**
 * With nothing running, the member's return to the tab checks the marker at most this often: a member who keeps switching
 * windows never costs more than two reads a minute.
 */
export const TAKEOFF_ACTIVITY_IDLE_WAKE_GAP_MS = 30_000;
/** A check that has not answered by then counts as failed, so that a request that never settles never freezes the feed. */
export const TAKEOFF_ACTIVITY_READ_DEADLINE_MS = 60_000;

/**
 * What a check found. `check` names each check, in every tab: a screen compares its own answer's marker with `marker`
 * once per check. A failed check (`failed`) or a marker that cannot vouch for the affaire (`marker` null) counts as a
 * change: the screens read their own answers, which report their own failure (an unvouched one at each check while a
 * plan is read, otherwise at most once per the pace's cadence: useFollowTakeoffActivity). `refused`: the member may not read the
 * affaire (any more); the screens read once to withdraw what they show, and nothing is checked on a timer.
 */
export type TakeoffActivityState = {
  /** Null before the first check. */
  check: string | null;
  marker: string | null;
  pace: TakeoffActivityPace;
  failed: boolean;
  refused: boolean;
  /** When the marker last answered (the browser's clock). */
  checkedAt: number | null;
};

export class TakeoffActivityMarkerError extends Error {
  constructor(readonly status: number) {
    super("Takeoff activity marker unavailable");
  }
}

export type ReadTakeoffActivityMarker = (signal: AbortSignal) => Promise<Pick<TakeoffActivityMarkerAnswer, "marker" | "pace">>;

/** Reads the marker for one member and affaire; an answer read for another member is a failure, never a state. */
export function createTakeoffActivityMarkerReader({ tenantId, userId, projectId, fetch: fetchMarker = (input, init) => fetch(input, init) }: {
  tenantId: string; userId: string; projectId: string; fetch?: typeof fetch;
}): ReadTakeoffActivityMarker {
  return async (signal) => {
    const response = await fetchMarker(`${TAKEOFF_ACTIVITY_MARKER_PATH}?project_id=${encodeURIComponent(projectId)}`,
      { cache: "no-store", signal });
    if (!response.ok) throw new TakeoffActivityMarkerError(response.status);
    const { data } = await response.json() as { data: TakeoffActivityMarkerAnswer };
    if (data.viewer.tenantId !== tenantId || data.viewer.userId !== userId) throw new TakeoffActivityMarkerError(409);
    return { marker: data.marker, pace: data.pace };
  };
}

type FeedEnvironment = {
  document: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  window: Pick<Window, "addEventListener" | "removeEventListener">;
  locks: LockManager | undefined;
  Channel: typeof BroadcastChannel | undefined;
  now: () => number;
};
type Message = { type: "state"; state: TakeoffActivityState } | { type: "hello" } | { type: "wake"; urgent: boolean };

const CADENCE: Record<NonNullable<TakeoffActivityPace>, number> = {
  reading: TAKEOFF_ACTIVITY_READING_MS, watching: TAKEOFF_ACTIVITY_WATCHING_MS, waiting: TAKEOFF_ACTIVITY_WAITING_MS,
};
const cadence = (pace: TakeoffActivityPace) => (pace ? CADENCE[pace] : null);

/**
 * One check of an affaire's takeoff marker at a time per browser, for one member. The visible tabs queue on a Web Lock:
 * its holder checks the marker and broadcasts each state; the others show it and ask the holder to check at once when
 * they regain focus or visibility, or when the member starts or takes on an analysis. While something can move, the
 * holder checks every 8 s (a plan is read), 15 s (what the zone shows is awaited) or 30 s (anything else is awaited); with
 * nothing to move it checks only on
 * those wakes. A hidden tab leaves the queue and ignores the states, so nothing is read while every tab is hidden, and
 * a tab that is shown again checks once. Without Web Locks or BroadcastChannel, each visible tab checks for itself.
 */
export function startTakeoffActivityFeed({ tenantId, userId, projectId, read, onState, environment }: {
  tenantId: string;
  userId: string;
  projectId: string;
  read: ReadTakeoffActivityMarker;
  onState: (state: TakeoffActivityState) => void;
  environment?: Partial<FeedEnvironment>;
}) {
  const env: FeedEnvironment = {
    document: globalThis.document,
    window: globalThis.window,
    locks: globalThis.navigator?.locks,
    Channel: globalThis.BroadcastChannel,
    now: () => Date.now(),
    ...environment,
  };
  const name = `mergeone:takeoff-activity:${tenantId}:${userId}:${projectId}`;
  const channel = env.locks && env.Channel ? new env.Channel(name) : null;
  // Each check is named after this tab and its rank: another tab tells a new check from the state it already holds.
  const tab = Math.random().toString(36).slice(2);
  let checks = 0;
  let state: TakeoffActivityState = { check: null, marker: null, pace: null, failed: false, refused: false, checkedAt: null };
  let leader = false;
  let disposed = false;
  let again = false;
  let active: AbortController | null = null;
  let queued: AbortController | null = null;
  let release: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let lastStart = Number.NEGATIVE_INFINITY;

  const visible = () => env.document.visibilityState === "visible";
  const post = (message: Message) => channel?.postMessage(message);

  function publish(next: Omit<TakeoffActivityState, "check">) {
    checks += 1;
    state = { ...next, check: `${tab}:${checks}` };
    onState(state);
    post({ type: "state", state });
  }

  async function check() {
    if (disposed || !leader || active || !visible()) return;
    clearTimeout(timer);
    const controller = new AbortController();
    active = controller;
    lastStart = env.now();
    let next: number | null = null;
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, TAKEOFF_ACTIVITY_READ_DEADLINE_MS);
    // A check this tab gave up on (hidden, unmounted, the lock handed over) is no failure.
    const cancelled = () => controller.signal.aborted && !timedOut;
    try {
      const answer = await read(controller.signal);
      failures = 0;
      next = cadence(answer.pace);
      publish({ marker: answer.marker, pace: answer.pace, failed: false, refused: false, checkedAt: env.now() });
    } catch (error) {
      if (!cancelled()) {
        const status = error instanceof TakeoffActivityMarkerError ? error.status : 0;
        if (status === 401 || status === 403 || status === 404) {
          publish({ ...state, failed: false, refused: true });
        } else {
          failures++;
          next = RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]!;
          publish({ ...state, failed: true, refused: false });
        }
      }
    } finally {
      clearTimeout(deadline);
      if (active === controller) active = null;
      if (!cancelled() && leader && visible()) {
        if (again) {
          again = false;
          void check();
        } else if (next !== null) {
          timer = setTimeout(check, next);
        }
      }
    }
  }

  /**
   * Checks at once. With nothing running, a return to the tab checks only when the last check is 30 s old; a gesture
   * always checks, and a gesture during a check checks again after it: the check may predate it.
   */
  function wake(urgent: boolean) {
    if (disposed || !visible()) return;
    if (!leader) {
      post({ type: "wake", urgent });
    } else if (active) {
      again ||= urgent;
    } else if (urgent || state.check === null || state.pace !== null || state.failed
      || env.now() - lastStart >= TAKEOFF_ACTIVITY_IDLE_WAKE_GAP_MS) {
      void check();
    }
  }

  /**
   * A tab that takes over follows the last state it saw: it checks at once when it has none, when the last one failed,
   * or when it is due (its pace, or 30 s when nothing runs), and otherwise when it falls due.
   */
  function lead() {
    leader = true;
    failures = 0;
    const pace = cadence(state.pace);
    const elapsed = env.now() - Math.max(state.checkedAt ?? Number.NEGATIVE_INFINITY, lastStart);
    if (state.check === null || state.failed || elapsed >= (pace ?? TAKEOFF_ACTIVITY_IDLE_WAKE_GAP_MS)) void check();
    else if (pace !== null) timer = setTimeout(check, pace - elapsed);
  }

  function campaign() {
    if (disposed || leader || queued || !visible()) return;
    if (!channel) return lead();
    const controller = new AbortController();
    queued = controller;
    env.locks!.request(name, { signal: controller.signal }, () => new Promise<void>((resolve) => {
      queued = null;
      if (disposed || !visible()) return resolve();
      release = resolve;
      lead();
    })).catch(() => {
      if (queued === controller) queued = null;
    });
  }

  function resign() {
    queued?.abort();
    queued = null;
    clearTimeout(timer);
    again = false;
    active?.abort();
    active = null;
    leader = false;
    release?.();
    release = null;
  }

  function onVisibilityChange() {
    if (!visible()) return resign();
    if (leader) return wake(false);
    campaign();
    post({ type: "hello" });
    post({ type: "wake", urgent: false });
  }
  function onFocus() {
    if (visible()) onVisibilityChange();
  }
  function onGesture() {
    wake(true);
  }
  if (channel) {
    channel.onmessage = ({ data }: MessageEvent<Message>) => {
      if (data.type === "state") {
        // A hidden tab reads nothing: it checks once when it is shown again.
        if (leader || !visible() || data.state.check === state.check) return;
        state = data.state;
        onState(state);
      } else if (data.type === "hello") {
        if (leader && state.check !== null) post({ type: "state", state });
      } else if (leader) {
        wake(data.urgent);
      }
    };
  }

  env.document.addEventListener("visibilitychange", onVisibilityChange);
  env.window.addEventListener("focus", onFocus);
  env.window.addEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, onGesture);
  // A window that opens asks the holder to check, as a return to a tab does: the holder's last idle state may predate a
  // plan a colleague started since (at most one check per 30 s while nothing runs).
  if (visible()) {
    campaign();
    post({ type: "hello" });
    post({ type: "wake", urgent: false });
  }

  return {
    /** Checks at once, from whichever tab checks: after a gesture of the member. */
    wake: () => wake(true),
    /**
     * Another screen of this tab starts to follow the feed: as a return to the tab, a check unless nothing runs and the
     * last check is less than 30 s old (the state it would adopt may predate a launch by a colleague).
     */
    joined: () => wake(false),
    dispose() {
      disposed = true;
      resign();
      channel?.close();
      env.document.removeEventListener("visibilitychange", onVisibilityChange);
      env.window.removeEventListener("focus", onFocus);
      env.window.removeEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, onGesture);
    },
  };
}
