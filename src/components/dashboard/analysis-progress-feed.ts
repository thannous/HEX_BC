import { isLocalRuntimeBuild } from "@/lib/local-runtime";
import type { AnalysisProgress, AnalysisProgressLine } from "@/lib/affaires/analysis-progress-contract";
import { AFFAIRE_ANALYSIS_PROGRESS_PATH, isBriefProgress } from "@/lib/affaires/analysis-progress-path";
import { ANALYSIS_PROGRESS_WAKE_EVENT } from "@/lib/affaires/analysis-progress-wake";

// While a piece or a plan is being read, match the affaire's takeoff activity cadence. Work waiting for a worker
// is read at the waiting cadence. With nothing in progress, another member's new work shows within two minutes,
// and at once when a tab regains focus or visibility or when the member starts an analysis.
export const READING_INTERVAL_MS = 5_000;
export const WAITING_INTERVAL_MS = 30_000;
export const IDLE_INTERVAL_MS = 110_000;
// A failed read is retried within 30 s, as before the shared poller, then less and less often up to the idle cadence:
// a slow or failing database is not read every 5 s.
const retryInterval = (failures: number) => Math.min(WAITING_INTERVAL_MS * 2 ** (failures - 1), IDLE_INTERVAL_MS);
// A read that has not answered after 60 s counts as failed: on the shared database one poll in twenty takes more than
// 31 s and still answers, while the platform gives up on a stuck request only after about 300 s. Without a deadline,
// a request that never settles would hold the lock and freeze the progress in every tab of the browser.
export const READ_DEADLINE_MS = 60_000;
const CACHED_PAGES = 8;

export type ProgressPage = { cursor: string | null; data: AnalysisProgress };
/** The first page, and the page the indicator shows while closed: the first page, or an older page with unread results. */
export type FeedState = { head: ProgressPage | null; shown: ProgressPage | null };
export type Seen = ReadonlyMap<string, number>;
export type ReadProgressPage = ((cursor: string | null, signal: AbortSignal) => Promise<ProgressPage>) & {
  /** The entity tag of the page this reader holds for the cursor. */
  tag?: (cursor: string | null) => string | null;
  /** Holds a page another tab read, with its entity tag, so that this reader can read it conditionally. */
  adopt?: (page: ProgressPage, etag: string) => void;
};

/** Seeing a recoverable failure clears the badge, but does not resolve it. */
export function pastTakeoff(line: AnalysisProgressLine, seen: Seen) {
  return line.kind === "takeoff" && line.state === "finished" && !!line.readings?.length &&
    (line.readings.every(r => r.replaced) || (!line.readings.some(r => r.recovery && r.state === "failed") &&
      line.completionKeys.every(key => seen.has(key))));
}

export function unreadAffaires(data: AnalysisProgress | undefined, seen: Seen, showRecent = false) {
  return data?.affaires.map(({ lines, ...affaire }) => ({
    ...affaire, lines: lines.filter(line => line.state !== "finished" ||
      (line.kind === "takeoff" && line.readings?.length ? showRecent || !pastTakeoff(line, seen)
        : line.completionKeys.some(key => !seen.has(key)))),
  })).filter(({ lines }) => lines.length > 0) ?? [];
}

export function isActiveAnalysis(line: AnalysisProgressLine) {
  return line.state === "reading" || (line.state === "waiting" && isBriefProgress(line));
}

export function progressCadence(data: AnalysisProgress) {
  if (data.controls?.some(item => item.check === "running")) return 2_000;
  const lines = data.affaires.flatMap(({ lines }) => lines);
  // An admitted plan can move from queued to checking before a normal waiting
  // poll. Keep the shared tab leader, conditional reads and hosted cadence.
  if (isLocalRuntimeBuild() && lines.some(line => line.kind === "takeoff" && line.state !== "finished" &&
    line.readings?.some(plan => plan.state === "running" || (plan.state === "waiting" && !plan.reason)))) return 1_000;
  if (lines.some(isActiveAnalysis)) return READING_INTERVAL_MS;
  if (lines.some(line => line.readings?.some(r => r.issue === "unavailable"))) return WAITING_INTERVAL_MS;
  if (lines.some(({ state }) => state === "waiting")) return WAITING_INTERVAL_MS;
  return IDLE_INTERVAL_MS;
}

