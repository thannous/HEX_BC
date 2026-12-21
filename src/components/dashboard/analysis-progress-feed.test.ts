import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AnalysisProgress, AnalysisProgressLine } from "@/lib/affaires/analysis-progress-contract";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";

import { channels, FakeChannel, FakeLocks } from "@/test/tab-coordination-fakes";

import { createProgressReader, type FeedState, startAnalysisProgressFeed, unreadAffaires } from "./analysis-progress-feed";

// The browser side of the poll over virtual time: which tab reads, when, and with which entity tag.
// The server is a fake that answers 304 to the tag of its current version. Fictional identifiers only.
const TENANT = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const OTHER_USER = "00000000-0000-4000-8000-000000000003";
const SECOND = 1_000, MINUTE = 60 * SECOND;

function line(state: AnalysisProgressLine["state"], id = "ligne-fictive", completionKeys: string[] = []): AnalysisProgressLine {
  return { id, kind: "dossier", state, status: "Statut fictif", detail: null, href: "/dashboard", updatedAt: "2026-11-30T09:00:00.000Z", completionKeys };
}
function progress(lines: AnalysisProgressLine[], nextCursor: string | null = null): AnalysisProgress {
  return { viewer: { tenantId: TENANT, userId: USER }, observedAt: "2026-11-30T09:00:00.000Z", nextCursor,
    affaires: lines.length ? [{ id: "affaire-fictive", name: "Affaire fictive", lines }] : [] };
}

