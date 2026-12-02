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
    expect(window.sessionStorage.getItem(`${SESSION_KEY_PREFIX}${VERSION_ID}`)).not.toBe(identity);
  });
});
