import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ANALYSIS_PROGRESS_WAKE_EVENT } from "@/lib/affaires/analysis-progress-wake";
import { TAKEOFF_ACTIVITY_MARKER_PATH, type TakeoffActivityPace } from "@/lib/takeoff/activity-marker";
import { channels, FakeChannel, FakeLocks } from "@/test/tab-coordination-fakes";

import {
  createTakeoffActivityMarkerReader,
  startTakeoffActivityFeed,
  type TakeoffActivityState,
} from "./takeoff-activity-feed";

// The browser side of the takeoff marker over virtual time: which tab checks, when, and what every tab is told.
// The server is a fake whose marker and pace the test moves. Fictional identifiers only.
const TENANT = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const PROJECT = "00000000-0000-4000-8000-000000000003";
const SECOND = 1_000, MINUTE = 60 * SECOND;

type Sent = { tab: string; url: string; status: number; at: number };
const server = {
  marker: "m1" as string | null,
  pace: null as TakeoffActivityPace,
  /** The next checks that fail with a gateway timeout. */
  failing: 0,
  /** Every check answers this status instead (a refusal). */
  status: 200,
  /** Checks that never settle, unless their caller aborts them. */
  hang: false,
  delayMs: 0,
  inFlight: 0,
  maxInFlight: 0,
  sent: [] as Sent[],
  fetchFor(tab: string, userId = USER): typeof fetch {
    return async (input, init) => {
      const failed = this.failing > 0;
      if (failed) this.failing--;
      const status = failed ? 504 : this.status;
      this.sent.push({ tab, url: String(input), status, at: Date.now() });
      this.inFlight++;
      this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
      try {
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
      if (status !== 200) return new Response(JSON.stringify({ ok: false }), { status });
      return new Response(JSON.stringify({ ok: true, data: { marker: this.marker, pace: this.pace, viewer: { tenantId: TENANT, userId } } }));
    };
  },
  checks(tab?: string) {
    return this.sent.filter((request) => !tab || request.tab === tab).length;
  },
};

type Tab = {
  name: string; document: EventTarget & { visibilityState: DocumentVisibilityState }; window: EventTarget;
  states: TakeoffActivityState[]; wake(): void; dispose(): void;
};
let tabs: Tab[] = [];
let locks: FakeLocks;

function openTab(name: string, { shared = true, userId = USER, answeredFor = userId }: { shared?: boolean; userId?: string; answeredFor?: string } = {}): Tab {
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  const window = new EventTarget();
  const states: TakeoffActivityState[] = [];
  const feed = startTakeoffActivityFeed({
    tenantId: TENANT, userId, projectId: PROJECT, onState: (state) => states.push(state),
    read: createTakeoffActivityMarkerReader({ tenantId: TENANT, userId, projectId: PROJECT, fetch: server.fetchFor(name, answeredFor) }),
    environment: {
      document: document as unknown as Document, window: window as unknown as Window,
      locks: shared ? locks as unknown as LockManager : undefined, Channel: FakeChannel as unknown as typeof BroadcastChannel,
    },
  });
  const tab = { name, document, window, states, wake: () => feed.wake(), dispose: () => feed.dispose() };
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
  Object.assign(server, { marker: "m1", pace: null, failing: 0, status: 200, hang: false, delayMs: 0, inFlight: 0, maxInFlight: 0 });
  server.sent.length = 0;
  locks = new FakeLocks();
});

afterEach(() => {
  for (const tab of tabs) tab.dispose();
  tabs = [];
  channels.clear();
  vi.useRealTimers();
});

it("checks the affaire's marker once and never again on a timer when nothing runs", async () => {
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(30 * MINUTE);
  expect(server.sent.map(({ url }) => url)).toEqual([`${TAKEOFF_ACTIVITY_MARKER_PATH}?project_id=${PROJECT}`]);
  expect(latest(tab)).toMatchObject({ marker: "m1", pace: null, failed: false, refused: false });
});

it("checks every 8 s while a plan is read, every 30 s while something is awaited, and stops when all ended", async () => {
  server.pace = "reading";
  openTab("A");
  await vi.advanceTimersByTimeAsync(MINUTE);
  // At 0, 8, ..., 56 s.
  expect(server.checks()).toBe(8);
  server.pace = "waiting";
  await vi.advanceTimersByTimeAsync(8 * SECOND);
  server.sent.length = 0;
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(server.checks()).toBe(4);
  server.pace = null;
  await vi.advanceTimersByTimeAsync(30 * SECOND);
  server.sent.length = 0;
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(server.checks()).toBe(0);
});

it("tells a change of the marker within 8 s while a plan is read", async () => {
  server.pace = "reading";
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(3 * SECOND);
  server.marker = "m2";
  const movedAt = Date.now();
  await vi.advanceTimersByTimeAsync(5 * SECOND);
  expect(latest(tab)?.marker).toBe("m2");
  expect(latest(tab)!.checkedAt! - movedAt).toBeLessThanOrEqual(8 * SECOND);
  // Each check is a new state with its own name, the marker moved or not: a screen follows each once.
  const names = tab.states.map(({ check }) => check);
  expect(new Set(names).size).toBe(names.length);
});

it("checks nothing in a hidden tab, and once when it is shown again", async () => {
  server.pace = "reading";
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(SECOND);
  setVisibility(tab, "hidden");
  server.sent.length = 0;
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(server.checks()).toBe(0);
  server.pace = null;
  setVisibility(tab, "visible");
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(server.checks()).toBe(1);
});