/**
 * Reads pages of the progress conditionally: the server answers 304 to the entity tag of the page it last sent
 * when none of its rows changed, at the cost of one marker read.
 */
export function createProgressReader({ tenantId, userId, fetch: fetchPage = (input, init) => fetch(input, init) }: {
  tenantId: string; userId: string; fetch?: typeof fetch;
}): ReadProgressPage {
  const pages = new Map<string, { etag: string; page: ProgressPage }>();
  const remember = (key: string, entry: { etag: string; page: ProgressPage }) => {
    pages.delete(key);
    pages.set(key, entry);
    if (pages.size > CACHED_PAGES) pages.delete(pages.keys().next().value!);
  };
  const read = async (cursor: string | null, signal: AbortSignal) => {
    const key = cursor ?? "";
    const cached = pages.get(key);
    const search = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    const response = await fetchPage(AFFAIRE_ANALYSIS_PROGRESS_PATH + search, {
      cache: "no-store", signal, ...cached ? { headers: { "If-None-Match": cached.etag } } : {},
    });
    pages.delete(key);
    if (response.status === 304 && cached) {
      pages.set(key, cached);
      return cached.page;
    }
    if (!response.ok) throw new Error("Analysis progress unavailable");
    const { data } = await response.json() as { data: AnalysisProgress };
    if (data.viewer.tenantId !== tenantId || data.viewer.userId !== userId) throw new Error("Analysis progress scope changed");
    const page = { cursor, data };
    const etag = response.headers.get("etag");
    if (etag) remember(key, { etag, page });
    return page;
  };
  return Object.assign(read, {
    tag: (cursor: string | null) => pages.get(cursor ?? "")?.etag ?? null,
    adopt: (page: ProgressPage, etag: string) => {
      if (page.data.viewer.tenantId === tenantId && page.data.viewer.userId === userId) remember(page.cursor ?? "", { etag, page });
    },
  });
}

type FeedEnvironment = {
  document: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  window: Pick<Window, "addEventListener" | "removeEventListener">;
  locks: LockManager | undefined;
  Channel: typeof BroadcastChannel | undefined;
};
/** A state carries the entity tag of its first page: the next tab to poll reads it conditionally. */
type Message = { type: "state"; state: FeedState; tag: string | null } | { type: "hello" } | { type: "wake"; urgent: boolean };

/**
 * One poller per browser for a member's tenant. The visible tabs queue on a Web Lock: its holder polls and
 * broadcasts each state; the other tabs show it without polling and ask the holder to read at once when they
 * regain focus or visibility, or when the member starts an analysis in them. A hidden tab leaves the queue, so
 * nothing polls while every tab is hidden. Without Web Locks or BroadcastChannel, each visible tab polls itself.
 */
