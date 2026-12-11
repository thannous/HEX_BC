import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The routes of « Mon profil › Clé API »: local host, session, and for a write
// the page's own origin. Failure modes: a removal (DELETE, no body) refused
// for its missing JSON content type (seen in LAB05), a write from another
// origin or a non-JSON body accepted, a request through another host accepted.

const host = vi.hoisted(() => ({ value: "127.0.0.1:3000", forwarded: {} as Record<string, string> }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: host.value, ...host.forwarded }) }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: async () => ({ userId: "user-1", tenantId: "tenant-1" }) }));

const { apiKeyRouteError, requireApiKeyOwner } = await import("@/lib/ai/access/route-boundary");
const { badRequest } = await import("@/lib/http/api-response");

const request = (method: string, headers: Record<string, string>) => new Request("http://127.0.0.1:3000/api/ai-access/api-key", { method, headers });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("NODE_ENV", "development");
  host.value = "127.0.0.1:3000";
  host.forwarded = {};
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("requireApiKeyOwner", () => {
  it("accepts a removal from the page's origin without a body", async () => {
    await expect(requireApiKeyOwner(request("DELETE", { origin: "http://127.0.0.1:3000" }), { write: true, json: false }))
      .resolves.toEqual({ userId: "user-1", tenantId: "tenant-1" });
  });

  it("requires the page's origin for every write, and JSON where a body is read", async () => {
    await expect(requireApiKeyOwner(request("DELETE", {}), { write: true, json: false })).rejects.toMatchObject({ code: "AI_KEY_ORIGIN" });
    await expect(requireApiKeyOwner(request("PUT", { origin: "http://127.0.0.1:3001", "content-type": "application/json" }), { write: true, json: true }))
      .rejects.toMatchObject({ code: "AI_KEY_ORIGIN" });
    await expect(requireApiKeyOwner(request("PUT", { origin: "http://127.0.0.1:3000", "content-type": "text/plain" }), { write: true, json: true }))
      .rejects.toMatchObject({ code: "AI_KEY_BODY" });
    await expect(requireApiKeyOwner(request("PUT", { origin: "http://127.0.0.1:3000", "content-type": "application/json; charset=utf-8" }),
      { write: true, json: true })).resolves.toMatchObject({ userId: "user-1" });
  });

  it("accepts the key itself only on the loopback address, even from a host MERGEONE_DEV_HOSTS lists", async () => {
    vi.stubEnv("MERGEONE_DEV_HOSTS", "atelier-mac.local");
    host.value = "atelier-mac.local:3000";
    const lan = { origin: "http://atelier-mac.local:3000", "content-type": "application/json" };
    await expect(requireApiKeyOwner(request("PUT", lan), { write: true, json: true, keyInBody: true })).rejects.toMatchObject({ code: "AI_KEY_LOOPBACK_ONLY" });
    // A removal or a test carries no key: the listed host keeps them.
    await expect(requireApiKeyOwner(request("DELETE", { origin: "http://atelier-mac.local:3000" }), { write: true, json: false })).resolves.toMatchObject({ userId: "user-1" });
    for (const loopback of ["127.0.0.1:3000", "localhost:3000", "[::1]:3000"]) {
      host.value = loopback;
      await expect(requireApiKeyOwner(request("PUT", { origin: `http://${loopback}`, "content-type": "application/json" }), { write: true, json: true, keyInBody: true }))
        .resolves.toMatchObject({ userId: "user-1" });
    }
  });

  describe("behind a declared HTTPS proxy", () => {
    const proxyOrigin = "https://poste.exemple.ts.net";
    const save = (origin: string | null = proxyOrigin) => requireApiKeyOwner(
      request("PUT", { ...(origin === null ? {} : { origin }), "content-type": "application/json" }), { write: true, json: true, keyInBody: true });
    beforeEach(() => {
      vi.stubEnv("MERGEONE_DEV_SUPABASE_TARGET", "local");
      vi.stubEnv("MERGEONE_DEV_HOSTS", "poste.exemple.ts.net,mergeone.dev.test");
      vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS", proxyOrigin);
      // What Next sees behind the proxy: its name in Host and X-Forwarded-Host, HTTPS forwarded.
      host.value = "poste.exemple.ts.net";
      host.forwarded = { "x-forwarded-host": "poste.exemple.ts.net", "x-forwarded-proto": "https" };
    });

    it("accepts the key on the declared origin it arrived through", async () => {
      await expect(save()).resolves.toMatchObject({ userId: "user-1" });
    });

    it.each([
      ["over forwarded http", { "x-forwarded-proto": "http" }, "poste.exemple.ts.net"],
      ["for a forwarded host that differs from Host", { "x-forwarded-host": "mergeone.dev.test" }, "poste.exemple.ts.net"],
      ["for an HTTPS name listed in MERGEONE_DEV_HOSTS but not declared", { "x-forwarded-host": "mergeone.dev.test" }, "mergeone.dev.test"],
    ])("refuses the key %s", async (_case, forwarded, name) => {
      host.value = name;
      host.forwarded = { ...host.forwarded, ...forwarded };
      const origin = host.forwarded["x-forwarded-proto"] === "http" ? `http://${name}` : `https://${name}`;
      await expect(save(origin)).rejects.toMatchObject({ code: "AI_KEY_LOOPBACK_ONLY" });
    });

    it("accepts the key behind the proxy of the serve:local build, never in another production build", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME", "1");
      vi.stubEnv("MERGEONE_LOCAL_RUNTIME", "1");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
      for (const name of ["E2E_ARMY", "CI", "VERCEL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_TARGET_ENV", "NEXT_PUBLIC_VERCEL_ENV"]) vi.stubEnv(name, "");
      await expect(save()).resolves.toMatchObject({ userId: "user-1" });
      // A TesterArmy production build on its own local stack keeps the hosted behaviour.
      vi.stubEnv("E2E_ARMY", "1");
      await expect(save()).rejects.toMatchObject({ code: "AI_KEY_LOCAL_ONLY" });
    });

    it("refuses the key when no proxy origin is declared, as before", async () => {
      vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS", "");
      await expect(save()).rejects.toMatchObject({ code: "AI_KEY_LOOPBACK_ONLY" });
    });

    it.each([["another", "https://mergeone.dev.test"], ["an absent", null], ["a null", "null"]])(
      "still requires the page's own origin, not %s one", async (_case, origin) => {
        await expect(save(origin)).rejects.toMatchObject({ code: "AI_KEY_ORIGIN" });
      });

    it("keeps accepting the key on loopback", async () => {
      host.value = "127.0.0.1:3000";
      host.forwarded = {};
      await expect(save("http://127.0.0.1:3000")).resolves.toMatchObject({ userId: "user-1" });
    });

    it.each([["absent", ""], ["not local", "hosted"]])(
      "refuses the key when the launch's Supabase target is %s", async (_case, target) => {
        vi.stubEnv("MERGEONE_DEV_SUPABASE_TARGET", target);
        await expect(save()).rejects.toMatchObject({ code: "AI_KEY_LOOPBACK_ONLY" });
      });

    it("refuses the key outside development even with origins declared", async () => {
      // The personal integration may run under a local test opt-in; the proxy branch never does.
      vi.stubEnv("NODE_ENV", "test");
      vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "1");
      vi.stubEnv("CI", "");
      vi.stubEnv("VERCEL", "");
      await expect(save()).rejects.toMatchObject({ code: "AI_KEY_LOOPBACK_ONLY" });
    });

    it("refuses a declared origin that MERGEONE_DEV_HOSTS does not list", async () => {
      vi.stubEnv("MERGEONE_DEV_HOSTS", "mergeone.dev.test");
      await expect(save()).rejects.toMatchObject({ code: "AI_KEY_LOCAL_ONLY" });
    });
  });

  it("answers every refusal with no-store, the shared API errors included", () => {
    expect(apiKeyRouteError(badRequest("Corps JSON invalide.", undefined, "AI_KEY_BODY")).headers.get("cache-control")).toBe("no-store");
    expect(apiKeyRouteError(new Error("unexpected")).headers.get("cache-control")).toBe("no-store");
  });

  it("refuses another host before reading the session", async () => {
    host.value = "192.168.1.20:3000";
    await expect(requireApiKeyOwner(request("GET", {}), { write: false })).rejects.toMatchObject({ code: "AI_KEY_LOCAL_ONLY" });
  });
});