it("checks again on focus only after 30 s when nothing runs, and at once after a member's gesture", async () => {
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(10 * SECOND);
  tab.window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(server.checks()).toBe(1);
  await vi.advanceTimersByTimeAsync(20 * SECOND);
  tab.window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(server.checks()).toBe(2);
  // A launch from this page: its gesture wakes every feed of the tab, whatever the delay.
  server.pace = "reading";
  tab.window.dispatchEvent(new Event(ANALYSIS_PROGRESS_WAKE_EVENT));
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(server.checks()).toBe(3);
  // Now a plan is read: the checks follow it.
  await vi.advanceTimersByTimeAsync(16 * SECOND);
  expect(server.checks()).toBe(5);
});

it("checks once per browser: the other tabs show the holder's states and wake it on focus", async () => {
  server.pace = "waiting";
  const first = openTab("A");
  const second = openTab("B");
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  // At 0, 30, 60, 90 and 120 s, all from the first tab.
  expect(server.checks("A")).toBe(5);
  expect(server.checks("B")).toBe(0);
  expect(latest(second)).toEqual(latest(first));
  server.marker = "m2";
  second.window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(server.checks("A")).toBe(6);
  expect(latest(second)?.marker).toBe("m2");
  // The holder is hidden: the other tab takes over, at the pace it was told, and the hidden tab is told nothing.
  setVisibility(first, "hidden");
  const toldWhileShown = first.states.length;
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(server.checks("A")).toBe(6);
  expect(server.checks("B")).toBe(2);
  expect(first.states).toHaveLength(toldWhileShown);
  // A tab shown again checks nothing behind the holder's back: it asks the holder, which checks once.
  server.sent.length = 0;
  setVisibility(first, "visible");
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(server.sent.map(({ tab }) => tab)).toEqual(["B"]);
  expect(latest(first)?.check).toBe(latest(second)?.check);
});

// A window opened while another holds an idle feed must not take its old state for the affaire's: a colleague may have
// started a plan since. Its opening asks the holder to check, as a return to a tab does (at most every 30 s when idle).
it("checks once when a window opens beside an idle holder, then follows what it found", async () => {
  const first = openTab("A");
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(server.checks()).toBe(1);
  Object.assign(server, { marker: "m2", pace: "reading" });
  const second = openTab("B");
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(server.sent.map(({ tab }) => tab)).toEqual(["A", "A"]);
  expect(latest(second)).toMatchObject({ marker: "m2", pace: "reading" });
  expect(latest(first)?.check).toBe(latest(second)?.check);
  await vi.advanceTimersByTimeAsync(8 * SECOND);
  expect(server.checks()).toBe(3);
  // Within 30 s of a check with nothing running, another window opening checks nothing more.
  server.pace = null;
  await vi.advanceTimersByTimeAsync(8 * SECOND);
  const settled = server.checks();
  openTab("C");
  await vi.advanceTimersByTimeAsync(10 * SECOND);
  expect(server.checks()).toBe(settled);
});

it("keeps each tab checking for itself without Web Locks", async () => {
  server.pace = "waiting";
  openTab("A", { shared: false });
  openTab("B", { shared: false });
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect([server.checks("A"), server.checks("B")]).toEqual([3, 3]);
});

it("counts a failed check as a change, then checks again after 30, 60 and 110 s", async () => {
  server.pace = "reading";
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(SECOND);
  server.failing = 3;
  server.sent.length = 0;
  await vi.advanceTimersByTimeAsync(7 * SECOND);
  expect(latest(tab)).toMatchObject({ failed: true, marker: "m1" });
  const failedAt = server.sent[0]!.at;
  await vi.advanceTimersByTimeAsync(200 * SECOND + 1);
  expect(server.sent.map(({ at, status }) => [(at - failedAt) / SECOND, status])).toEqual([[0, 504], [30, 504], [90, 504], [200, 200]]);
  expect(latest(tab)).toMatchObject({ failed: false, marker: "m1" });
  // Back to the pace of the answer.
  await vi.advanceTimersByTimeAsync(8 * SECOND);
  expect(server.sent).toHaveLength(5);
});

it("gives up a check after 60 s, as a failure, and never checks twice at once", async () => {
  server.pace = "reading";
  server.hang = true;
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(SECOND);
  tab.window.dispatchEvent(new Event("focus"));
  tab.wake();
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(server.checks()).toBe(1);
  await vi.advanceTimersByTimeAsync(58 * SECOND);
  expect(latest(tab)).toMatchObject({ failed: true });
  // The gesture during the check asked for one more check after it.
  expect(server.checks()).toBe(2);
  expect(server.maxInFlight).toBe(1);
});

it("stops on a refusal, telling the screens once", async () => {
  server.pace = "reading";
  const tab = openTab("A");
  await vi.advanceTimersByTimeAsync(SECOND);
  server.status = 403;
  await vi.advanceTimersByTimeAsync(8 * SECOND);
  expect(latest(tab)).toMatchObject({ refused: true });
  const told = tab.states.length;
  server.sent.length = 0;
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(server.checks()).toBe(0);
  expect(tab.states).toHaveLength(told);
});

it("never shows a marker read for another member", async () => {
  const tab = openTab("A", { answeredFor: "00000000-0000-4000-8000-000000000009" });
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(latest(tab)).toMatchObject({ failed: true, marker: null, checkedAt: null });
});
