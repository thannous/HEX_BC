import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { useUserContextMock } = vi.hoisted(() => ({
  useUserContextMock: vi.fn(),
}));

vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: useUserContextMock,
}));

import { useFeatureFlag } from "@/hooks/useFeatureFlag";

function createWrapper() {
  const cache = new Map();
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <SWRConfig value={{ provider: () => cache }}>
        {children}
      </SWRConfig>
    );
  };
}

describe("useFeatureFlag", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUserContextMock.mockReturnValue({
      tenantId: "tenant-1",
      profile: null,
      userEmail: "user@example.com",
      tenantName: null,
      setProfile: vi.fn(),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not refetch on window focus, deduplicates remounts, and still honors explicit refresh()", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            tenant_id: "tenant-1",
            flags: [
              { flag_key: "TAKEOFF_MODULE_ENABLED", enabled: true, value: "on" },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const wrapper = createWrapper();
    const { result, unmount } = renderHook(
      () => useFeatureFlag("TAKEOFF_MODULE_ENABLED"),
      { wrapper }
    );

    await waitFor(() => {
      expect(result.current.enabled).toBe(true);
      expect(result.current.value).toBe("on");
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/feature-flags?tenant_id=tenant-1",
      { cache: "no-store" }
    );

    // Window focus must not trigger a redundant feature-flags request.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Remounting within the deduping window reuses the cached flags without refetching.
    unmount();
    const second = renderHook(() => useFeatureFlag("TAKEOFF_MODULE_ENABLED"), {
      wrapper,
    });
    expect(second.result.current.enabled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Explicit refresh() bypasses deduping and revalidates immediately.
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            tenant_id: "tenant-1",
            flags: [
              { flag_key: "TAKEOFF_MODULE_ENABLED", enabled: false, value: null },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    await act(async () => {
      await second.result.current.refresh();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(second.result.current.enabled).toBe(false);
    expect(second.result.current.value).toBeNull();
  });
});
