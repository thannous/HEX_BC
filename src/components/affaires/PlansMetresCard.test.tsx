import { act, cleanup, render } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mounted as the app mounts them: the global SWR configuration (a 4 s deduping window).
import { APP_SWR_CONFIG } from "@/app/providers";

import { UserProvider, type UserProfile } from "@/lib/auth/user-context";
import type { AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";
import type { TakeoffActivityCenterJobRow, TakeoffActivityCenterResponse } from "@/lib/takeoff/types";

// The card reads the affaire's analyses on mount, then again only when the affaire's takeoff marker moved and its plans
// are no longer being read, or on a return to the tab after 5 minutes. Fictional identifiers only.
const fetchTakeoffActivityCenter = vi.hoisted(() => vi.fn());
vi.mock("@/lib/takeoff/activity-client", () => ({ fetchTakeoffActivityCenter }));

import { PlansMetresCard } from "./PlansMetresCard";

const PROJECT = "00000000-0000-4000-8000-000000000004";
const PLAN_SET = "00000000-0000-4000-8000-000000000005";
const VIEWER = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const marker = { value: "m1", pace: "reading" as "reading" | "waiting" | null };
const checks: number[] = [];
const plans = { planSetCount: 1, planFileCount: 2, totalSizeBytes: 10, defaultPlanSetId: PLAN_SET, latestJob: null } as unknown as AffaireHubPlansSummaryData;
const page = (): TakeoffActivityCenterResponse => ({
  counters: { technicalJobs: 0, usableJobs: 0, blockingExceptionsJobs: 0 }, jobs: [], analysisCompletions: [],
  analysisCompletionsHasOlder: false, pagination: { limit: 50, offset: 0, total: 0 }, activityMarker: marker.value,
});
const job = (jobId: string, createdAt: string) => ({
  jobId, launchRequestId: null, analysisCompletion: null, estimateVersionId: null, versionLabel: "Sans devis", lotLabel: null,
  planSetLabel: "Plans fictifs", plans: [{ name: "Plan fictif.pdf", pages: [] }], levelLabel: "Détaillé", processingStrategy: "sync",
  providerBatchState: null, providerBatchUpdatedAt: null, statusLabel: "Terminé", statusRaw: "completed", technicalStatusRaw: "completed",
  canCancel: false, canResubmit: false, resume: { action: "none", reason: "not_stopped", availableAt: null }, errorCode: null,
  nextRetryAt: null, itemCount: 1, coveragePercent: null, exceptionCount: 0, confidenceLabel: "Bonne", appliedCount: 0, createdAt,
  carriedOverFrom: null, neverApplied: false, retryCount: 0,
}) as unknown as TakeoffActivityCenterJobRow;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function show(onView = true) {
  const profile = { id: VIEWER.userId, full_name: "Membre fictif", phone: null, job_title: null, work_email: null, role: "admin",
    ui_mode: "expert", tenant_id: VIEWER.tenantId, tenant_role: "engineer" } as unknown as UserProfile;
  const cache = new Map();
  const card = (shown: boolean) => <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => cache }}>
    <UserProvider initialUserEmail="membre@example.test" initialProfile={profile}>
      <PlansMetresCard plans={plans} projectId={PROJECT} onView={shown} />
    </UserProvider>
  </SWRConfig>;
  const view = render(card(onView));
  return { setOnView: (shown: boolean) => view.rerender(card(shown)) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-11-30T09:00:00.000Z"));
  Object.assign(marker, { value: "m1", pace: "reading" });
  checks.length = 0;
  fetchTakeoffActivityCenter.mockReset();
  fetchTakeoffActivityCenter.mockImplementation(async () => page());
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    expect(url).toBe(`/api/takeoff/activity-center/marker?project_id=${PROJECT}`);
    checks.push(Date.now());
    return new Response(JSON.stringify({ ok: true, data: { marker: marker.value, pace: marker.pace, viewer: VIEWER } }));
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("PlansMetresCard", () => {
  // The hub keeps the card mounted while another section is shown: it reads nothing there (on main it read on focus
  // only), and reads once when its section is shown if the affaire's takeoff moved meanwhile.
  it("reads nothing while it is not on view, and once when shown if the marker moved", async () => {
    marker.pace = "waiting";
    const { setOnView } = show(false);
    await advance(1_000);
    const first = fetchTakeoffActivityCenter.mock.calls.length;
    marker.value = "m2";
    await advance(2 * 60_000);
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(first);
    setOnView(true);
    await advance(100);
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(first + 1);
  });

  it("waits while plans are read, reads the analyses once when the run settles, and then nothing more", async () => {
    show();
    await advance(1_000);
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(1);
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledWith(PROJECT, { planSetId: PLAN_SET, limit: 50, offset: 0 });
    // Plans are read and end one after the other: the zone follows them, the card waits.
    for (const value of ["m2", "m3", "m4"]) {
      marker.value = value;
      await advance(8_000);
    }
    expect(checks.length).toBeGreaterThanOrEqual(4);
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(1);
    // The last plan ended: at the next check nothing is read any more, and the card catches up once.
    marker.value = "m5";
    marker.pace = null;
    await advance(8_000);
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(2);
    await advance(30 * 60_000);
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(2);
  });

  it("reads nothing on a return to the tab before 5 minutes, and once after", async () => {
    marker.pace = null;
    show();
    await advance(1_000);
    const comeBack = async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      await advance(1_000);
    };
    await advance(10_000);
    await comeBack();
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(1);
    await advance(5 * 60_000);
    await comeBack();
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(2);
  });

  it("tries a failed read again 30 s later, and only once the tab is shown", async () => {
    marker.pace = null;
    fetchTakeoffActivityCenter.mockImplementation(async () => { throw new Error("réseau"); });
    show();
    await advance(29_000);
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(1);
    await advance(2_000);
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(2);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await advance(2 * 60_000);
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(2);
    visibility.mockRestore();
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(100);
    expect(fetchTakeoffActivityCenter).toHaveBeenCalledTimes(3);
  });

  // The marker of the first page is read before every page: a change made while the later pages are read leaves the
  // card behind the next marker, which reads it again.
  it("keeps the first page's marker when the analyses take several pages", async () => {
    marker.pace = "waiting";
    let pages = 0;
    fetchTakeoffActivityCenter.mockImplementation(async (_project: string, query: { offset: number }) => {
      pages++;
      if (pages === 2) marker.value = "m2";
      return { ...page(), jobs: [job(`job-${query.offset}`, `2026-11-30T08:0${query.offset}:00.000Z`)],
        pagination: { limit: 50, offset: query.offset, total: 2 } };
    });
    show();
    const offsets = () => fetchTakeoffActivityCenter.mock.calls.map(([, query]) => query.offset);
    // The card holds the first page's marker (m1), as the first check found it: nothing to read yet.
    await advance(25_000);
    expect(offsets()).toEqual([0, 1]);
    // The next check finds m2: the card is behind it and reads both pages again.
    await advance(6_000);
    expect(offsets()).toEqual([0, 1, 0, 1]);
  });
});
