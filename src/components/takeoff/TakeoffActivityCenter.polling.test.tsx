import { act, cleanup, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mounted as the app mounts them: the global SWR configuration (a 4 s deduping window).
import { APP_SWR_CONFIG } from "@/app/providers";

import { TAKEOFF_ACTIVITY_MARKER_PATH, type TakeoffActivityPace } from "@/lib/takeoff/activity-marker";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import type { TakeoffRequestActivityResponse } from "@/lib/takeoff/request-activity-contracts";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import {
  FIXTURE_REQUEST, fixtureActivityJob, fixtureActivityResponse, fixtureRequest, fixtureThreePlans, fixtureUnit,
} from "@/lib/takeoff/request-activity.test-fixtures";
import type { TakeoffActivityCenterJobRow, TakeoffActivityCenterResponse } from "@/lib/takeoff/types";

// The real SWR hook: only the transports and the page's neighbours are replaced.
const fetchTakeoffActivityCenter = vi.hoisted(() => vi.fn());
const fetchTakeoffRequestActivity = vi.hoisted(() => vi.fn());
vi.mock("@/lib/takeoff/activity-client", () => ({ fetchTakeoffActivityCenter }));
vi.mock("@/lib/takeoff/client", () => ({
  isTakeoffApiError: () => false,
  cancelTakeoffJob: vi.fn(),
  resubmitTakeoffJob: vi.fn(),
}));
vi.mock("@/lib/takeoff/request-activity-client", () => ({ fetchTakeoffRequestActivity }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ assumeTakeoffLaunchRequestAction: vi.fn(),
  readTakeoffPaymentOptionsAction: vi.fn(async () => undefined) }));
const page = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/affaires/project-1/takeoff",
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(page.search),
}));
vi.mock("@/components/affaires/LaunchMetreDialog", () => ({ LaunchMetreDialog: () => null }));
vi.mock("./TakeoffExceptionsTab", () => ({ default: () => null }));
vi.mock("./TakeoffApplicationHistoryTab", () => ({ default: () => null }));
// The table of items is the real one; only its transport is replaced: it reads on the page's poll signature only.
const fetchItemTable = vi.hoisted(() => vi.fn(async () => ({
  projectId: "project-1", canReview: false, list: null, scope: { kind: "affaire" }, filter: {}, plans: [],
  facets: { states: {}, decisions: {}, families: [], locations: [], plans: [] },
  page: { lines: [], total: 0, offset: 0, limit: 50, focusFound: false }, names: {}, observedAt: "2026-11-21T10:00:00.000Z",
})));
vi.mock("@/lib/takeoff/item-table-client", () => ({ fetchItemTable, fetchFrozenItemSelection: vi.fn(),
  sendItemReviewCommand: vi.fn(), previewItemRemeasure: vi.fn(), sendItemRemeasure: vi.fn(), fetchItemHistory: vi.fn(),
  fetchItemLine: vi.fn() }));

import TakeoffActivityCenter from "./TakeoffActivityCenter";

const EMPTY_LIST: TakeoffActivityCenterResponse = {
  counters: { technicalJobs: 0, usableJobs: 0, blockingExceptionsJobs: 0 }, jobs: [], analysisCompletions: [],
  analysisCompletionsHasOlder: false, pagination: { limit: 20, offset: 0, total: 0 },
};

/**
 * The affaire's takeoff marker as the server answers it (GET /api/takeoff/activity-center/marker), and every check of it:
 * the page reads its own answers again only when it moved.
 */
const marker = { value: "m1" as string | null, pace: "waiting" as TakeoffActivityPace, status: 200 };
const markerChecks: number[] = [];
beforeEach(() => {
  Object.assign(marker, { value: "m1", pace: "waiting", status: 200 });
  markerChecks.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!String(url).startsWith(`${TAKEOFF_ACTIVITY_MARKER_PATH}?project_id=project-1`)) throw new Error(`Unexpected fetch ${url}`);
    markerChecks.push(Date.now());
    return new Response(JSON.stringify(marker.status === 200
      ? { ok: true, data: { marker: marker.value, pace: marker.pace, viewer: { tenantId: "tenant-1", userId: "member-1" } } }
      : { ok: false, error: { code: "FORBIDDEN", message: "Accès refusé." } }), { status: marker.status });
  }));
});

