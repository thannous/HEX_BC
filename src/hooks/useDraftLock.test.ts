// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DRAFT_LOCK_ACQUIRE_RETRY_INTERVAL_MS,
  DRAFT_LOCK_HEARTBEAT_INTERVAL_MS,
  DRAFT_LOCK_HEARTBEAT_RETRY_INTERVAL_MS,
  useDraftLock,
} from "@/hooks/useDraftLock";
import type { EstimateDraftLock } from "@/lib/estimates/client-locks";

const mocks = vi.hoisted(() => ({
  acquireDraftLock: vi.fn(),
  renewDraftLock: vi.fn(),
  releaseDraftLock: vi.fn(),
  takeoverDraftLock: vi.fn(),
  isEstimateApiError: vi.fn(),
}));

vi.mock("@/lib/estimates/client-locks", () => ({
  acquireEstimateDraftLock: mocks.acquireDraftLock,
  renewEstimateDraftLock: mocks.renewDraftLock,
  releaseEstimateDraftLock: mocks.releaseDraftLock,
  takeoverEstimateDraftLock: mocks.takeoverDraftLock,
}));
vi.mock("@/lib/estimates/client-errors", () => ({
  isEstimateApiError: mocks.isEstimateApiError,
}));

const HEARTBEAT_INTERVAL_MS = DRAFT_LOCK_HEARTBEAT_INTERVAL_MS;
const ACQUIRE_RETRY_INTERVAL_MS = DRAFT_LOCK_ACQUIRE_RETRY_INTERVAL_MS;

type ApiLikeError = {
  __estimateApiError: true;
  message: string;
  status?: number;
};

function createApiError(message: string, status?: number): ApiLikeError {
  return {
    __estimateApiError: true,
    message,
    ...(status === undefined ? {} : { status }),
  };
}

function createLock(
  overrides: Partial<EstimateDraftLock> = {}
): EstimateDraftLock {
  return {
    versionId: "version-1",
    userId: "user-1",
    holderName: "Alice Martin",
    lockedAt: "2026-07-15T10:00:00.000Z",
    expiresAt: "2026-07-15T10:15:00.000Z",
    isOwnedByCurrentUser: true,
    isOwnedByCurrentSession: true,
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });
  return { promise, resolve, reject };
}

async function flushAsyncWork() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Lease of a draft lock on the server (locks.ts). */
const LEASE_MS = 120 * 1000;
const MINUTE_MS = 60 * 1000;

let documentVisibility: DocumentVisibilityState = "visible";

function setDocumentVisibility(state: DocumentVisibilityState) {
  documentVisibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
}

