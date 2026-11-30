import { AFFAIRE_ANALYSIS_PROGRESS_PATH, type AnalysisProgress } from "@/lib/affaires/analysis-progress-contract";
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
const CACHED_PAGES = 8;

export type ProgressPage = { cursor: string | null; data: AnalysisProgress };
/** The first page, and the page the indicator shows while closed: the first page, or an older page with unread results. */
export type FeedState = { head: ProgressPage | null; shown: ProgressPage | null };
export type Seen = ReadonlyMap<string, number>;
export type ReadProgressPage = (cursor: string | null, signal: AbortSignal) => Promise<ProgressPage>;

export function unreadAffaires(data: AnalysisProgress | undefined, seen: Seen) {
  return data?.affaires.map(({ lines, ...affaire }) => ({
    ...affaire, lines: lines.filter((line) => line.state !== "finished" ||
      line.completionKeys.some((key) => !seen.has(key))),
  })).filter(({ lines }) => lines.length > 0) ?? [];
}

function cadence(data: AnalysisProgress) {
  const lines = data.affaires.flatMap(({ lines }) => lines);
  if (lines.some(({ state }) => state === "reading")) return READING_INTERVAL_MS;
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
  return async (cursor, signal) => {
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
    if (etag) pages.set(key, { etag, page });
    if (pages.size > CACHED_PAGES) pages.delete(pages.keys().next().value!);
    return page;
  };
}

type FeedEnvironment = {
  document: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  window: Pick<Window, "addEventListener" | "removeEventListener">;
  locks: LockManager | undefined;
  Channel: typeof BroadcastChannel | undefined;
};
type Message = { type: "state"; state: FeedState } | { type: "hello" } | { type: "wake"; urgent: boolean };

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
    post({ type: "state", state: next });
  }

  async function poll() {
    if (disposed || !leader || active || !visible()) return;
    clearTimeout(timer);
    const controller = new AbortController();
    active = controller;
    let interval = IDLE_INTERVAL_MS;
    try {
      const head = await read(null, controller.signal);
      // Only look behind the first page when it has nothing to show.
      historyCursor = unreadAffaires(head.data, seen()).length > 0 ? null : historyCursor ?? head.data.nextCursor;
      if (historyCursor && (history?.cursor !== historyCursor || Date.now() >= refreshHistoryAt)) {
        history = await read(historyCursor, controller.signal);
        refreshHistoryAt = Date.now() + WAITING_INTERVAL_MS;
      }
      const shown = historyCursor && history ? history : head;
      failures = 0;
      interval = cadence(head.data);
      publish({ head, shown });
      if (shown !== head && unreadAffaires(shown.data, seen()).length === 0) historyCursor = shown.data.nextCursor;
    } catch {
      failures++;
      interval = retryInterval(failures);
      // One failed read keeps what every tab shows; a repeated failure shows the progress as unavailable.
      if (!controller.signal.aborted && failures > 1) publish({ head: null, shown: null });
    } finally {
      if (active === controller) active = null;
      if (!controller.signal.aborted && leader && visible()) {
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
      void poll();
      return;
    }
    const controller = new AbortController();
    queued = controller;
    env.locks!.request(name, { signal: controller.signal }, () => new Promise<void>((resolve) => {
      queued = null;
      if (disposed || !visible()) return resolve();
      leader = true;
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
        state = data.state;
        onState(data.state);
      } else if (data.type === "hello") {
        if (leader && (state.head || state.shown)) post({ type: "state", state });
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