/** An analysis without a request waits for its scheduled retry, then its retry ran: the light read tells both. */
function light(waiting: boolean, signature: string, activityMarker = marker.value): TakeoffRequestActivityResponse {
  return {
    view: "current", observedAt: new Date().toISOString(), live: waiting, signature, activityMarker, current: null, history: [],
    historyHasOlder: false, historyOffset: 0, standalone: { running: 0, waiting: waiting ? 1 : 0 },
    elsewhere: { running: false, waiting: false }, currentIsLatest: false, inFlightJobIds: [],
    reused: { dossierPosition: null, dossier: false, actionKey: null, action: false },
  };
}

/** A row of the list of analyses: a job without a request, running when `technicalStatusRaw` says so. */
function row(jobId: string, technicalStatusRaw: string): TakeoffActivityCenterJobRow {
  const canceled = technicalStatusRaw === "canceled";
  return {
    jobId, launchRequestId: null, analysisCompletion: null, estimateVersionId: null, versionLabel: "Sans devis", lotLabel: null,
    planSetLabel: "Plans du membre 1", plans: [{ name: "Plan du membre 1.pdf", pages: [] }], levelLabel: "Détaillé", processingStrategy: "sync", providerBatchState: null, providerBatchUpdatedAt: null,
    statusLabel: canceled ? "Annulé" : "En traitement", statusRaw: canceled ? "canceled" : "processing", technicalStatusRaw,
    canCancel: false, canResubmit: false,
    resume: { action: "none", reason: "not_stopped", availableAt: null }, errorCode: null, nextRetryAt: null, itemCount: 0,
    coveragePercent: null, exceptionCount: 0, confidenceLabel: "Faible", appliedCount: 0, createdAt: "2026-11-21T09:00:00.000Z",
    carriedOverFrom: null, neverApplied: false, retryCount: 0,
  };
}
/** A page read under the marker the server holds now. */
const emptyList = (): TakeoffActivityCenterResponse => ({ ...EMPTY_LIST, activityMarker: marker.value });
const listOf = (jobs: TakeoffActivityCenterJobRow[]): TakeoffActivityCenterResponse => ({ ...emptyList(), jobs,
  counters: { technicalJobs: jobs.length, usableJobs: 0, blockingExceptionsJobs: 0 }, pagination: { limit: 20, offset: 0, total: jobs.length } });
const JOB = "70000000-0000-4000-8000-000000000001";

const currentReads = () => fetchTakeoffRequestActivity.mock.calls.filter(([, query]) => query.view === "current").length;