type Sent = { tab: string; cursor: string | null; ifNoneMatch: string | null; status: number; at: number };
const server = {
  pages: new Map<string, AnalysisProgress>(),
  versions: new Map<string, number>(),
  sent: [] as Sent[],
  /** The next reads that fail with a gateway timeout. */
  failing: 0,
  /** How long each read takes. */
  delayMs: 0,
  /** Reads that never settle, unless their caller aborts them. */
  hang: false,
  inFlight: 0,
  maxInFlight: 0,
  set(data: AnalysisProgress, cursor: string | null = null) {
    const key = cursor ?? "";
    this.pages.set(key, data);
    this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
  },
  /** The fetch of one tab, answered with the pages of the tab's own account. */
  fetchFor(tab: string, userId = USER): typeof fetch {
    return async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      const cursor = url.searchParams.get("cursor");
      const key = cursor ?? "";
      const etag = `"${userId}.v${this.versions.get(key)}"`;
      const ifNoneMatch = new Headers(init?.headers).get("if-none-match");
      const failed = this.failing > 0;
      if (failed) this.failing--;
      const status = failed ? 504 : ifNoneMatch === etag ? 304 : 200;
      this.sent.push({ tab, cursor, ifNoneMatch, status, at: Date.now() });
      this.inFlight++;
      this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
      try {
        // As a real fetch, a read the caller aborts rejects at once.
        if (this.delayMs || this.hang) await new Promise<void>((resolve, reject) => {
          const timer = this.hang ? undefined : setTimeout(resolve, this.delayMs);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      } finally {
        this.inFlight--;
      }
      if (status === 504) return new Response("Gateway timeout", { status });
      if (status === 304) return new Response(null, { status, headers: { etag } });
      const data = { ...this.pages.get(key)!, viewer: { tenantId: TENANT, userId } };
      return new Response(JSON.stringify({ ok: true, data }), { status, headers: { etag } });
    };
  },
  reads(tab?: string) {
    return this.sent.filter((request) => !tab || request.tab === tab).length;
  },
};

type Tab = { name: string; document: EventTarget & { visibilityState: DocumentVisibilityState }; window: EventTarget; states: FeedState[]; dispose(): void };
let tabs: Tab[] = [];
let locks: FakeLocks;

function openTab(name: string, { shared = true, seen = new Map<string, number>(), userId = USER } = {}): Tab {
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  const window = new EventTarget();
  const states: FeedState[] = [];
  const feed = startAnalysisProgressFeed({
    tenantId: TENANT, userId, seen: () => seen, onState: (state) => states.push(state),
    read: createProgressReader({ tenantId: TENANT, userId, fetch: server.fetchFor(name, userId) }),
    environment: {
      document: document as unknown as Document, window: window as unknown as Window,
      locks: shared ? locks as unknown as LockManager : undefined, Channel: FakeChannel as unknown as typeof BroadcastChannel,
    },
  });
  const tab = { name, document, window, states, dispose: () => feed.dispose() };
  tabs.push(tab);
  return tab;
}
function setVisibility(tab: Tab, state: DocumentVisibilityState) {
  tab.document.visibilityState = state;
  tab.document.dispatchEvent(new Event("visibilitychange"));
}
const latest = (tab: Tab) => tab.states.at(-1);

beforeEach(() => {
  vi.useFakeTimers();
  server.pages.clear();
  server.versions.clear();
  server.sent.length = 0;
  server.failing = 0;
  server.delayMs = 0;
  server.hang = false;
  server.inFlight = 0;
  server.maxInFlight = 0;
  locks = new FakeLocks();
  server.set(progress([]));
});

afterEach(() => {
  for (const tab of tabs) tab.dispose();
  tabs = [];
  channels.clear();
  vi.useRealTimers();
});

it("garde une reprise consultée jusqu’au remplacement et classe l’ancienne tentative dans l’historique", () => {
  const stopped = { ...line("finished", "stop", ["vu"]), kind: "takeoff" as const };
  const seen = new Map([["vu", 1]]);
  const recovery = { jobId: "job", mode: "automatic" as const, calls: 1, total: 2 };
  const data = progress([{ ...stopped, readings: [{ name: "R+8", state: "failed", label: "Interrompu", recovery }] }]);
  expect(unreadAffaires(data, seen)).toHaveLength(1);
  const resumed = progress([{ ...stopped, readings: [{ name: "R+8", state: "stopped", label: "Relancé", replaced: true }] }]);
  expect(unreadAffaires(resumed, new Map())).toEqual([]);
  expect(unreadAffaires(resumed, seen, true)).toHaveLength(1);
});

it("reads an idle tab every 110 s, conditionally after the first read", async () => {
  openTab("A");
  await vi.advanceTimersByTimeAsync(30 * MINUTE);
  // Reads at 0, 110, ..., 1760 s.
  expect(server.reads()).toBe(17);
  expect(server.sent.slice(1).every(({ ifNoneMatch, status }) => ifNoneMatch === `"${USER}.v1"` && status === 304)).toBe(true);
});

it("reads every 5 s while a piece is read and every 30 s while work waits", async () => {
  server.set(progress([line("reading")]));
  openTab("A");
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(server.reads()).toBe(13);
  server.set(progress([line("waiting")]));
  await vi.advanceTimersByTimeAsync(5 * SECOND);
  server.sent.length = 0;
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(server.reads()).toBe(4);
});

it("suit la file puis le contrôle local chaque seconde avec un seul lecteur pour deux onglets", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  try {
    server.set(progress([{ ...line("waiting"), kind: "takeoff",
      readings: [{ name: "Plan", state: "waiting", label: "En file d’attente" }] }]));
    openTab("A");
    openTab("B");
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(server.reads()).toBe(2);
    server.set(progress([{ ...line("reading"), kind: "takeoff",
      readings: [{ name: "Plan", state: "running", label: "Contrôle indépendant" }] }]));
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    expect(server.reads()).toBe(4);
    expect(server.sent.at(-1)?.status).toBe(304);
    server.set(progress([]));
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(server.reads()).toBe(5);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("shows another member's change at the next read: within 110 s on an idle tab", async () => {
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(SECOND);
  server.set(progress([line("waiting")]));
  await vi.advanceTimersByTimeAsync(108 * SECOND);
  expect(latest(tab)?.head?.data.affaires).toEqual([]);
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(latest(tab)?.head?.data.affaires[0].lines[0].state).toBe("waiting");
});

it("does not read while hidden, and reads at once when visible or focused again", async () => {
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(SECOND);
  setVisibility(tab, "hidden");
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(server.reads()).toBe(1);
  setVisibility(tab, "visible");
  await vi.advanceTimersByTimeAsync(0);
  expect(server.reads()).toBe(2);
  tab.window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(0);
  expect(server.reads()).toBe(3);
});

it("reads at once on the member's own launch gesture, and again when it lands during a read", async () => {
  let release: (() => void) | undefined;
  const fetchA = server.fetchFor("A");
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  const feed = startAnalysisProgressFeed({
    tenantId: TENANT, userId: USER, seen: () => new Map(), onState: () => {},
    read: createProgressReader({ tenantId: TENANT, userId: USER, fetch: async (input, init) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return fetchA(input, init);
    } }),
    environment: { document: document as unknown as Document, window, locks: undefined, Channel: undefined },
  });
  try {
    await vi.advanceTimersByTimeAsync(0);
    release!();
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(server.reads()).toBe(1);
    wakeAnalysisProgress();
    await vi.advanceTimersByTimeAsync(0);
    // The gesture lands while its read waits on the server: that read may predate it, so one more follows.
    wakeAnalysisProgress();
    release!();
    await vi.advanceTimersByTimeAsync(0);
    release!();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.reads()).toBe(3);
  } finally {
    feed.dispose();
  }
});

it("polls once for three tabs, which all show the same state", async () => {
  const [a, b, c] = [openTab("A"), openTab("B"), openTab("C")];
  await vi.advanceTimersByTimeAsync(SECOND);
  server.set(progress([line("reading")]));
  await vi.advanceTimersByTimeAsync(30 * MINUTE);
  expect(server.reads("B") + server.reads("C")).toBe(0);
  expect(server.reads("A")).toBeGreaterThan(300);
  for (const tab of [a, b, c]) expect(latest(tab)?.head?.data.affaires[0].lines[0].state).toBe("reading");
  expect(latest(b)).toEqual(latest(a));
  expect(latest(c)).toEqual(latest(a));
});

it("lets another tab's focus or gesture make the polling tab read at once", async () => {
  const [, b] = [openTab("A"), openTab("B")];
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(server.reads()).toBe(1);
  b.window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(0);
  b.window.dispatchEvent(new Event("mergeone:analysis-progress-wake"));
  await vi.advanceTimersByTimeAsync(0);
  expect(server.sent.map(({ tab }) => tab)).toEqual(["A", "A", "A"]);
});

it("hands the polling over to a visible tab when the polling tab is hidden, and stops when all are hidden", async () => {
  const [a, b] = [openTab("A"), openTab("B")];
  await vi.advanceTimersByTimeAsync(SECOND);
  setVisibility(a, "hidden");
  await vi.advanceTimersByTimeAsync(0);
  expect(server.sent.map(({ tab }) => tab)).toEqual(["A", "B"]);
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(server.reads("A")).toBe(1);
  setVisibility(b, "hidden");
  const before = server.reads();
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(server.reads()).toBe(before);
});

it("polls in each visible tab without Web Locks", async () => {
  openTab("A", { shared: false });
  openTab("B", { shared: false });
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(server.reads("A")).toBe(3);
  expect(server.reads("B")).toBe(3);
});

it("looks behind the first page only when the member has seen all of it", async () => {
  const seen = new Map([["c".repeat(64), Date.now() + MINUTE * 60]]);
  server.set(progress([line("finished", "vue", ["c".repeat(64)])], "page-2"));
  server.set(progress([line("finished", "ancienne", ["d".repeat(64)])]), "page-2");
  const tab = openTab("A", { seen });
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(server.sent.map(({ cursor }) => cursor)).toEqual([null, "page-2"]);
  expect(latest(tab)?.shown?.cursor).toBe("page-2");
  seen.clear();
  tab.window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(0);
  expect(server.sent.map(({ cursor }) => cursor)).toEqual([null, "page-2", null]);
  expect(latest(tab)?.shown?.cursor).toBeNull();
});

it("keeps every tab's last state after one failed read, retries within 30 s, then backs off to the idle cadence", async () => {
  server.set(progress([line("reading")]));
  const [a, b] = [openTab("A"), openTab("B")];
  await vi.advanceTimersByTimeAsync(SECOND);
  const shownBefore = latest(b);
  expect(shownBefore?.head?.data.affaires[0].lines[0].state).toBe("reading");
  const start = Date.now();
  server.failing = 4;
  server.sent.length = 0;
  await vi.advanceTimersByTimeAsync(4 * SECOND);
  // One gateway timeout during a running analysis: both tabs keep showing it.
  expect(server.sent.map(({ status }) => status)).toEqual([504]);
  expect(latest(a)).toEqual(shownBefore);
  expect(latest(b)).toEqual(shownBefore);
  // The failure repeats 30 s later: both tabs show the progress as unavailable, as a failed read did before.
  await vi.advanceTimersByTimeAsync(30 * SECOND);
  expect(server.sent.map(({ status }) => status)).toEqual([504, 504]);
  expect(latest(a)).toEqual({ head: null, shown: null });
  expect(latest(b)).toEqual({ head: null, shown: null });
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  // Retries 30 s, 60 s, then 110 s after each failure, never every 5 s.
  const failed = server.sent.filter(({ status }) => status === 504).map(({ at }) => at - start);
  expect(failed).toEqual([4 * SECOND, 34 * SECOND, 94 * SECOND, 204 * SECOND]);
  // The read after the failures succeeds: the progress is back in both tabs, and so is the reading cadence.
  const recovered = server.sent.find(({ status }) => status !== 504)!;
  expect(recovered.at - start).toBe(314 * SECOND);
  expect(latest(b)?.head?.data.affaires[0].lines[0].state).toBe("reading");
  const after = server.sent.filter(({ at }) => at >= recovered.at).map(({ at }) => at - recovered.at);
  expect(after.slice(0, 3)).toEqual([0, 5 * SECOND, 10 * SECOND]);
});

it("never starts a read while a slow one is in flight", async () => {
  server.set(progress([line("reading")]));
  server.delayMs = 40 * SECOND;
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(10 * SECOND);
  tab.window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(server.maxInFlight).toBe(1);
  // Each read starts 5 s after the previous one ended.
  const starts = server.sent.map(({ at }) => at);
  expect(starts.slice(1).map((at, index) => at - starts[index])).toEqual([45 * SECOND, 45 * SECOND]);
});

it("keeps two accounts signed in to one browser apart: each polls for itself and shows only its own progress", async () => {
  server.set(progress([line("reading")]));
  const first = openTab("A", { userId: USER });
  const second = openTab("B", { userId: OTHER_USER });
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(server.reads("A")).toBeGreaterThan(1);
  expect(server.reads("B")).toBeGreaterThan(1);
  expect(first.states.every(({ head }) => head?.data.viewer.userId === USER)).toBe(true);
  expect(second.states.every(({ head }) => head?.data.viewer.userId === OTHER_USER)).toBe(true);
});

it("never shows a broadcast state that belongs to another account", async () => {
  const [, follower] = [openTab("A"), openTab("B")];
  await vi.advanceTimersByTimeAsync(SECOND);
  const shownBefore = latest(follower);
  const intruder = new FakeChannel(`mergeone:analysis-progress:${TENANT}:${USER}`);
  const foreign = { cursor: null, data: { ...progress([line("reading")]), viewer: { tenantId: TENANT, userId: OTHER_USER } } };
  intruder.postMessage({ type: "state", state: { head: foreign, shown: foreign } });
  await vi.advanceTimersByTimeAsync(0);
  expect(latest(follower)).toEqual(shownBefore);
  intruder.close();
});

const unavailable = (tab: Tab) => tab.states.filter(({ head }) => head === null).length;

it("does not count a read the tab cancelled when hidden: its next real failure keeps the state and retries in 30 s", async () => {
  server.set(progress([line("reading")]));
  server.delayMs = 10 * SECOND;
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(17 * SECOND);
  // Hidden during its second read, at 15 s: the read is aborted.
  setVisibility(tab, "hidden");
  await vi.advanceTimersByTimeAsync(3 * SECOND);
  server.delayMs = 0;
  server.failing = 1;
  const back = Date.now();
  setVisibility(tab, "visible");
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(unavailable(tab)).toBe(0);
  expect(server.sent.filter(({ at }) => at >= back).map(({ status, at }) => `${status}@${(at - back) / SECOND}s`).slice(0, 2))
    .toEqual(["504@0s", "200@30s"]);
});

it("starts the failure count clean when a tab takes the poll back", async () => {
  server.set(progress([line("reading")]));
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(SECOND);
  server.failing = 1;
  await vi.advanceTimersByTimeAsync(5 * SECOND);
  setVisibility(tab, "hidden");
  await vi.advanceTimersByTimeAsync(MINUTE);
  server.failing = 1;
  const back = Date.now();
  setVisibility(tab, "visible");
  await vi.advanceTimersByTimeAsync(MINUTE);
  // Two failures in a row, but not in one stretch of polling: the second one is a first failure again.
  expect(unavailable(tab)).toBe(0);
  expect(server.sent.filter(({ at }) => at >= back).map(({ status, at }) => `${status}@${(at - back) / SECOND}s`).slice(0, 2))
    .toEqual(["504@0s", "200@30s"]);
});

it("gives up on a read that never settles after 60 s and treats it as a failed read", async () => {
  server.set(progress([line("reading")]));
  const [a, b] = [openTab("A"), openTab("B")];
  await vi.advanceTimersByTimeAsync(SECOND);
  server.hang = true;
  const start = Date.now();
  await vi.advanceTimersByTimeAsync(4 * MINUTE);
  // The read at 4 s is given up at 64 s and retried 30 s later; that one at 154 s and retried 60 s later.
  expect(server.sent.filter(({ at }) => at >= start).map(({ at }) => (at - start) / SECOND)).toEqual([4, 94, 214]);
  expect(server.maxInFlight).toBe(1);
  // The first missed deadline keeps the state in every tab; the second shows the progress as unavailable.
  expect(latest(a)).toEqual({ head: null, shown: null });
  expect(latest(b)).toEqual({ head: null, shown: null });
  expect(unavailable(b)).toBe(1);
});

it("hands the first page's tag to the next polling tab, which reads it conditionally", async () => {
  const [a] = [openTab("A"), openTab("B")];
  await vi.advanceTimersByTimeAsync(SECOND);
  setVisibility(a, "hidden");
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(server.sent.map(({ tab, ifNoneMatch, status }) => [tab, ifNoneMatch, status])).toEqual([
    ["A", null, 200],
    ["B", `"${USER}.v1"`, 304],
  ]);
});

it("never blanks the other tabs when the polling tab is hidden during its retry", async () => {
  server.set(progress([line("reading")]));
  const [a, b] = [openTab("A"), openTab("B")];
  await vi.advanceTimersByTimeAsync(SECOND);
  server.failing = 1;
  await vi.advanceTimersByTimeAsync(5 * SECOND);
  // The retry, 30 s after the failure, is slow: the member switches away from A while it runs.
  server.delayMs = 10 * SECOND;
  await vi.advanceTimersByTimeAsync(32 * SECOND);
  setVisibility(a, "hidden");
  await vi.advanceTimersByTimeAsync(MINUTE);
  // The cancelled retry is not a second failure: no tab, the hidden one included, shows the progress as unavailable.
  expect(unavailable(a)).toBe(0);
  expect(unavailable(b)).toBe(0);
  expect(latest(b)?.head?.data.affaires[0].lines[0].state).toBe("reading");
});
