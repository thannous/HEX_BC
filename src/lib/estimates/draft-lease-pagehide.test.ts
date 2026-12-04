// @vitest-environment jsdom
// Failure case written before the fix (Codex review of PR #146, P2): a reload that reaches
// pagehide while its lease POST still awaits its response sends a keepalive DELETE for that
// version, but kept its identity. The reloaded document then reused it, and if it acquired or
// renewed the lease before the delayed DELETE arrived, that DELETE (scoped by version, user and
// session) deleted the new lease. Every identity released on pagehide must be retired, including
// one whose request is only in flight. The army journeys cannot hold the POST open across the
// departure, so this check does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SESSION_KEY_PREFIX = "__miaouffrageEstimateDraftLockSession:";
const VERSION_ID = "11111111-1111-4111-8111-111111111111";

function hidePage() {
  window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: false }));
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("__miaouffrageEstimateDraftLockSessions", new Map());
  window.sessionStorage.clear();
  window.localStorage.clear();
  const listeners = vi.spyOn(window, "addEventListener");
  return () => {
    for (const [type, listener, options] of listeners.mock.calls) window.removeEventListener(type, listener, options);
    listeners.mockRestore();
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("draft lease release on pagehide", () => {
  it("releases a late editor's grant on departure and preserves a session already released normally", async () => {
    // The browser has started its second reload before the editor bundle runs (NAV01d).
    window.dispatchEvent(new Event("beforeunload"));
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      Response.json({ ok: true, data: init?.method === "DELETE" ? { released: true } : { acquired: true } }));
    vi.stubGlobal("fetch", fetchMock);
    const { acquireEstimateDraftLock, releaseEstimateDraftLock } = await import("@/lib/estimates/client-locks");
    const normalVersion = "22222222-2222-4222-8222-222222222222";
    await acquireEstimateDraftLock(normalVersion);
    await releaseEstimateDraftLock(normalVersion, { keepalive: true });
    await acquireEstimateDraftLock(VERSION_ID);
    const identity = window.sessionStorage.getItem(SESSION_KEY_PREFIX + VERSION_ID);
    const normalIdentity = window.sessionStorage.getItem(SESSION_KEY_PREFIX + normalVersion);
    expect(identity).toBeTruthy();
    expect(normalIdentity).toBeTruthy();
    fetchMock.mockClear();

    window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(SESSION_KEY_PREFIX + VERSION_ID)).toBe(identity);

    hidePage();
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method, init?.keepalive,
      new Headers(init?.headers).get("x-estimate-draft-lock-session-id")])).toEqual([
      [`/api/estimates/${VERSION_ID}/lock`, "DELETE", true, identity],
    ]);
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("x-estimate-retire-draft-lock-session")).toBeNull();
    expect(window.sessionStorage.getItem(SESSION_KEY_PREFIX + VERSION_ID)).toBeNull();
    expect(window.sessionStorage.getItem(SESSION_KEY_PREFIX + normalVersion)).toBe(normalIdentity);
  });

  it("retires the identity of a lease request still in flight, so the reload gets a new one", async () => {
    const fetchMock = vi.fn((_path: string, init?: RequestInit) => (init?.method === "DELETE"
      ? Promise.resolve(new Response(JSON.stringify({ ok: true, data: { released: true } }), { status: 200, headers: { "content-type": "application/json" } }))
      : new Promise<Response>(() => undefined)));
    vi.stubGlobal("fetch", fetchMock);
    const { acquireEstimateDraftLock } = await import("@/lib/estimates/client-locks");
    const { getEstimateDraftLockSessionId } = await import("@/lib/estimates/draft-lock-session-client");

    const identity = getEstimateDraftLockSessionId(VERSION_ID);
    expect(window.sessionStorage.getItem(`${SESSION_KEY_PREFIX}${VERSION_ID}`)).toBe(identity);
    void acquireEstimateDraftLock(VERSION_ID).catch(() => undefined);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));

    hidePage();

    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE" && init.keepalive === true)).toBe(true));
    const deletion = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE")?.[1];
    expect(new Headers(deletion?.headers).get("x-estimate-retire-draft-lock-session")).toBe("1");
    expect(window.sessionStorage.getItem(`${SESSION_KEY_PREFIX}${VERSION_ID}`)).not.toBe(identity);
  });

  it("keeps a cancelled beforeunload ordinary and retires a lost POST only on final pagehide", async () => {
    const { renderHook, act } = await import("@testing-library/react/pure");
    const { useDraftLock } = await import("@/hooks/useDraftLock");
    const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
      Response.json({ ok: true, data: init?.method === "DELETE" ? { released: false, lock: null } : { acquired: true } }));
    fetch.mockRejectedValueOnce(new TypeError("Lost POST response"));
    vi.stubGlobal("fetch", fetch);
    const hook = renderHook(() => useDraftLock({ versionId: VERSION_ID, currentUserId: "member" }));
    try {
      await vi.waitFor(() => expect(hook.result.current.error).toBeTruthy());
      const requests = () => fetch.mock.calls.map(([, init]) => {
        const headers = new Headers(init?.headers);
        return [init?.method, headers.get("x-estimate-draft-lock-session-id"), headers.get("x-estimate-retire-draft-lock-session")];
      });
      const session = requests()[0][1];
      window.addEventListener("beforeunload", e => e.preventDefault(), { once: true });
      await act(async () => { expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false); });
      expect(requests()).toEqual([["POST", session, null], ["DELETE", session, null]]);
      // An ordinary DELETE cannot settle the unknown ordering of the first POST.
      expect(sessionStorage.getItem(SESSION_KEY_PREFIX + VERSION_ID)).toBe(session);
      await act(async () => { expect(await hook.result.current.acquire()).toBe(true); });
      expect(requests().at(-1)).toEqual(["POST", session, null]);
      hidePage();
      expect(requests().at(-1)).toEqual(["DELETE", session, "1"]);
      expect(sessionStorage.getItem(SESSION_KEY_PREFIX + VERSION_ID)).toBeNull();
    } finally { hook.unmount(); }
  });

  it("shows a second retirement as its real error without inventing a holder", async () => {
    const { renderHook } = await import("@testing-library/react/pure");
    const { useDraftLock } = await import("@/hooks/useDraftLock");
    const message = "Cette page d’édition a libéré son verrou.";
    const responses = ["Premier refus", message];
    const fetch = vi.fn(async () => {
      const refusal = responses.shift();
      if (!refusal) throw new Error("Unexpected request");
      return Response.json({ ok: false, error: { code: "DRAFT_LOCK_SESSION_RETIRED", message: refusal } }, { status: 409 });
    });
    vi.stubGlobal("fetch", fetch);
    const hook = renderHook(() => useDraftLock({ versionId: VERSION_ID, currentUserId: "member" }));
    try {
      await vi.waitFor(() => expect(hook.result.current.error).toBe(message));
      expect(hook.result.current.isLockedByOther).toBe(false);
      expect(hook.result.current.lock).toBeNull();
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally { hook.unmount(); }
  });

  it("shares the replacement identity between two delayed refusals of the same identity", async () => {
    const { acquireEstimateDraftLock } = await import("@/lib/estimates/client-locks");
    const refused = () => Response.json({ ok: false, error: { code: "DRAFT_LOCK_SESSION_RETIRED" } }, { status: 409 });
    const first = Promise.withResolvers<Response>();
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => Response.json({ ok: true, data: {} }, { status: 201 }))
      .mockReturnValueOnce(first.promise).mockResolvedValueOnce(refused());
    vi.stubGlobal("fetch", fetch);
    const late = acquireEstimateDraftLock(VERSION_ID);
    await acquireEstimateDraftLock(VERSION_ID);
    first.resolve(refused());
    await late;
    const ids = fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("x-estimate-draft-lock-session-id"));
    expect(ids[0]).not.toBe(ids[2]);
    expect(ids).toEqual([ids[0], ids[0], ids[2], ids[2]]);
  });

  it("keeps uncertainty with the rejected identity when the replacement grant is confirmed", async () => {
    const { acquireEstimateDraftLock } = await import("@/lib/estimates/client-locks");
    const late = Promise.withResolvers<Response>();
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => Response.json({ ok: true, data: {} }, { status: 201 }))
      .mockRejectedValueOnce(new TypeError("lost"))
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(Response.json({ ok: false, error: { code: "DRAFT_LOCK_SESSION_RETIRED" } }, { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    await expect(acquireEstimateDraftLock(VERSION_ID)).rejects.toThrow("lost");
    const old = acquireEstimateDraftLock(VERSION_ID);
    expect((await acquireEstimateDraftLock(VERSION_ID)).acquired).toBe(true);
    late.reject(new TypeError("late loss"));
    await expect(old).rejects.toThrow("late loss");
    hidePage();
    const [post, , , replacement, deletion] = fetch.mock.calls.map(([, init]) => new Headers(init?.headers));
    expect(replacement.get("x-estimate-draft-lock-session-id")).not.toBe(post.get("x-estimate-draft-lock-session-id"));
    expect(deletion.get("x-estimate-draft-lock-session-id")).toBe(replacement.get("x-estimate-draft-lock-session-id"));
    expect(deletion.has("x-estimate-retire-draft-lock-session")).toBe(false);
  });

  it("does not start a fresh POST from a discarded document, including a delayed retired reply", async () => {
    const { acquireEstimateDraftLock } = await import("@/lib/estimates/client-locks");
    const late = Promise.withResolvers<Response>();
    const fetch = vi.fn(async () => Response.json({ ok: true, data: { released: false, lock: null } }));
    fetch.mockReturnValueOnce(late.promise);
    vi.stubGlobal("fetch", fetch);
    const acquiring = acquireEstimateDraftLock(VERSION_ID);
    hidePage();
    late.resolve(Response.json({ ok: false, error: { code: "DRAFT_LOCK_SESSION_RETIRED", message: "Identité retirée" } }, { status: 409 }));
    await expect(acquiring).rejects.toMatchObject({ code: "DRAFT_LOCK_SESSION_RETIRED" });
    await expect(acquireEstimateDraftLock(VERSION_ID)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
