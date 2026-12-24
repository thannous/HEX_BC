// @vitest-environment jsdom
// Every screen of a page shares one lock identity: the release of one would remove the lock another has just taken.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const VERSION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const answer = (init?: RequestInit) =>
  Response.json({ ok: true, data: init?.method === "DELETE" ? { released: true } : { acquired: true, renewed: true } });

describe("draft lock requests of one page", () => {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  const sent = () => fetchMock.mock.calls.map(([url, init]) => [init?.method, url.includes(VERSION_ID) ? "version" : "other"]);

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    fetchMock.mockReset().mockImplementation(async (_url, init) => answer(init));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(["acquire", "renew", "takeover"] as const)("waits for the pending release before it sends %s, on that version only", async (kind) => {
    const locks = await import("@/lib/estimates/client-locks");
    const send = { acquire: locks.acquireEstimateDraftLock, renew: locks.renewEstimateDraftLock, takeover: locks.takeoverEstimateDraftLock }[kind];
    const deletion = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(deletion.promise);
    const release = locks.releaseEstimateDraftLock(VERSION_ID);
    const taken = send(VERSION_ID);
    await locks.acquireEstimateDraftLock(OTHER_ID);
    expect(sent()).toEqual([["DELETE", "version"], ["POST", "other"]]);
    deletion.resolve(answer({ method: "DELETE" }));
    await Promise.all([release, taken]);
    expect(sent()).toHaveLength(3);
    expect(sent()[2]).toEqual([kind === "acquire" ? "POST" : "PATCH", "version"]);
  });

  it("goes on after a release that failed, and after five seconds without an answer", async () => {
    const locks = await import("@/lib/estimates/client-locks");
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const failed = locks.releaseEstimateDraftLock(VERSION_ID).catch(() => "failed");
    await expect(locks.acquireEstimateDraftLock(VERSION_ID)).resolves.toMatchObject({ acquired: true });
    expect(await failed).toBe("failed");

    fetchMock.mockReturnValueOnce(new Promise(() => {}));
    void locks.releaseEstimateDraftLock(VERSION_ID);
    const taken = locks.acquireEstimateDraftLock(VERSION_ID);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(sent().filter(([method]) => method === "POST")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    await expect(taken).resolves.toMatchObject({ acquired: true });
  });

  it("leaves the lock to the screen that asked for it since", async () => {
    const locks = await import("@/lib/estimates/client-locks");
    await locks.acquireEstimateDraftLock(VERSION_ID);
    const mine = locks.latestDraftLockAcquisition(VERSION_ID);
    await locks.acquireEstimateDraftLock(VERSION_ID);
    await expect(locks.releaseEstimateDraftLock(VERSION_ID, { acquisition: mine })).resolves.toEqual({ released: false });
    expect(sent().map(([method]) => method)).toEqual(["POST", "POST"]);
    await expect(locks.releaseEstimateDraftLock(VERSION_ID, { acquisition: locks.latestDraftLockAcquisition(VERSION_ID) }))
      .resolves.toEqual({ released: true });
  });
});