export function startAnalysisProgressFeed({ tenantId, userId, read, seen, onState, environment }: {
  tenantId: string;
  userId: string;
  read: ReadProgressPage;
  /** The completions the member has acknowledged, in any tab. */
  seen: () => Seen;
  onState: (state: FeedState) => void;
  environment?: Partial<FeedEnvironment>;
}) {
  const env: FeedEnvironment = {
    document: globalThis.document,
    window: globalThis.window,
    locks: globalThis.navigator?.locks,
    Channel: globalThis.BroadcastChannel,
    ...environment,
  };
  const name = `mergeone:analysis-progress:${tenantId}:${userId}`;
  const channel = env.locks && env.Channel ? new env.Channel(name) : null;
  let state: FeedState = { head: null, shown: null };
  let leader = false;
  let disposed = false;
  let again = false;
  let active: AbortController | null = null;
  let queued: AbortController | null = null;
  let release: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let historyCursor: string | null = null;
  let history: ProgressPage | null = null;
  let refreshHistoryAt = 0;
  let failures = 0;

  const visible = () => env.document.visibilityState === "visible";
  const ours = (page: ProgressPage | null) => !page || (page.data.viewer.tenantId === tenantId && page.data.viewer.userId === userId);
  const post = (message: Message) => channel?.postMessage(message);

  function publish(next: FeedState) {
    state = next;
    onState(next);
    post({ type: "state", state: next, tag: next.head ? read.tag?.(null) ?? null : null });
  }

  async function poll() {
    if (disposed || !leader || active || !visible()) return;
    clearTimeout(timer);
    const controller = new AbortController();
    active = controller;
    let interval = IDLE_INTERVAL_MS;
    let timedOut = false;
    // Each read has its own deadline; missing it aborts the read like a failure of the server.
    const within = async (cursor: string | null) => {
      const deadline = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, READ_DEADLINE_MS);
      try {
        return await read(cursor, controller.signal);
      } finally {
        clearTimeout(deadline);
      }
    };
    // A read this tab gave up on (hidden, unmounted, the lock handed over) is not a failure.
    const cancelled = () => controller.signal.aborted && !timedOut;
    try {
      const head = await within(null);
      // Only look behind the first page when it has nothing to show.
      historyCursor = unreadAffaires(head.data, seen()).length > 0 ? null : historyCursor ?? head.data.nextCursor;
      if (historyCursor && (history?.cursor !== historyCursor || Date.now() >= refreshHistoryAt)) {
        history = await within(historyCursor);
        refreshHistoryAt = Date.now() + WAITING_INTERVAL_MS;
      }
      const shown = historyCursor && history ? history : head;
      failures = 0;
      interval = progressCadence(head.data);
      publish({ head, shown });
      if (shown !== head && unreadAffaires(shown.data, seen()).length === 0) historyCursor = shown.data.nextCursor;
    } catch {
      if (!cancelled()) {
        failures++;
        interval = retryInterval(failures);
        // One failed read keeps what every tab shows; a repeated failure shows the progress as unavailable.
        if (failures > 1) publish({ head: null, shown: null });
      }
    } finally {
      if (active === controller) active = null;
      if (!cancelled() && leader && visible()) {
        if (again) {
          again = false;
          void poll();
        } else {
          timer = setTimeout(poll, interval);
        }
      }
    }
  }

  /** Reads at once. An urgent wake during a read reads again after it: the read may predate the gesture. */
  function wake(urgent: boolean) {
    if (disposed || !visible()) return;
    if (!leader) {
      post({ type: "wake", urgent });
    } else if (active) {
      again ||= urgent;
    } else {
      void poll();
    }
  }

  function campaign() {
    if (disposed || leader || queued || !visible()) return;
    if (!channel) {
      leader = true;
      failures = 0;
      void poll();
      return;
    }
    const controller = new AbortController();
    queued = controller;
    env.locks!.request(name, { signal: controller.signal }, () => new Promise<void>((resolve) => {
      queued = null;
      if (disposed || !visible()) return resolve();
      leader = true;
      failures = 0;
      release = resolve;
      void poll();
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
        // Another account of this browser never shows here, whatever channel its state came through.
        if (leader || !ours(data.state.head) || !ours(data.state.shown)) return;
        if (data.state.head && data.tag) read.adopt?.(data.state.head, data.tag);
        state = data.state;
        onState(data.state);
      } else if (data.type === "hello") {
        if (leader && (state.head || state.shown)) post({ type: "state", state, tag: state.head ? read.tag?.(null) ?? null : null });
      } else if (leader) {
        wake(data.urgent);
      }
    };
  }

  env.document.addEventListener("visibilitychange", onVisibilityChange);
  env.window.addEventListener("focus", onFocus);
  env.window.addEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, onGesture);
  if (visible()) {
    campaign();
    post({ type: "hello" });
  }

  return {
    /** Reads at once, from whichever tab polls. */
    wake: () => wake(false),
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
