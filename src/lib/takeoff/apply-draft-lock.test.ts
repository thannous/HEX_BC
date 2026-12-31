import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const acquireEstimateDraftLockMock = vi.hoisted(() => vi.fn());
const isOrphanedSession = vi.hoisted(() => vi.fn());
const releaseDraftLock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/estimates/draft-lock-session-client", () => ({
  isOrphanedTabEstimateDraftLockSession: isOrphanedSession,
}));
const isEstimateApiErrorMock = vi.hoisted(() => vi.fn());
const renewEstimateDraftLockMock = vi.hoisted(() => vi.fn());

const latestAcquisition = vi.hoisted(() => vi.fn());
vi.mock("@/lib/estimates/client-locks", () => ({
  latestDraftLockAcquisition: latestAcquisition,
  acquireEstimateDraftLock: acquireEstimateDraftLockMock,
  releaseEstimateDraftLock: releaseDraftLock,
  renewEstimateDraftLock: renewEstimateDraftLockMock,
}));

vi.mock("@/lib/estimates/client-errors", () => ({
  isEstimateApiError: isEstimateApiErrorMock,
}));

import { ensureTakeoffApplyDraftLock } from "@/lib/takeoff/apply-draft-lock";

const VERSION_ID = "77777777-7777-4777-8777-777777777777";