async function advanceVirtualTime(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Records the virtual time of each call, answering after `answerAfterMs` of virtual time. */
function recordCalls<T>(
  mock: ReturnType<typeof vi.fn>,
  answer: (callIndex: number) => T | Promise<T>,
  answerAfterMs: (callIndex: number) => number = () => 0
) {
  const startedAt: number[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  mock.mockImplementation((_versionId: string, options?: { signal?: AbortSignal }) => {
    const callIndex = startedAt.length;
    startedAt.push(Date.now());
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const delay = answerAfterMs(callIndex);
    const settle = () => {
      inFlight -= 1;
      return answer(callIndex);
    };
    if (delay === Infinity) {
      // A request that never answers, until its fetch is aborted.
      return new Promise<T>((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => {
          inFlight -= 1;
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    }
    if (delay === 0) return Promise.resolve().then(settle);
    return new Promise<T>((resolve, reject) => {
      setTimeout(() => {
        Promise.resolve().then(settle).then(resolve, reject);
      }, delay);
    });
  });
  return {
    startedAt,
    get maxInFlight() {
      return maxInFlight;
    },
  };
}

/** Browser timer throttling of a hidden page: every timer fires on the next whole minute. */
function throttleTimersToOneMinute() {
  const fakeSetTimeout = window.setTimeout.bind(window);
  vi.spyOn(window, "setTimeout").mockImplementation(((
    handler: TimerHandler,
    delay = 0,
    ...args: unknown[]
  ) => {
    const now = Date.now();
    const dueAt = Math.ceil((now + Math.max(delay, 1)) / MINUTE_MS) * MINUTE_MS;
    return fakeSetTimeout(handler, dueAt - now, ...args);
  }) as typeof window.setTimeout);
}

function gapsBetween(times: number[], from: number) {
  const points = [from, ...times];
  return times.map((time, index) => time - points[index]);
}

describe("useDraftLock", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    documentVisibility = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => documentVisibility,
    });
    mocks.isEstimateApiError.mockImplementation(
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "__estimateApiError" in error
    );
    mocks.acquireDraftLock.mockResolvedValue({
      acquired: true,
      lock: createLock(),
    });
    mocks.renewDraftLock.mockResolvedValue({
      renewed: true,
      lock: createLock(),
    });
    mocks.releaseDraftLock.mockResolvedValue({ released: true });
    mocks.takeoverDraftLock.mockResolvedValue({
      acquired: true,
      lock: createLock(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("automatically acquires after the other page releases the lock", async () => {
    vi.useFakeTimers();
    const otherPageLock = createLock({
      isOwnedByCurrentUser: true,
      isOwnedByCurrentSession: false,
    });
    mocks.acquireDraftLock
      .mockResolvedValueOnce({ acquired: false, lock: otherPageLock })
      .mockResolvedValueOnce({ acquired: true, lock: createLock() });

    const { result } = renderHook(() =>
      useDraftLock({
        versionId: "version-1",
        currentUserId: "user-1",
      })
    );

    await flushAsyncWork();
    expect(result.current.isLockedByOther).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACQUIRE_RETRY_INTERVAL_MS);
    });

    expect(mocks.acquireDraftLock).toHaveBeenCalledTimes(2);
    expect(result.current.isOwnedByCurrentUser).toBe(true);
    expect(result.current.isLockedByOther).toBe(false);
  });

  it("does not auto-reacquire after a previously owned page discovers takeover", async () => {
    vi.useFakeTimers();
    const otherPageLock = createLock({
      isOwnedByCurrentUser: true,
      isOwnedByCurrentSession: false,
    });
    mocks.acquireDraftLock
      .mockResolvedValueOnce({ acquired: true, lock: createLock() })
      .mockResolvedValue({ acquired: false, lock: otherPageLock });

    const { result } = renderHook(() =>
      useDraftLock({
        versionId: "version-1",
        currentUserId: "user-1",
      })
    );

    await flushAsyncWork();
    expect(result.current.isOwnedByCurrentUser).toBe(true);

    await act(async () => {
      await result.current.acquire();
    });
    expect(result.current.isLockedByOther).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACQUIRE_RETRY_INTERVAL_MS * 2);
    });

    expect(mocks.acquireDraftLock).toHaveBeenCalledTimes(2);
    expect(result.current.isOwnedByCurrentUser).toBe(false);
  });

  it("renews on heartbeat, reports an error, then reflects ownership loss", async () => {
    vi.useFakeTimers();
    const otherLock = createLock({
      userId: "user-other",
      holderName: "Bob Dupont",
      isOwnedByCurrentUser: false,
    });
    mocks.renewDraftLock
      .mockRejectedValueOnce(createApiError("Renouvellement impossible."))
      .mockRejectedValueOnce(createApiError("Renouvellement impossible."))
      .mockResolvedValueOnce({
        renewed: false,
        lock: otherLock,
      });

    const { result } = renderHook(() =>
      useDraftLock({
        versionId: "version-1",
        currentUserId: "user-1",
      })
    );

    await flushAsyncWork();
    expect(result.current.isOwnedByCurrentUser).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    });

    expect(mocks.renewDraftLock).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBe("Renouvellement impossible.");
    expect(result.current.isOwnedByCurrentUser).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DRAFT_LOCK_HEARTBEAT_RETRY_INTERVAL_MS);
    });

    expect(mocks.renewDraftLock).toHaveBeenCalledTimes(3);
    expect(result.current.lock).toEqual(otherLock);
    expect(result.current.isOwnedByCurrentUser).toBe(false);
    expect(result.current.isLockedByOther).toBe(true);
  });

  it("stays evicted when the heartbeat finds the lock force-released", async () => {
    vi.useFakeTimers();
    mocks.renewDraftLock.mockRejectedValue(
      createApiError("Aucun verrou actif pour cette version.", 404)
    );
    mocks.acquireDraftLock
      .mockResolvedValueOnce({ acquired: true, lock: createLock() })
      .mockResolvedValue({
        acquired: false,
        lock: createLock({
          userId: "user-other",
          holderName: "Bob Dupont",
          isOwnedByCurrentUser: false,
          isOwnedByCurrentSession: false,
        }),
      });

    const { result } = renderHook(() =>
      useDraftLock({
        versionId: "version-1",
        currentUserId: "user-1",
      })
    );

    await flushAsyncWork();
    expect(result.current.isOwnedByCurrentUser).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    });

    expect(result.current.isOwnedByCurrentUser).toBe(false);
    expect(result.current.error).toContain("lecture seule");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACQUIRE_RETRY_INTERVAL_MS);
    });

    expect(mocks.acquireDraftLock).toHaveBeenCalledTimes(1);
    expect(result.current.isLockedByOther).toBe(false);
    expect(result.current.error).toContain("lecture seule");

    // Manual retry first encounters a different holder, then the freed lease.
    await act(async () => { expect(await result.current.acquire()).toBe(false); });
    expect(result.current.isLockedByOther).toBe(true);
    mocks.acquireDraftLock.mockResolvedValueOnce({ acquired: true, lock: createLock() });
    await act(async () => { expect(await result.current.acquire()).toBe(true); });
    expect(result.current.isOwnedByCurrentUser).toBe(true);
    expect(result.current.error).toBeNull();
    expect(mocks.takeoverDraftLock).not.toHaveBeenCalled();
  });

  it("waits for an old A release before reacquiring A after A to B to A", async () => {
    const oldVersionOneRelease = createDeferred<{ released: boolean }>();
    const versionTwoLock = createLock({ versionId: "version-2" });
    let versionOneAcquireCount = 0;
    let versionOneReleaseCount = 0;
    let versionOneServerLockExists = false;

    mocks.acquireDraftLock.mockImplementation(async (versionId: string) => {
      if (versionId === "version-1") {
        versionOneAcquireCount += 1;
        versionOneServerLockExists = true;
        return {
          acquired: true,
          lock: createLock(),
        };
      }

      return {
        acquired: true,
        lock: versionTwoLock,
      };
    });
    mocks.releaseDraftLock.mockImplementation((versionId: string) => {
      if (versionId === "version-1" && versionOneReleaseCount === 0) {
        versionOneReleaseCount += 1;
        return oldVersionOneRelease.promise.then((result) => {
          versionOneServerLockExists = false;
          return result;
        });
      }
      return Promise.resolve({ released: true });
    });

    const { result, rerender } = renderHook(
      ({ versionId }: { versionId: string }) =>
        useDraftLock({
          versionId,
          currentUserId: "user-1",
        }),
      {
        initialProps: { versionId: "version-1" },
      }
    );

    await waitFor(() => {
      expect(result.current.isOwnedByCurrentUser).toBe(true);
    });

    rerender({ versionId: "version-2" });
    await waitFor(() => {
      expect(result.current.lock?.versionId).toBe("version-2");
    });

    rerender({ versionId: "version-1" });
    await flushAsyncWork();

    expect(versionOneAcquireCount).toBe(1);
    expect(versionOneServerLockExists).toBe(true);

    await act(async () => {
      oldVersionOneRelease.resolve({ released: true });
      await oldVersionOneRelease.promise;
    });

    await waitFor(() => {
      expect(versionOneAcquireCount).toBe(2);
      expect(result.current.lock?.versionId).toBe("version-1");
    });

    expect(versionOneServerLockExists).toBe(true);
    expect(mocks.releaseDraftLock).toHaveBeenCalledWith("version-1", {
      keepalive: true,
    });
  });

  it("ignores an old acquisition after a route switch and releases it", async () => {
    const oldAcquisition = createDeferred<{
      acquired: boolean;
      lock: EstimateDraftLock | null;
    }>();
    const versionTwoLock = createLock({ versionId: "version-2" });
    mocks.acquireDraftLock
      .mockReturnValueOnce(oldAcquisition.promise)
      .mockResolvedValueOnce({
        acquired: true,
        lock: versionTwoLock,
      });

    const { result, rerender } = renderHook(
      ({ versionId }: { versionId: string }) =>
        useDraftLock({
          versionId,
          currentUserId: "user-1",
        }),
      {
        initialProps: { versionId: "version-1" },
      }
    );

    expect(mocks.acquireDraftLock).toHaveBeenCalledWith("version-1");
    rerender({ versionId: "version-2" });

    await waitFor(() => {
      expect(result.current.lock?.versionId).toBe("version-2");
    });
    mocks.releaseDraftLock.mockClear();

    await act(async () => {
      oldAcquisition.resolve({
        acquired: true,
        lock: createLock(),
      });
      await oldAcquisition.promise;
    });

    expect(result.current.lock).toEqual(versionTwoLock);
    expect(result.current.isOwnedByCurrentUser).toBe(true);
    expect(mocks.releaseDraftLock).toHaveBeenCalledWith("version-1", {
      keepalive: true,
    });
  });

  it("does not let an old release clear the new route lock", async () => {
    const oldRelease = createDeferred<{ released: boolean }>();
    const versionTwoLock = createLock({ versionId: "version-2" });
    mocks.acquireDraftLock.mockImplementation(async (versionId: string) => ({
      acquired: true,
      lock: versionId === "version-2" ? versionTwoLock : createLock(),
    }));

    const { result, rerender } = renderHook(
      ({ versionId }: { versionId: string }) =>
        useDraftLock({
          versionId,
          currentUserId: "user-1",
        }),
      {
        initialProps: { versionId: "version-1" },
      }
    );

    await waitFor(() => {
      expect(result.current.isOwnedByCurrentUser).toBe(true);
    });
    mocks.releaseDraftLock.mockReturnValueOnce(oldRelease.promise);

    rerender({ versionId: "version-2" });

    await waitFor(() => {
      expect(result.current.lock?.versionId).toBe("version-2");
    });

    await act(async () => {
      oldRelease.resolve({ released: true });
      await oldRelease.promise;
    });

    expect(result.current.lock).toEqual(versionTwoLock);
    expect(result.current.isOwnedByCurrentUser).toBe(true);
    expect(result.current.isLockedByOther).toBe(false);
  });

  it("ignores an old heartbeat after a route switch", async () => {
    vi.useFakeTimers();
    const oldRenewal = createDeferred<{
      renewed: boolean;
      lock: EstimateDraftLock | null;
    }>();
    const versionTwoLock = createLock({ versionId: "version-2" });
    mocks.acquireDraftLock.mockImplementation(async (versionId: string) => ({
      acquired: true,
      lock: versionId === "version-2" ? versionTwoLock : createLock(),
    }));
    mocks.renewDraftLock.mockReturnValueOnce(oldRenewal.promise);

    const { result, rerender } = renderHook(
      ({ versionId }: { versionId: string }) =>
        useDraftLock({
          versionId,
          currentUserId: "user-1",
        }),
      {
        initialProps: { versionId: "version-1" },
      }
    );

    await flushAsyncWork();
    expect(result.current.isOwnedByCurrentUser).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    });
    expect(mocks.renewDraftLock).toHaveBeenCalledWith("version-1", {
      signal: expect.any(AbortSignal),
    });

    rerender({ versionId: "version-2" });
    await flushAsyncWork();
    expect(result.current.lock).toEqual(versionTwoLock);
    mocks.releaseDraftLock.mockClear();

    await act(async () => {
      oldRenewal.resolve({
        renewed: true,
        lock: createLock(),
      });
      await oldRenewal.promise;
    });

    expect(result.current.lock).toEqual(versionTwoLock);
    expect(result.current.isOwnedByCurrentUser).toBe(true);
    expect(mocks.releaseDraftLock).toHaveBeenCalledWith("version-1", {
      keepalive: true,
    });
  });

  it("invalidates a pending acquisition when locking is disabled", async () => {
    const oldAcquisition = createDeferred<{
      acquired: boolean;
      lock: EstimateDraftLock | null;
    }>();
    mocks.acquireDraftLock.mockReturnValueOnce(oldAcquisition.promise);

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useDraftLock({
          versionId: "version-1",
          currentUserId: "user-1",
          enabled,
        }),
      {
        initialProps: { enabled: true },
      }
    );

    rerender({ enabled: false });
    await flushAsyncWork();
    mocks.releaseDraftLock.mockClear();

    await act(async () => {
      oldAcquisition.resolve({
        acquired: true,
        lock: createLock(),
      });
      await oldAcquisition.promise;
    });

    expect(result.current.lock).toBeNull();
    expect(result.current.isOwnedByCurrentUser).toBe(false);
    expect(result.current.isLockedByOther).toBe(false);
    expect(result.current.isAcquiring).toBe(false);
    expect(mocks.releaseDraftLock).toHaveBeenCalledWith("version-1", {
      keepalive: true,
    });
  });

  it("releases an owned lock with keepalive on unmount", async () => {
    const { result, unmount } = renderHook(() =>
      useDraftLock({
        versionId: "version-1",
        currentUserId: "user-1",
      })
    );

    await waitFor(() => {
      expect(result.current.isOwnedByCurrentUser).toBe(true);
    });
    mocks.releaseDraftLock.mockClear();

    unmount();
    await flushAsyncWork();

    expect(mocks.releaseDraftLock).toHaveBeenCalledTimes(1);
    expect(mocks.releaseDraftLock).toHaveBeenCalledWith("version-1", {
      keepalive: true,
    });
  });

  it("releases with keepalive before the document unloads", async () => {
    const { result } = renderHook(() =>
      useDraftLock({
        versionId: "version-1",
        currentUserId: "user-1",
      })
    );

    await waitFor(() => {
      expect(result.current.isOwnedByCurrentUser).toBe(true);
    });
    mocks.releaseDraftLock.mockClear();

    act(() => {
      window.dispatchEvent(new Event("beforeunload"));
    });

    expect(mocks.releaseDraftLock).toHaveBeenCalledTimes(1);
    expect(mocks.releaseDraftLock).toHaveBeenCalledWith("version-1", {
      keepalive: true,
    });
  });

  it("compensates an acquisition that resolves after unmount", async () => {
    const deferred = createDeferred<{
      acquired: boolean;
      lock: EstimateDraftLock | null;
    }>();
    mocks.acquireDraftLock.mockReturnValueOnce(deferred.promise);

    const { unmount } = renderHook(() =>
      useDraftLock({
        versionId: "version-1",
        currentUserId: "user-1",
      })
    );

    expect(mocks.acquireDraftLock).toHaveBeenCalledWith("version-1");
    unmount();
    await flushAsyncWork();
    mocks.releaseDraftLock.mockClear();

    await act(async () => {
      deferred.resolve({
        acquired: true,
        lock: createLock(),
      });
      await deferred.promise;
    });

    expect(mocks.releaseDraftLock).toHaveBeenCalledTimes(1);
    expect(mocks.releaseDraftLock).toHaveBeenCalledWith("version-1", {
      keepalive: true,
    });
  });

  it("keeps a takeover when an earlier lock check refuses late", async () => {
    const pending = createDeferred<{ acquired: boolean; lock: EstimateDraftLock | null }>();
    mocks.acquireDraftLock.mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() =>
      useDraftLock({ versionId: "version-1", currentUserId: "user-1" })
    );
    await act(async () => {
      expect(await result.current.forceUnlockAndAcquire()).toBe(true);
      pending.resolve({ acquired: false, lock: null });
      await pending.promise;
    });
    expect(result.current.isOwnedByCurrentUser).toBe(true);
    expect(result.current.isLockedByOther).toBe(false);
  });

  it.each([
    ["another page of the same user", { isOwnedByCurrentUser: false, isOwnedByCurrentSession: false }],
    ["another user", { userId: "user-other", holderName: "Bob Dupont", isOwnedByCurrentUser: false, isOwnedByCurrentSession: false }],
  ])("never evicts %s by opening or checking again: only the explicit command takes over", async (_, holder) => {
    mocks.takeoverDraftLock.mockClear();
    mocks.acquireDraftLock.mockResolvedValue({ acquired: false, lock: createLock(holder) });
    const { result } = renderHook(() => useDraftLock({ versionId: "version-1", currentUserId: "user-1" }));
    await waitFor(() => expect(result.current.isLockedByOther).toBe(true));
    await act(async () => { expect(await result.current.acquire()).toBe(false); });
    expect(mocks.takeoverDraftLock).not.toHaveBeenCalled();
    expect(result.current.isOwnedByCurrentUser).toBe(false);
  });

  it("takes over the lock atomically", async () => {
    const { result } = renderHook(() =>
      useDraftLock({
        versionId: "version-1",
        currentUserId: "user-1",
      })
    );

    await waitFor(() => {
      expect(result.current.isOwnedByCurrentUser).toBe(true);
    });
    mocks.acquireDraftLock.mockClear();
    mocks.releaseDraftLock.mockClear();
    mocks.takeoverDraftLock.mockClear();

    let acquired = false;
    await act(async () => {
      acquired = await result.current.forceUnlockAndAcquire();
    });

    expect(acquired).toBe(true);
    expect(mocks.takeoverDraftLock).toHaveBeenCalledWith("version-1");
    expect(mocks.releaseDraftLock).not.toHaveBeenCalled();
    expect(mocks.acquireDraftLock).not.toHaveBeenCalled();
    expect(result.current.isForcingUnlock).toBe(false);
    expect(result.current.isOwnedByCurrentUser).toBe(true);
  });

  describe("request cadence", () => {
    const ownLock = () => ({ renewed: true, lock: createLock() });
    const otherHolder = () => ({
      acquired: false,
      lock: createLock({
        userId: "user-other",
        holderName: "Bob Dupont",
        isOwnedByCurrentUser: false,
        isOwnedByCurrentSession: false,
      }),
    });

    async function renderDraftLock() {
      vi.useFakeTimers();
      vi.setSystemTime(0);
      const hook = renderHook(() =>
        useDraftLock({ versionId: "version-1", currentUserId: "user-1" })
      );
      await flushAsyncWork();
      return hook;
    }

    it("renews a visible owner's lease 15 times in ten minutes, once every 40 s", async () => {
      const renewals = recordCalls(mocks.renewDraftLock, ownLock);
      const { result } = await renderDraftLock();
      expect(result.current.isOwnedByCurrentUser).toBe(true);

      await advanceVirtualTime(10 * MINUTE_MS);

      expect(renewals.startedAt).toHaveLength(15);
      expect(new Set(gapsBetween(renewals.startedAt, 0))).toEqual(new Set([40 * 1000]));
      expect(result.current.isOwnedByCurrentUser).toBe(true);
    });

    it("keeps renewing a hidden owner's lease when the browser fires its timers once a minute", async () => {
      const renewals = recordCalls(mocks.renewDraftLock, ownLock);
      const { result } = await renderDraftLock();
      setDocumentVisibility("hidden");
      throttleTimersToOneMinute();

      await advanceVirtualTime(10 * MINUTE_MS);

      expect(renewals.startedAt.length).toBeGreaterThanOrEqual(9);
      expect(Math.max(...gapsBetween(renewals.startedAt, 0))).toBeLessThan(LEASE_MS);
      expect(result.current.isOwnedByCurrentUser).toBe(true);
    });

    it("retries a failed heartbeat at once and keeps the lock", async () => {
      const renewals = recordCalls(mocks.renewDraftLock, (callIndex) => {
        if (callIndex === 0) throw createApiError("Service indisponible.", 503);
        return ownLock();
      });
      const { result } = await renderDraftLock();

      await advanceVirtualTime(100 * 1000);

      expect(renewals.startedAt).toEqual([40 * 1000, 40 * 1000, 80 * 1000]);
      expect(result.current.isOwnedByCurrentUser).toBe(true);
      expect(result.current.error).toBeNull();
    });

    it("starts nine renewals before the lease ends when every one fails after 8 s", async () => {
      const renewals = recordCalls(
        mocks.renewDraftLock,
        () => {
          throw createApiError("Délai de requête dépassé.", 500);
        },
        () => 8 * 1000
      );
      const { result } = await renderDraftLock();

      await advanceVirtualTime(LEASE_MS);

      expect(renewals.startedAt.map((time) => time / 1000)).toEqual([
        40, 48, 58, 68, 78, 88, 98, 108, 118,
      ]);
      expect(renewals.maxInFlight).toBe(1);
      expect(result.current.isOwnedByCurrentUser).toBe(true);
    });

    it("keeps a hidden owner's lease through one failed renewal with timers fired once a minute", async () => {
      const writtenAt: number[] = [0];
      recordCalls(mocks.renewDraftLock, (callIndex) => {
        if (callIndex === 1) throw createApiError("Service indisponible.", 503);
        writtenAt.push(Date.now());
        return ownLock();
      });
      const { result } = await renderDraftLock();
      setDocumentVisibility("hidden");
      throttleTimersToOneMinute();

      await advanceVirtualTime(10 * MINUTE_MS);

      expect(writtenAt.length).toBeGreaterThanOrEqual(9);
      expect(Math.max(...gapsBetween(writtenAt.slice(1), 0))).toBeLessThan(LEASE_MS);
      expect(result.current.isOwnedByCurrentUser).toBe(true);
    });

    it("sends no heartbeat while a slow one is pending and schedules the next from its answer", async () => {
      const renewals = recordCalls(mocks.renewDraftLock, ownLock, (callIndex) =>
        callIndex === 0 ? 19 * 1000 : 0
      );
      const { result } = await renderDraftLock();

      await advanceVirtualTime(50 * 1000);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await advanceVirtualTime(100 * 1000);

      expect(renewals.startedAt).toEqual([40 * 1000, 99 * 1000, 139 * 1000]);
      expect(renewals.maxInFlight).toBe(1);
      expect(result.current.isOwnedByCurrentUser).toBe(true);
    });

    it("aborts a renewal unanswered after 20 s and starts four before the lease ends when every one hangs", async () => {
      const renewals = recordCalls(mocks.renewDraftLock, ownLock, () => Infinity);
      const { result } = await renderDraftLock();

      await advanceVirtualTime(LEASE_MS - 1);

      expect(renewals.startedAt.map((time) => time / 1000)).toEqual([40, 60, 80, 100]);
      expect(renewals.maxInFlight).toBe(1);
      expect(result.current.isOwnedByCurrentUser).toBe(true);
    });

    it("asks a visible page waiting for another holder four times a minute", async () => {
      const attempts = recordCalls(mocks.acquireDraftLock, otherHolder);
      const { result } = await renderDraftLock();
      expect(result.current.isLockedByOther).toBe(true);

      await advanceVirtualTime(10 * MINUTE_MS);

      expect(attempts.startedAt).toHaveLength(1 + 40);
      expect(new Set(gapsBetween(attempts.startedAt.slice(1), 0))).toEqual(new Set([15 * 1000]));
    });

    it("sends nothing from a hidden waiting page and asks once as it becomes visible", async () => {
      const attempts = recordCalls(mocks.acquireDraftLock, otherHolder, (callIndex) =>
        callIndex === 0 ? 0 : 2 * 1000
      );
      await renderDraftLock();
      await advanceVirtualTime(5 * 1000);
      setDocumentVisibility("hidden");
      await advanceVirtualTime(10 * MINUTE_MS);
      expect(attempts.startedAt).toEqual([0]);

      const firstVisibleAt = Date.now();
      await act(async () => {
        setDocumentVisibility("visible");
      });
      await advanceVirtualTime(1000);
      // Hidden again while that attempt is pending: its answer schedules nothing.
      setDocumentVisibility("hidden");
      await advanceVirtualTime(10 * MINUTE_MS);
      expect(attempts.startedAt).toEqual([0, firstVisibleAt]);

      const secondVisibleAt = Date.now();
      await act(async () => {
        setDocumentVisibility("visible");
      });
      expect(attempts.startedAt).toEqual([0, firstVisibleAt, secondVisibleAt]);
    });

    it("takes the lock within 15 s of its release by the holder", async () => {
      // The holder releases just after refusing the first retry: the longest wait there is.
      let releasedAt = Infinity;
      recordCalls(mocks.acquireDraftLock, (callIndex) => {
        if (Date.now() >= releasedAt) return { acquired: true, lock: createLock() };
        if (callIndex === 1) releasedAt = Date.now() + 1;
        return otherHolder();
      });
      const { result } = await renderDraftLock();
      while (releasedAt === Infinity && Date.now() < 10 * MINUTE_MS) {
        await advanceVirtualTime(1000);
      }

      await advanceVirtualTime(releasedAt + 15 * 1000 - Date.now());

      expect(result.current.isOwnedByCurrentUser).toBe(true);
      expect(result.current.isLockedByOther).toBe(false);
    });
  });
});
