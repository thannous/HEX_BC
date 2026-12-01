import { act, cleanup, render } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Mounted as the app mounts them: the global SWR configuration (a 4 s deduping window).
import { APP_SWR_CONFIG } from "@/app/providers";
import { TAKEOFF_ACTIVITY_MARKER_PATH, type TakeoffActivityPace } from "@/lib/takeoff/activity-marker";
import {
  fixtureActivityJob, fixtureActivityResponse, fixtureRequest, fixtureUnit,
} from "@/lib/takeoff/request-activity.test-fixtures";

const fetchTakeoffRequestActivity = vi.hoisted(() => vi.fn());
vi.mock("@/lib/takeoff/request-activity-client", () => ({ fetchTakeoffRequestActivity }));

import { useTakeoffRequestActivity } from "./useTakeoffRequestActivity";

// The review page of a plan follows its request through two screens of one key (its plans' navigation and the send of
// its lines): the server is read once per event for that key, whatever the number of screens. Fictional ids.
const TENANT = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const PROJECT = "00000000-0000-4000-8000-000000000003";
const JOB = "00000000-0000-4000-8000-000000000004";
const marker = { value: "m1", pace: "reading" as TakeoffActivityPace };

function ReviewPage() {
  const query = { viewerKey: `${TENANT}:${USER}`, projectId: PROJECT, view: "job" as const, target: JOB, ownRequestOnly: true };
  useTakeoffRequestActivity({ ...query, poll: true });
  useTakeoffRequestActivity({ ...query, poll: false });
  return null;
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-12-01T10:00:00.000Z"));
  Object.assign(marker, { value: "m1", pace: "reading" });
  fetchTakeoffRequestActivity.mockImplementation(async () => ({ ...fixtureActivityResponse(fixtureRequest(null, [])),
    view: "job", observedAt: new Date().toISOString(), activityMarker: marker.value }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    expect(url).toBe(`${TAKEOFF_ACTIVITY_MARKER_PATH}?project_id=${PROJECT}`);
    return new Response(JSON.stringify({ ok: true, data: { marker: marker.value, pace: marker.pace,
      viewer: { tenantId: TENANT, userId: USER } } }));
  }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("reads a key once for a move of the marker and once on a return, whatever the number of its screens", async () => {
  render(<SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}><ReviewPage /></SWRConfig>);
  await advance(100);
  expect(fetchTakeoffRequestActivity).toHaveBeenCalledTimes(1);
  marker.value = "m2";
  await advance(8_500);
  expect(fetchTakeoffRequestActivity).toHaveBeenCalledTimes(2);
  marker.pace = null;
  await advance(6 * 60_000);
  const before = fetchTakeoffRequestActivity.mock.calls.length;
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  await advance(1_000);
  expect(fetchTakeoffRequestActivity.mock.calls.length).toBe(before + 1);
});

// A retry's delay announced by the server ends by the clock alone: the key is read once at its end, not once per screen.
it("reads a key once when a retry's delay ends, whatever the number of its screens", async () => {
  marker.pace = null;
  const due = new Date(Date.now() + 20_000).toISOString();
  // A read takes half a second: the screens' timers both end before its answer comes back.
  fetchTakeoffRequestActivity.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    return { ...fixtureActivityResponse(fixtureRequest(
      [fixtureUnit("a", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
      [fixtureActivityJob("a", { resume: { action: "wait_retry", reason: "retry_delay", availableAt: due } })],
    )), view: "job", observedAt: new Date().toISOString(), activityMarker: marker.value };
  });
  render(<SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}><ReviewPage /></SWRConfig>);
  await advance(20_500);
  expect(fetchTakeoffRequestActivity).toHaveBeenCalledTimes(1);
  await advance(2_000);
  expect(fetchTakeoffRequestActivity).toHaveBeenCalledTimes(2);
});

// While the key's read fails, its two screens still read it once for a move of the marker, not once each.
it("reads a failing key once for a move of the marker, whatever the number of its screens", async () => {
  render(<SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}><ReviewPage /></SWRConfig>);
  await advance(100);
  fetchTakeoffRequestActivity.mockImplementation(async () => { throw new Error("statement timeout"); });
  marker.value = "m2";
  await advance(8_500);
  expect(fetchTakeoffRequestActivity).toHaveBeenCalledTimes(2);
  // The next checks answer the same marker: nothing more until the key's retry, 30 s after the failure.
  await advance(16_000);
  expect(fetchTakeoffRequestActivity).toHaveBeenCalledTimes(2);
  // Another move, before the retry: one read again at the next check.
  marker.value = "m3";
  await advance(8_000);
  expect(fetchTakeoffRequestActivity).toHaveBeenCalledTimes(3);
});
