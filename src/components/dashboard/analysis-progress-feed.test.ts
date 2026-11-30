import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AnalysisProgress, AnalysisProgressLine } from "@/lib/affaires/analysis-progress-contract";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";

import { createProgressReader, type FeedState, startAnalysisProgressFeed } from "./analysis-progress-feed";

// The browser side of the poll over virtual time: which tab reads, when, and with which entity tag.
// The server is a fake that answers 304 to the tag of its current version. Fictional identifiers only.
const TENANT = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const SECOND = 1_000, MINUTE = 60 * SECOND;

function line(state: AnalysisProgressLine["state"], id = "ligne-fictive", completionKeys: string[] = []): AnalysisProgressLine {
  return { id, kind: "dossier", state, status: "Statut fictif", detail: null, href: "/dashboard", updatedAt: "2026-11-30T09:00:00.000Z", completionKeys };
}
function progress(lines: AnalysisProgressLine[], nextCursor: string | null = null): AnalysisProgress {
  return { viewer: { tenantId: TENANT, userId: USER }, observedAt: "2026-11-30T09:00:00.000Z", nextCursor,
    affaires: lines.length ? [{ id: "affaire-fictive", name: "Affaire fictive", lines }] : [] };
}

type Sent = { tab: string; cursor: string | null; ifNoneMatch: string | null; status: number };
const server = {
  pages: new Map<string, AnalysisProgress>(),
  versions: new Map<string, number>(),
  sent: [] as Sent[],
  set(data: AnalysisProgress, cursor: string | null = null) {
    const key = cursor ?? "";
    this.pages.set(key, data);
    this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
  },
  fetchFor(tab: string): typeof fetch {
    return async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      const cursor = url.searchParams.get("cursor");
      const key = cursor ?? "";
      const etag = `"v${this.versions.get(key)}"`;
      const ifNoneMatch = new Headers(init?.headers).get("if-none-match");
      const status = ifNoneMatch === etag ? 304 : 200;
      this.sent.push({ tab, cursor, ifNoneMatch, status });
      if (status === 304) return new Response(null, { status, headers: { etag } });
      return new Response(JSON.stringify({ ok: true, data: this.pages.get(key) }), { status, headers: { etag } });
    };
  },
  reads(tab?: string) {
    return this.sent.filter((request) => !tab || request.tab === tab).length;
  },
};

/** Web Locks with exclusive grants in request order, granted asynchronously as browsers do. */
class FakeLocks {
  private held = new Set<string>();
  private queue: Array<{ name: string; callback: () => Promise<void>; resolve(): void; reject(error: unknown): void; signal?: AbortSignal }> = [];
  request(name: string, options: { signal?: AbortSignal }, callback: () => Promise<void>) {
    return new Promise<void>((resolve, reject) => {
      const entry = { name, callback, resolve, reject, signal: options.signal };
      options.signal?.addEventListener("abort", () => {
        const index = this.queue.indexOf(entry);
        if (index < 0) return;
        this.queue.splice(index, 1);
        reject(new DOMException("Aborted", "AbortError"));
      });
      this.queue.push(entry);
      void Promise.resolve().then(() => this.grant());
    });
  }
  private grant() {
    for (const entry of [...this.queue]) {
      if (this.held.has(entry.name)) continue;
      this.queue.splice(this.queue.indexOf(entry), 1);
      this.held.add(entry.name);
      void entry.callback().then(() => {
        this.held.delete(entry.name);
        entry.resolve();
        this.grant();
      });
    }
  }
}

const channels = new Set<FakeChannel>();
class FakeChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(private readonly name: string) {
    channels.add(this);
  }
  postMessage(data: unknown) {
    for (const other of channels) {
      if (other === this || other.name !== this.name) continue;
      const copy = structuredClone(data);
      void Promise.resolve().then(() => other.onmessage?.(new MessageEvent("message", { data: copy })));
    }
  }
  close() {
    channels.delete(this);
  }
}

type Tab = { name: string; document: EventTarget & { visibilityState: DocumentVisibilityState }; window: EventTarget; states: FeedState[]; dispose(): void };
let tabs: Tab[] = [];
let locks: FakeLocks;

function openTab(name: string, { shared = true, seen = new Map<string, number>() } = {}): Tab {
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  const window = new EventTarget();
  const states: FeedState[] = [];
  const feed = startAnalysisProgressFeed({
    tenantId: TENANT, userId: USER, seen: () => seen, onState: (state) => states.push(state),
    read: createProgressReader({ tenantId: TENANT, userId: USER, fetch: server.fetchFor(name) }),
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
  locks = new FakeLocks();
  server.set(progress([]));
});

afterEach(() => {
  for (const tab of tabs) tab.dispose();
  tabs = [];
  channels.clear();
  vi.useRealTimers();
});

it("reads an idle tab every 110 s, conditionally after the first read", async () => {
  openTab("A");
  await vi.advanceTimersByTimeAsync(30 * MINUTE);
  // Reads at 0, 110, ..., 1760 s.
  expect(server.reads()).toBe(17);
  expect(server.sent.slice(1).every(({ ifNoneMatch, status }) => ifNoneMatch === '"v1"' && status === 304)).toBe(true);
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