describe("TakeoffActivityCenter polling", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  // One poll per page, and a cheap one: the affaire's takeoff marker is checked while something can change by itself
  // (here every 30 s while an analysis waits for its retry) and no more once nothing can; the light read is read again
  // only when the marker moved, the list of analyses and the table of items only when its signature moved.
  it("checks the marker alone, reads the page again on a transition only, and stops when nothing can change", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    let answer = light(true, "waiting");
    fetchTakeoffRequestActivity.mockImplementation(async () => answer);
    fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());

    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(currentReads()).toBe(1);
    expect(markerChecks).toHaveLength(1);
    const listReads = fetchTakeoffActivityCenter.mock.calls.length;
    expect(listReads).toBeGreaterThan(0);
    const tableReads = fetchItemTable.mock.calls.length;
    expect(tableReads).toBe(1);

    // Nothing moved: the marker is checked again 30 s later, and nothing else is read.
    await act(async () => { await vi.advanceTimersByTimeAsync(30_500); });
    expect(markerChecks).toHaveLength(2);
    expect(currentReads()).toBe(1);
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBe(listReads);
    expect(fetchItemTable.mock.calls.length).toBe(tableReads);

    // The retry ran: the marker moved, the light read is read again, its signature moved, the list and the table are
    // read again once, and nothing is checked any more.
    Object.assign(marker, { value: "m2", pace: null });
    answer = light(false, "retried");
    await act(async () => { await vi.advanceTimersByTimeAsync(30_500); });
    expect(markerChecks).toHaveLength(3);
    expect(currentReads()).toBe(2);
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBeGreaterThan(listReads);
    expect(fetchItemTable.mock.calls.length).toBe(tableReads + 1);
    const settled = [markerChecks.length, currentReads(), fetchTakeoffActivityCenter.mock.calls.length];
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
    expect([markerChecks.length, currentReads(), fetchTakeoffActivityCenter.mock.calls.length]).toEqual(settled);
  });

  // While a plan is read the marker is checked every 8 s: a change shows within 10 s. A failed read keeps the last known
  // state and is tried again 30 s later, whatever the marker; the page then follows the marker again.
  it("shows a transition within 10 s while a plan is read, and reads again 30 s after a failed read", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    marker.pace = "reading";
    let fail = false;
    fetchTakeoffRequestActivity.mockImplementation(async () => {
      if (fail) throw new Error("network");
      return { ...light(true, `running-${marker.value}`), standalone: { running: 1, waiting: 0 } };
    });
    fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(currentReads()).toBe(1);
    // Over a minute with nothing moving: seven checks more, no read.
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(markerChecks).toHaveLength(8);
    expect(currentReads()).toBe(1);

    const moved = Date.now();
    marker.value = "m2";
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(currentReads()).toBe(2);
    expect(markerChecks.find((at) => at > moved)! - moved).toBeLessThanOrEqual(8_000);

    fail = true;
    marker.value = "m3";
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(currentReads()).toBe(3);
    fail = false;
    // The failed read is not tried again at each check, but 30 s after it failed.
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(currentReads()).toBe(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(currentReads()).toBe(4);
    marker.value = "m4";
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(currentReads()).toBe(5);
  });

  // The state shown is as recent as the last check that found it current, not as its read.
  it("dates the state shown by the last check that found it current", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    marker.pace = "reading";
    fetchTakeoffRequestActivity.mockImplementation(async () => ({ ...fixtureActivityResponse(fixtureThreePlans()),
      observedAt: new Date().toISOString(), activityMarker: marker.value }));
    fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(16_500); });
    expect(currentReads()).toBe(1);
    const clock = new Intl.DateTimeFormat("fr-FR", { timeStyle: "medium", timeZone: "Europe/Paris" });
    expect(screen.getByTestId("takeoff-request-freshness")).toHaveTextContent(`état de ${clock.format(new Date(markerChecks.at(-1)!))}`);
  });

  // Codex review: an analysis without a request reported to the estimate moves the marker but not the light read's
  // signature (which follows the analyses in flight). The summary and the list follow the marker themselves.
  it("reads the summary and the list again when the marker moves and the light read's signature does not", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    fetchTakeoffRequestActivity.mockImplementation(async () => light(true, "unchanged"));
    let applied = false;
    fetchTakeoffActivityCenter.mockImplementation(async () => listOf([{ ...row(JOB, "completed"), statusLabel: applied ? "Reportée" : "Terminée",
      appliedCount: applied ? 1 : 0 }]));
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const listReads = fetchTakeoffActivityCenter.mock.calls.length;
    applied = true;
    marker.value = "m2";
    await act(async () => { await vi.advanceTimersByTimeAsync(30_500); });
    // The unfiltered list is the summary's own read: one read for both.
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBe(listReads + 1);
    const settled = fetchTakeoffActivityCenter.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBe(settled);
  });

  // The server reuses the gesture it read less than 30 s before when the page sends it back (request-activity-server).
  // The database's clock offers « Prendre en charge » 15 minutes after the request's last change, and the marker moves
  // then: a read for that move must not get the gesture read before it, or later checks find the marker current and the
  // member never sees the button.
  it("shows the gesture the database's clock offers when the marker moves within 30 s of the last read", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    const key = `${FIXTURE_REQUEST}:2:evaluating:`;
    let offered = false;
    fetchTakeoffRequestActivity.mockImplementation(async (_projectId: string, query: { actionSeen?: string | null; actionSeenAt?: string | null }) => {
      const age = Date.now() - Date.parse(query.actionSeenAt ?? "");
      const reused = query.actionSeen === key && age >= 0 && age < 30_000;
      const action = reused ? null : offered
        ? { kind: "take_on" as const, label: "Prendre en charge avec mon forfait", mandateRevision: 2 }
        : { kind: "none" as const, label: null, mandateRevision: 2 };
      return fixtureActivityResponse(fixtureRequest(null, [], { state: "evaluating", action }), {
        live: false, observedAt: new Date().toISOString(), activityMarker: marker.value,
        reused: { dossierPosition: null, dossier: false, actionKey: key, action: reused },
      });
    });
    fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(screen.queryByRole("button", { name: "Prendre en charge avec mon forfait" })).toBeNull();

    // 10 s later the 15 minutes are over: the marker moves, and a check (here the member's gesture elsewhere) finds it.
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    offered = true;
    marker.value = "m2";
    await act(async () => { wakeAnalysisProgress(); await vi.advanceTimersByTimeAsync(100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByRole("button", { name: "Prendre en charge avec mon forfait" })).toBeVisible();
  });

  // The database struggles: the marker answers while the heavier read of the analyses times out. A failed read is tried
  // again after 30, 60 then 110 s, as the zone's and the light read's are, never at each check of the marker meanwhile.
  it("tries a failing summary and list read again after 30, 60 and 110 s, not at each check", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    marker.pace = "reading";
    fetchTakeoffRequestActivity.mockImplementation(async () => light(true, "unchanged"));
    let failing = false;
    fetchTakeoffActivityCenter.mockImplementation(async () => {
      if (failing) throw new Error("statement timeout");
      return emptyList();
    });
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const before = fetchTakeoffActivityCenter.mock.calls.length;
    failing = true;
    marker.value = "m2";
    await act(async () => { await vi.advanceTimersByTimeAsync(8_500); });
    // The check found the move: one read, which fails.
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBe(before + 1);
    // Meanwhile the marker is checked every 8 s; the read is tried again 30 s, then 60 s later.
    await act(async () => { await vi.advanceTimersByTimeAsync(29_000); });
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBe(before + 1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBe(before + 2);
    await act(async () => { await vi.advanceTimersByTimeAsync(58_000); });
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBe(before + 2);
    // The database answers again: the next try reads it, and the page follows the marker again.
    failing = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBe(before + 3);
    expect(markerChecks.length).toBeGreaterThan(10);
  });

  // A colleague reports a finished analysis without a request to the estimate: the light read's signature does not move,
  // the marker does. The overview's history of analyses shows it as the server now does, without a reload.
  // A 30-minute outage of the analyses' read while the marker answers, the member coming back to the tab every minute:
  // one retry chain for the key (30 s, 60 s, then every 110 s: 17 tries in 30 minutes), which a failed read of any origin
  // joins instead of starting another; a return reads at once at most every 5 minutes (5 here). Not one chain per return.
  it("keeps one retry chain for a failing read, whatever starts a read, through a 30-minute outage", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    marker.pace = "reading";
    fetchTakeoffRequestActivity.mockImplementation(async () => light(true, "unchanged"));
    let failing = false;
    fetchTakeoffActivityCenter.mockImplementation(async () => {
      if (failing) throw new Error("statement timeout");
      return emptyList();
    });
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const before = fetchTakeoffActivityCenter.mock.calls.length;
    failing = true;
    marker.value = "m2";
    for (let minute = 0; minute < 30; minute++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    // The read at the move, 17 tries of the chain (30 s, 90 s, then every 110 s), 5 returns: 23, not one chain per return.
    expect(fetchTakeoffActivityCenter.mock.calls.length - before).toBe(1 + 17 + 5);
  });

  // The chain ends with a read that succeeds: a later failure is tried again 30 s after it, not after 110 s.
  it("tries a failure that follows a success again after 30 s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    marker.pace = "reading";
    fetchTakeoffRequestActivity.mockImplementation(async () => light(true, "unchanged"));
    let failing = false;
    let lastReadAt = 0;
    fetchTakeoffActivityCenter.mockImplementation(async () => {
      lastReadAt = Date.now();
      if (failing) throw new Error("statement timeout");
      return emptyList();
    });
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    // A long outage: the chain reaches its 110 s step.
    failing = true;
    marker.value = "m2";
    await act(async () => { await vi.advanceTimersByTimeAsync(8_500 + 30_000 + 60_000 + 1_000); });
    failing = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(110_000); });
    // Recovered: the read succeeded with the new marker. A new failure, at the next move.
    failing = true;
    marker.value = "m3";
    await act(async () => { await vi.advanceTimersByTimeAsync(8_500); });
    const failedAt = fetchTakeoffActivityCenter.mock.calls.length;
    const failedTime = lastReadAt;
    await act(async () => { await vi.advanceTimersByTimeAsync(failedTime + 29_000 - Date.now()); });
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBe(failedAt);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBe(failedAt + 1);
  });

  it("shows an older analysis reported to the estimate when the marker moves", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    let applied = false;
    const label = () => (applied ? "Reportée" : "Terminée");
    fetchTakeoffRequestActivity.mockImplementation(async (_projectId: string, query: { view: string }) => (query.view === "history"
      ? { ...light(false, "unchanged"), view: "history", standaloneHistory: { offset: 0, next: null, jobs: [{ jobId: JOB,
        createdAt: "2026-11-21T09:00:00.000Z", estimateVersionId: null, technicalStatusRaw: applied ? "applied" : "completed",
        statusLabel: label() }] } }
      : light(true, "unchanged")));
    fetchTakeoffActivityCenter.mockImplementation(async () => listOf([{ ...row(JOB, "completed"), statusLabel: label(),
      appliedCount: applied ? 1 : 0 }]));
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null}
          analysisOverview={{ canManageTemplate: false, only: true }} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(screen.getAllByText("Terminée").length).toBeGreaterThan(0);
    applied = true;
    marker.value = "m2";
    await act(async () => { await vi.advanceTimersByTimeAsync(30_500); });
    expect(screen.queryAllByText("Terminée")).toHaveLength(0);
    expect(screen.getAllByText("Reportée").length).toBeGreaterThan(0);
  });

  it("reads a filtered list again when the marker moves, apart from the summary", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    page.search = "status=completed";
    try {
      fetchTakeoffRequestActivity.mockImplementation(async () => light(true, "unchanged"));
      fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
      render(
        <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
          <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
        </SWRConfig>,
      );
      const filtered = () => fetchTakeoffActivityCenter.mock.calls.filter(([, query]) => query?.status === "completed").length;
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(filtered()).toBe(1);
      marker.value = "m2";
      await act(async () => { await vi.advanceTimersByTimeAsync(30_500); });
      expect(filtered()).toBe(2);
    } finally {
      page.search = "";
    }
  });

  // A failed plan may be submitted again once its delay is over: the clock alone, no write. The light read is read again
  // then, as the server announced it, without a check that moved.
  it("reads the light read again when a retry's delay ends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    marker.pace = null;
    const due = new Date(Date.now() + 20_000).toISOString();
    fetchTakeoffRequestActivity.mockImplementation(async () => ({ ...fixtureActivityResponse(fixtureRequest(
      [fixtureUnit("a", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
      [fixtureActivityJob("a", { resume: { action: "wait_retry", reason: "retry_delay", availableAt: due } })],
    )), observedAt: new Date().toISOString(), activityMarker: marker.value }));
    fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(20_500); });
    expect(currentReads()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(currentReads()).toBe(2);
    expect(markerChecks).toHaveLength(1);
  });

  // The requests listed below the current one carry their own retries: the end of one of their delays is read too.
  it("reads the light read again when a retry's delay of an older request ends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    marker.pace = null;
    const due = new Date(Date.now() + 20_000).toISOString();
    const older = { ...fixtureRequest([fixtureUnit("a", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
      [fixtureActivityJob("a", { resume: { action: "wait_retry", reason: "retry_delay", availableAt: due } })]),
    id: "30000000-0000-4000-8000-000000000002" };
    fetchTakeoffRequestActivity.mockImplementation(async () => ({ ...fixtureActivityResponse(fixtureRequest([], []), { history: [older] }),
      observedAt: new Date().toISOString(), activityMarker: marker.value }));
    fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(20_500); });
    expect(currentReads()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(currentReads()).toBe(2);
  });

  // A new answer that pushes the retry later replaces the read planned for the former delay: nothing is read at its end.
  it("reads at the end of the delay the latest answer announces, not at an earlier one it replaced", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    marker.pace = null;
    let due = new Date(Date.now() + 20_000).toISOString();
    fetchTakeoffRequestActivity.mockImplementation(async () => ({ ...fixtureActivityResponse(fixtureRequest(
      [fixtureUnit("a", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
      [fixtureActivityJob("a", { resume: { action: "wait_retry", reason: "retry_delay", availableAt: due } })],
    )), observedAt: new Date().toISOString(), activityMarker: marker.value }));
    fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    // The retry failed again meanwhile: the marker moved, the new answer announces a delay ending in a minute.
    due = new Date(Date.now() + 60_000).toISOString();
    marker.value = "m2";
    await act(async () => { wakeAnalysisProgress(); await vi.advanceTimersByTimeAsync(100); });
    expect(currentReads()).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(50_000); });
    expect(currentReads()).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(currentReads()).toBe(3);
  });

  it("reads the light read when a tab hidden as a retry's delay ended is shown again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    marker.pace = null;
    const due = new Date(Date.now() + 20_000).toISOString();
    fetchTakeoffRequestActivity.mockImplementation(async () => ({ ...fixtureActivityResponse(fixtureRequest(
      [fixtureUnit("a", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
      [fixtureActivityJob("a", { resume: { action: "wait_retry", reason: "retry_delay", availableAt: due } })],
    )), observedAt: new Date().toISOString(), activityMarker: marker.value }));
    fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(currentReads()).toBe(1);
    visibility.mockRestore();
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(currentReads()).toBe(2);
  });

  // What the marker does not cover (the dossier, the flags, the rights on each plan) is read again when the member comes
  // back to the tab after 5 minutes: the light read and the lists, once; a quicker return reads nothing.
  it("reads the page again on a return to the tab after 5 minutes only", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    marker.pace = null;
    fetchTakeoffRequestActivity.mockImplementation(async () => light(false, "settled"));
    fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    const comeBack = async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    };
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    const listReads = fetchTakeoffActivityCenter.mock.calls.length;
    await comeBack();
    expect([currentReads(), fetchTakeoffActivityCenter.mock.calls.length]).toEqual([1, listReads]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    await comeBack();
    // Once each: the light read, and the summary (the unfiltered list is its own read).
    expect(currentReads()).toBe(2);
    expect(fetchTakeoffActivityCenter.mock.calls.length).toBe(listReads + 1);
  });

  it("reads a filtered list and the summary once each on a return to the tab after 5 minutes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    marker.pace = null;
    page.search = "status=completed";
    try {
      fetchTakeoffRequestActivity.mockImplementation(async () => light(false, "settled"));
      fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
      render(
        <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
          <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
        </SWRConfig>,
      );
      const reads = () => {
        const queries = fetchTakeoffActivityCenter.mock.calls.map(([, query]) => query?.status);
        return { filtered: queries.filter((status) => status === "completed").length, summary: queries.filter((status) => status !== "completed").length };
      };
      await act(async () => { await vi.advanceTimersByTimeAsync(6 * 60_000); });
      const before = reads();
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(reads()).toEqual({ filtered: before.filtered + 1, summary: before.summary + 1 });
    } finally {
      page.search = "";
    }
  });

  it("keys the reads by member, so that another member's answer is never served", async () => {
    fetchTakeoffRequestActivity.mockImplementation(async () => light(false, "s"));
    fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
    const cache = new Map();
    const page = (viewerKey: string) => (
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => cache }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey={viewerKey} versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>
    );
    const { rerender } = render(page("tenant-1:member-1"));
    await act(async () => { await Promise.resolve(); });
    rerender(page("tenant-1:member-2"));
    await act(async () => { await Promise.resolve(); });
    expect([...cache.keys()].filter((key) => String(key).includes("takeoff-request-activity") && String(key).includes("current")))
      .toHaveLength(2);
  });

  // Fix round 1, point 1: while another member's answers load, nothing of the first member's is on screen.
  it("never shows a member's answers to the next member while theirs load", async () => {
    fetchTakeoffRequestActivity.mockImplementation(async () => fixtureActivityResponse(fixtureThreePlans()));
    fetchTakeoffActivityCenter.mockImplementation(async () => listOf([row(JOB, "processing")]));
    const page = (viewerKey: string) => (
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey={viewerKey} versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>
    );
    const { rerender } = render(page("tenant-1:member-1"));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getAllByText("Plan A — niveau 1.pdf").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Plan du membre 1.pdf").length).toBeGreaterThan(0);
    // The second member's reads never answer during this test.
    fetchTakeoffRequestActivity.mockImplementation(() => new Promise(() => undefined));
    fetchTakeoffActivityCenter.mockImplementation(() => new Promise(() => undefined));
    rerender(page("tenant-1:member-2"));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText("Plan A — niveau 1.pdf")).toBeNull();
    expect(screen.queryByText("Plan du membre 1.pdf")).toBeNull();
  });

  it("withdraws what was shown when the reads are refused, and reads nothing more", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T09:06:00.000Z"));
    let refused = false;
    const refusal = () => new TakeoffApiError("Accès refusé à cette affaire.", 403, null, "FORBIDDEN");
    fetchTakeoffRequestActivity.mockImplementation(async () => {
      if (refused) throw refusal();
      return { ...fixtureActivityResponse(fixtureThreePlans()), observedAt: new Date().toISOString() };
    });
    fetchTakeoffActivityCenter.mockImplementation(async () => { if (refused) throw refusal(); return emptyList(); });
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(screen.getAllByText("Plan A — niveau 1.pdf").length).toBeGreaterThan(0);
    refused = true;
    marker.status = 403;
    await act(async () => { await vi.advanceTimersByTimeAsync(30_500); });
    expect(screen.queryByText("Plan A — niveau 1.pdf")).toBeNull();
    expect(screen.queryByText(/Dernier état connu/)).toBeNull();
    expect(screen.getByTestId("takeoff-request-refused")).toBeTruthy();
    const settled = [currentReads(), markerChecks.length];
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect([currentReads(), markerChecks.length]).toEqual(settled);
  });

  // Closing round, point 2: a refusal of the light read alone withdraws the summary and the list it had loaded too.
  it("withdraws the summary and the list already loaded when the light read is refused", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T09:06:00.000Z"));
    let refused = false;
    fetchTakeoffRequestActivity.mockImplementation(async () => {
      if (refused) throw new TakeoffApiError("Accès refusé à cette affaire.", 403, null, "FORBIDDEN");
      return { ...fixtureActivityResponse(fixtureThreePlans()), observedAt: new Date().toISOString() };
    });
    // The list and the summary keep answering: only the light read is refused.
    fetchTakeoffActivityCenter.mockImplementation(async () => listOf([row(JOB, "processing")]));
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(screen.getAllByText("Plan du membre 1.pdf").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Plan A — niveau 1.pdf").length).toBeGreaterThan(0);
    refused = true;
    marker.value = "m2";
    await act(async () => { await vi.advanceTimersByTimeAsync(30_500); });
    expect(screen.getByTestId("takeoff-request-refused")).toBeTruthy();
    expect(screen.queryAllByText("Plan A — niveau 1.pdf")).toHaveLength(0);
    expect(screen.queryAllByText("Plan du membre 1.pdf")).toHaveLength(0);
    expect(screen.queryAllByText("Suivi des analyses")).toHaveLength(0);
  });

  // Fix round 1, point 3: the list shows an analysis running that the light answer no longer sees in flight (another tab
  // stopped it between the two reads): both are read again, once, and the page settles.
  it("reads the list again when its first answer shows in flight an analysis the light answer does not", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    // Its first answer shows it running; once stopped, every later read shows it canceled.
    let listed = 0;
    fetchTakeoffActivityCenter.mockImplementation(async () => listOf([row(JOB, listed++ === 0 ? "processing" : "canceled")]));
    fetchTakeoffRequestActivity.mockImplementation(async () => light(false, "stopped"));
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    const listReads = () => fetchTakeoffActivityCenter.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    // The light answer has nothing in flight and no interval: the list is read again because of the difference alone.
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(listReads()).toBeGreaterThanOrEqual(2);
    expect(currentReads()).toBeGreaterThanOrEqual(2);
    // Closing round, point 6: the member sees the analysis stopped, not running.
    const statuses = () => [...document.querySelectorAll(".status-badge")].map((badge) => badge.textContent);
    expect(statuses()).toContain("Arrêté");
    expect(statuses()).not.toContain("En lecture");
    const settled = [listReads(), currentReads()];
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect([listReads(), currentReads()]).toEqual(settled);
  });

  it("tries a failed read again in a tab hidden meanwhile only once it is shown", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    fetchTakeoffActivityCenter.mockImplementation(async () => emptyList());
    fetchTakeoffRequestActivity.mockImplementation(async () => { throw new TakeoffApiError("Indisponible.", 503, null, "INTERNAL_ERROR"); });
    render(
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null} />
      </SWRConfig>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const first = currentReads();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
      expect(currentReads()).toBe(first);
    } finally {
      visibility.mockRestore();
    }
    fetchTakeoffRequestActivity.mockImplementation(async () => light(false, "back"));
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(currentReads()).toBe(first + 1);
    expect(screen.queryByText(/la lecture suivante a échoué/)).toBeNull();
  });
});
