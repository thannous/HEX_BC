import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TAKEOFF_ACTIVITY_MARKER_PATH, type TakeoffActivityPace } from "@/lib/takeoff/activity-marker";

import { useTakeoffActivityFeed } from "./useTakeoffActivityFeed";

// The screens of one tab share one feed per member and affaire (the affaire's hub keeps its zone mounted while the
// « Métrés » section mounts the activity centre). The marker route is a fake whose answer the test moves; fictional ids.
const TENANT = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const PROJECT = "00000000-0000-4000-8000-000000000003";
const server = { marker: "m1", pace: null as TakeoffActivityPace, checks: [] as number[] };

function Screen({ name }: { name: string }) {
  const state = useTakeoffActivityFeed({ tenantId: TENANT, userId: USER, projectId: PROJECT });
  return <p data-testid={name}>{state ? `${state.marker}:${state.pace ?? "idle"}` : "none"}</p>;
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-12-01T10:00:00.000Z"));
  Object.assign(server, { marker: "m1", pace: null, checks: [] });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    expect(url).toBe(`${TAKEOFF_ACTIVITY_MARKER_PATH}?project_id=${PROJECT}`);
    server.checks.push(Date.now());
    return new Response(JSON.stringify({ ok: true, data: { marker: server.marker, pace: server.pace,
      viewer: { tenantId: TENANT, userId: USER } } }));
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// A screen that starts following the feed of its tab must not take its idle state for the affaire's: a colleague may
// have launched since. It asks for a check, as a return to the tab does (at most every 30 s while nothing runs).
it("checks once when another screen of the tab starts following an idle feed, then follows what it found", async () => {
  const { rerender } = render(<Screen name="zone" />);
  await advance(60_000);
  expect(server.checks).toHaveLength(1);
  Object.assign(server, { marker: "m2", pace: "reading" });
  rerender(<><Screen name="zone" /><Screen name="centre" /></>);
  await advance(500);
  expect(server.checks).toHaveLength(2);
  expect(screen.getByTestId("centre").textContent).toBe("m2:reading");
  expect(screen.getByTestId("zone").textContent).toBe("m2:reading");
  await advance(8_000);
  expect(server.checks).toHaveLength(3);
  // Within 30 s of a check with nothing running, another screen starting to follow checks nothing more.
  server.pace = null;
  await advance(8_000);
  const settled = server.checks.length;
  rerender(<><Screen name="zone" /><Screen name="centre" /><Screen name="card" /></>);
  await advance(10_000);
  expect(server.checks).toHaveLength(settled);
});
