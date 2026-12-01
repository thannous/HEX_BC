import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { useState } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UserProvider, type UserProfile } from "@/lib/auth/user-context";

import { useFeatureFlag } from "./useFeatureFlag";

// The flags as one tab reads them, with the real SWR over virtual time: requests counted at the network. Fictional ids.
const TENANT = "00000000-0000-4000-8000-000000000001";
const flags = { enabled: true, failing: false };
const sent: string[] = [];

function Flag({ name }: { name: string }) {
  const { enabled, refresh } = useFeatureFlag(name);
  return <button type="button" onClick={() => void refresh()}>{`${name}:${enabled ? "on" : "off"}`}</button>;
}

function Page() {
  // A screen that mounts again (a navigation of the tab) without leaving the tab.
  const [screenKey, setScreenKey] = useState(0);
  return <>
    <Flag name="TAKEOFF_MODULE_ENABLED" />
    <Flag key={screenKey} name="LABOR_SPLIT_ENABLED" />
    <button type="button" onClick={() => setScreenKey((key) => key + 1)}>naviguer</button>
  </>;
}

function show() {
  const profile = { id: "00000000-0000-4000-8000-000000000002", full_name: "Membre fictif", phone: null, job_title: null,
    work_email: null, role: "admin", ui_mode: "expert", tenant_id: TENANT, tenant_role: "admin" } as unknown as UserProfile;
  render(<SWRConfig value={{ provider: () => new Map() }}>
    <UserProvider initialUserEmail="membre@example.test" initialProfile={profile}><Page /></UserProvider>
  </SWRConfig>);
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  // SWR revalidates a mounted screen's cached flags on the next animation frame.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "requestAnimationFrame"] });
  vi.setSystemTime(new Date("2026-12-01T09:00:00.000Z"));
  Object.assign(flags, { enabled: true, failing: false });
  sent.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    sent.push(url);
    if (flags.failing) return new Response(JSON.stringify({ ok: false, error: { message: "Indisponible." } }), { status: 503 });
    return new Response(JSON.stringify({ ok: true, data: { tenant_id: TENANT, flags: [
      { flag_key: "TAKEOFF_MODULE_ENABLED", enabled: flags.enabled, value: flags.enabled ? "on" : null },
      { flag_key: "LABOR_SPLIT_ENABLED", enabled: true },
    ] } }));
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("useFeatureFlag", () => {
  it("reads the tenant's flags once for every screen of the tab, never on focus, visibility or reconnection", async () => {
    show();
    await advance(100);
    expect(sent).toEqual([`/api/feature-flags?tenant_id=${TENANT}`]);
    expect(screen.getByText("TAKEOFF_MODULE_ENABLED:on")).toBeTruthy();
    for (let minute = 0; minute < 30; minute++) {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("online"));
      await advance(60_000);
    }
    expect(sent).toHaveLength(1);
  });

  it("reads them again for a screen mounted once they are 5 minutes old, not before", async () => {
    show();
    await advance(100);
    await advance(4 * 60_000);
    act(() => screen.getByText("naviguer").click());
    await advance(100);
    expect(sent).toHaveLength(1);
    await advance(60_000);
    flags.enabled = false;
    act(() => screen.getByText("naviguer").click());
    await advance(100);
    expect(sent).toHaveLength(2);
    expect(screen.getByText("TAKEOFF_MODULE_ENABLED:off")).toBeTruthy();
  });

  // From #815: the read is never served from the browser's HTTP cache, and a flag's value is given as the tenant set it.
  it("sends the read uncached and gives the flag's value, none once the tenant cleared it", async () => {
    const profile = { id: "00000000-0000-4000-8000-000000000002", full_name: "Membre fictif", phone: null, job_title: null,
      work_email: null, role: "admin", ui_mode: "expert", tenant_id: TENANT, tenant_role: "admin" } as unknown as UserProfile;
    const { result } = renderHook(() => useFeatureFlag("TAKEOFF_MODULE_ENABLED"), { wrapper: ({ children }) =>
      <SWRConfig value={{ provider: () => new Map() }}>
        <UserProvider initialUserEmail="membre@example.test" initialProfile={profile}>{children}</UserProvider>
      </SWRConfig> });
    await advance(100);
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(`/api/feature-flags?tenant_id=${TENANT}`, { cache: "no-store" });
    expect([result.current.enabled, result.current.value]).toEqual([true, "on"]);
    flags.enabled = false;
    await act(async () => { await result.current.refresh(); });
    expect([result.current.enabled, result.current.value]).toEqual([false, null]);
  });

  it("reads them at once on an explicit refresh, and tries a failed read again only after minutes", async () => {
    show();
    await advance(100);
    flags.enabled = false;
    act(() => screen.getByText("TAKEOFF_MODULE_ENABLED:on").click());
    await advance(100);
    expect(sent).toHaveLength(2);
    expect(screen.getByText("TAKEOFF_MODULE_ENABLED:off")).toBeTruthy();

    flags.failing = true;
    act(() => screen.getByText("TAKEOFF_MODULE_ENABLED:off").click());
    await advance(100);
    expect(sent).toHaveLength(3);
    await advance(4 * 60_000);
    expect(sent).toHaveLength(3);
  });
});
