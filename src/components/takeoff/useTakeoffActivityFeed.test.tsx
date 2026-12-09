import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TAKEOFF_ACTIVITY_MARKER_PATH, type TakeoffActivityPace } from "@/lib/takeoff/activity-marker";

import type { TakeoffActivityState } from "./takeoff-activity-feed";
import { useFollowTakeoffActivity, useTakeoffActivityFeed } from "./useTakeoffActivityFeed";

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

// Review (2026-12-09): a check whose marker cannot vouch is read at most once per its pace's cadence since the key's last
// read; the read put off kept a slower pace's time, was lost when the screen held or the tab was hidden at its time, and
// stayed on the key the screen no longer read.
describe("a read put off for an unvouched check", () => {
  let checks = 0;
  const check = (pace: TakeoffActivityPace): TakeoffActivityState =>
    ({ check: `tab:${++checks}`, marker: null, pace, failed: false, refused: false, checkedAt: Date.now() });
  const refresh = vi.fn();
  function Follower({ state, hold = false, readKey = "zone" }: { state: TakeoffActivityState | null; hold?: boolean; readKey?: string }) {
    useFollowTakeoffActivity({ state, marker: null, refresh, busy: false, hold, readKey });
    return null;
  }
  let visibility: ReturnType<typeof vi.spyOn> | null = null;
  const setVisibility = (state: DocumentVisibilityState) => {
    visibility?.mockRestore();
    visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  };
  beforeEach(() => refresh.mockReset());
  afterEach(() => {
    visibility?.mockRestore();
    visibility = null;
  });

  it("is read at the latest check's cadence from the key's last read", async () => {
    const { rerender } = render(<Follower state={null} />);
    await advance(1_000);
    rerender(<Follower state={check("waiting")} />);
    await advance(4_000);
    // From 5 s the zone's result is awaited: the read is due 15 s after the key's, not 30 s.
    rerender(<Follower state={check("watching")} />);
    await advance(9_999);
    expect(refresh).not.toHaveBeenCalled();
    await advance(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(30_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("is put off again when the screen follows again before its time, and read at once after it", async () => {
    const { rerender } = render(<Follower state={null} />);
    await advance(1_000);
    const first = check("watching");
    rerender(<Follower state={first} />);
    await advance(4_000);
    rerender(<Follower state={first} hold />);
    await advance(5_000);
    rerender(<Follower state={first} />);
    await advance(4_999);
    expect(refresh).not.toHaveBeenCalled();
    await advance(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    // Put off at 20 s until 30 s, the screen holding from then until 40 s.
    await advance(5_000);
    const second = check("watching");
    rerender(<Follower state={second} />);
    rerender(<Follower state={second} hold />);
    await advance(20_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(<Follower state={second} />);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("is read once the tab is shown when its time passed in a hidden tab", async () => {
    const { rerender } = render(<Follower state={null} />);
    await advance(1_000);
    rerender(<Follower state={check("watching")} />);
    setVisibility("hidden");
    await advance(20_000);
    expect(refresh).not.toHaveBeenCalled();
    setVisibility("visible");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("is put off again for the key the screen reads next, from when it started to read it", async () => {
    const { rerender } = render(<Follower state={null} readKey="k1" />);
    await advance(1_000);
    const first = check("watching");
    rerender(<Follower state={first} readKey="k1" />);
    await advance(4_000);
    rerender(<Follower state={first} readKey="k2" />);
    await advance(14_999);
    expect(refresh).not.toHaveBeenCalled();
    await advance(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