describe("ensureTakeoffApplyDraftLock", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    latestAcquisition.mockReturnValue(3);
  });

  it("reuses a lock already owned by the current user", async () => {
    renewEstimateDraftLockMock.mockResolvedValue({
      renewed: true,
      lock: { isOwnedByCurrentUser: true },
    });

    await expect(ensureTakeoffApplyDraftLock(VERSION_ID)).resolves.toEqual({
      acquired: true,
      shouldRelease: false,
      errorMessage: null,
    });
    expect(acquireEstimateDraftLockMock).not.toHaveBeenCalled();
  });

  it("acquires a missing lock and asks the caller to release it", async () => {
    const notFoundError = Object.assign(new Error("Lock absent"), { status: 404 });
    renewEstimateDraftLockMock.mockRejectedValue(notFoundError);
    isEstimateApiErrorMock.mockImplementation((error) => error === notFoundError);
    acquireEstimateDraftLockMock.mockResolvedValue({
      acquired: true,
      lock: { isOwnedByCurrentUser: true },
    });

    await expect(ensureTakeoffApplyDraftLock(VERSION_ID)).resolves.toEqual({
      acquired: true,
      shouldRelease: true,
      errorMessage: null,
      acquireAttempted: true,
      acquisition: 3,
    });
    expect(acquireEstimateDraftLockMock).toHaveBeenCalledWith(VERSION_ID);
  });

  it("handles a departed editor acquiring between a missing renewal and the takeoff acquisition", async () => {
    const missing = Object.assign(new Error("Lock absent"), { status: 404 });
    renewEstimateDraftLockMock.mockRejectedValue(missing);
    isEstimateApiErrorMock.mockImplementation((error) => error === missing);
    const sessionId = "11111111-1111-4111-8111-111111111111";
    acquireEstimateDraftLockMock
      .mockResolvedValueOnce({ acquired: false, lock: { isOwnedByCurrentUser: true, isOwnedByCurrentSession: false, sessionId } })
      .mockResolvedValueOnce({ acquired: false, lock: { isOwnedByCurrentUser: false, holderName: "Membre B" } });
    isOrphanedSession.mockResolvedValue(true);
    releaseDraftLock.mockResolvedValue({ released: true });

    // A live competitor wins the gap after the scoped release. Report that holder and stop.
    await expect(ensureTakeoffApplyDraftLock(VERSION_ID)).resolves.toEqual({
      acquired: false, shouldRelease: false, errorMessage: "La version cible est verrouillée par Membre B.",
      acquireAttempted: true, acquisition: 3, lockedByOther: true,
    });
    expect(releaseDraftLock.mock.calls).toEqual([[VERSION_ID, { sessionId }]]);
    expect(acquireEstimateDraftLockMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the browser's English text out of the message, and shows the one the API wrote", async () => {
    renewEstimateDraftLockMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(ensureTakeoffApplyDraftLock(VERSION_ID)).resolves.toMatchObject({
      acquired: false, errorMessage: "Impossible de vérifier le verrou de brouillon de la version cible.",
    });
    const refused = Object.assign(new Error("Cette version est en lecture seule."), { status: 409 });
    isEstimateApiErrorMock.mockImplementation((error) => error === refused);
    renewEstimateDraftLockMock.mockRejectedValue(refused);
    await expect(ensureTakeoffApplyDraftLock(VERSION_ID)).resolves.toMatchObject({
      acquired: false, errorMessage: "Cette version est en lecture seule.",
    });
    expect(acquireEstimateDraftLockMock).not.toHaveBeenCalled();
  });

  // Review of #499, point 3: an acquisition whose answer was lost may have granted the lease; the caller must know.
  it("asks the caller to release an acquisition whose answer is lost, apart from a lock another member holds", async () => {
    const notFoundError = Object.assign(new Error("Lock absent"), { status: 404 });
    renewEstimateDraftLockMock.mockRejectedValue(notFoundError);
    isEstimateApiErrorMock.mockImplementation((error) => error === notFoundError);
    acquireEstimateDraftLockMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(ensureTakeoffApplyDraftLock(VERSION_ID)).resolves.toEqual({
      acquired: false, shouldRelease: true, errorMessage: "Impossible d'acquérir le verrou de brouillon.",
      acquireAttempted: true, acquisition: 3,
    });
    acquireEstimateDraftLockMock.mockResolvedValue({ acquired: false, lock: { isOwnedByCurrentUser: false, holderName: "Membre B" } });
    await expect(ensureTakeoffApplyDraftLock(VERSION_ID)).resolves.toEqual({
      acquired: false, shouldRelease: false, errorMessage: "La version cible est verrouillée par Membre B.",
      acquireAttempted: true, acquisition: 3, lockedByOther: true,
    });
  });

  describe("when the server never answers", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it("gives up on the acquisition and names it, since it may have taken the lock", async () => {
      const missing = Object.assign(new Error("Lock absent"), { status: 404 });
      renewEstimateDraftLockMock.mockRejectedValue(missing);
      isEstimateApiErrorMock.mockImplementation((error) => error === missing);
      acquireEstimateDraftLockMock.mockReturnValue(new Promise(() => {}));
      const taking = ensureTakeoffApplyDraftLock(VERSION_ID, { timeoutMs: 15_000 });
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(taking).resolves.toMatchObject({
        acquired: false, shouldRelease: true, errorMessage: expect.stringContaining("Le serveur n’a pas répondu à temps"),
        acquireAttempted: true, acquisition: 3,
      });
    });

    it("takes nothing any more when the renewal answers after the limit", async () => {
      const missing = Object.assign(new Error("Lock absent"), { status: 404 });
      isEstimateApiErrorMock.mockImplementation((error) => error === missing);
      let refuse!: (error: Error) => void;
      renewEstimateDraftLockMock.mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }));
      const taking = ensureTakeoffApplyDraftLock(VERSION_ID, { timeoutMs: 15_000 });
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(taking).resolves.toMatchObject({ acquired: false, shouldRelease: false, acquireAttempted: false });
      refuse(missing);
      await vi.advanceTimersByTimeAsync(0);
      expect(acquireEstimateDraftLockMock).not.toHaveBeenCalled();
    });

    it("does not ask a second time when the limit passes while a departed editor's lock is given back", async () => {
      const missing = Object.assign(new Error("Lock absent"), { status: 404 });
      renewEstimateDraftLockMock.mockRejectedValue(missing);
      isEstimateApiErrorMock.mockImplementation((error) => error === missing);
      acquireEstimateDraftLockMock.mockResolvedValue({
        acquired: false, lock: { isOwnedByCurrentUser: true, isOwnedByCurrentSession: false, sessionId: "11111111-1111-4111-8111-111111111111" },
      });
      isOrphanedSession.mockResolvedValue(true);
      let released!: (result: { released: boolean }) => void;
      releaseDraftLock.mockReturnValue(new Promise((resolve) => { released = resolve; }));
      const taking = ensureTakeoffApplyDraftLock(VERSION_ID, { timeoutMs: 15_000 });
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(taking).resolves.toMatchObject({ acquired: false, acquisition: 3 });
      released({ released: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(acquireEstimateDraftLockMock).toHaveBeenCalledTimes(1);
    });

    it("waits as long as the server for a dialog that sets no limit, and would release another screen's lock", async () => {
      renewEstimateDraftLockMock.mockReturnValue(new Promise(() => {}));
      const settled = vi.fn();
      void ensureTakeoffApplyDraftLock(VERSION_ID).then(settled);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(settled).not.toHaveBeenCalled();
    });
  });
});
