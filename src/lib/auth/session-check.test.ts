import { readdirSync } from "node:fs";
import path from "node:path";

import { createServerClient } from "@supabase/ssr";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The request being served: its headers object (what the proxy marked) and its cookies.
const current = vi.hoisted(() => ({ headers: new Headers() as Headers | Error | null, cookies: [] as { name: string; value: string }[] }));
vi.mock("next/headers", () => ({
  headers: async () => {
    if (!current.headers) throw new Error("`headers` was called outside a request scope");
    if (current.headers instanceof Error) throw current.headers;
    return current.headers;
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => {
    const cookies = current.cookies;
    return createServerClient("https://session-check.invalid", "synthetic-public-key", {
      cookies: { getAll: () => cookies, setAll: () => undefined },
    });
  },
}));

import { POST as postImport } from "@/app/api/imports/route";
import { POST as postTabularPdfReviewFile } from "@/app/api/imports/tabular-pdf/review-file/route";
import { config as proxyConfig } from "@/proxy";
import { GET as getDriveIntake } from "@/app/api/affaires/[projectId]/intake/google-drive/route";

import { sessionCheckMemory } from "./session-check";
import {
  confirmSessionWithAuth,
  getAuthenticatedTenantContext,
  getFreshAuthenticatedTenantContext,
  readAuthenticatedUser,
} from "./tenant-context";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const T0 = Date.parse("2026-11-30T09:00:00.000Z");
const KID = "session-check-key";
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

let signing: CryptoKeyPair;
let jwk: JsonWebKey;

// Fake Auth and PostgREST: records every call, accepts only tokens it issued while not rejecting.
const auth = {
  userCalls: 0, rejecting: false as false | "revoked" | "down", issued: new Set<string>(),
  // When set, the next /user answer is decided at once but delivered only once this settles.
  hold: undefined as Promise<void> | undefined,
  // When set, Auth names this user whatever the token says.
  answerAs: undefined as string | undefined,
  // When set, the signing keys cannot be fetched.
  jwksDown: false,
};
const memberships = { reads: [] as string[], role: "admin" };

async function token(sub: string, sessionId: string, options: { symmetric?: boolean; key?: CryptoKey; kid?: string } = {}) {
  const exp = Math.floor(T0 / 1000) + 3600;
  const payload = encode({ sub, session_id: sessionId, role: "authenticated", aud: "authenticated", exp });
  if (options.symmetric) {
    const signed = `${encode({ alg: "HS256", typ: "JWT" })}.${payload}.c3ludGhldGlj`;
    auth.issued.add(signed);
    return signed;
  }
  const unsigned = `${encode({ alg: "ES256", typ: "JWT", kid: options.kid ?? KID })}.${payload}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, options.key ?? signing.privateKey, new TextEncoder().encode(unsigned)
  );
  const signed = `${unsigned}.${Buffer.from(signature).toString("base64url")}`;
  if (!options.key) auth.issued.add(signed);
  return signed;
}

/** Starts a new request carrying this access token; the proxy marks GET and HEAD only. */
function visit(accessToken: string, method: "GET" | "POST" = "GET") {
  const session = {
    access_token: accessToken, refresh_token: "synthetic-refresh", token_type: "bearer",
    expires_in: 3600, expires_at: Math.floor(T0 / 1000) + 3600, user: { id: "from-cookie" },
  };
  current.headers = new Headers(method === "GET" ? { "x-mergeone-read-only": "1" } : {});
  current.cookies = [{ name: "sb-session-check-auth-token", value: `base64-${encode(session)}` }];
}

function at(seconds: number) {
  vi.setSystemTime(T0 + seconds * 1000);
}

async function userId() {
  const { user, error } = await readAuthenticatedUser();
  return error ? null : user?.id ?? null;
}

function authUserAnswer(bearer: string) {
  if (auth.rejecting === "down") return Response.json({ msg: "unavailable" }, { status: 503 });
  if (auth.rejecting || !auth.issued.has(bearer)) {
    return Response.json({ code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" }, { status: 403 });
  }
  const sub = auth.answerAs ?? JSON.parse(Buffer.from(bearer.split(".")[1], "base64url").toString()).sub;
  return Response.json({ id: sub, aud: "authenticated", role: "authenticated", email: `${sub.slice(0, 4)}@example.invalid`,
    app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" });
}

beforeAll(async () => {
  signing = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  jwk = { ...(await crypto.subtle.exportKey("jwk", signing.publicKey)), kid: KID, alg: "ES256", use: "sig" } as JsonWebKey;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.origin !== "https://session-check.invalid") throw new Error("Real network access is forbidden");
    if (url.pathname === "/auth/v1/.well-known/jwks.json") {
      return auth.jwksDown ? Response.json({ msg: "unavailable" }, { status: 503 }) : Response.json({ keys: [jwk] });
    }
    if (url.pathname === "/auth/v1/user") {
      auth.userCalls += 1;
      const answer = authUserAnswer(new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "");
      const hold = auth.hold;
      auth.hold = undefined;
      await hold;
      return answer;
    }
    if (url.pathname === "/rest/v1/tenant_memberships") {
      const params = url.searchParams;
      if (params.get("tenants.is_active") !== "eq.true" || !params.get("user_id")?.startsWith("eq.")) {
        return Response.json({ message: "unexpected filters" }, { status: 400 });
      }
      const user = params.get("user_id")!.slice(3);
      memberships.reads.push(user);
      return Response.json([{ id: "membership-id", tenant_id: TENANT_ID, user_id: user, role: memberships.role, is_default: true,
        created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", tenants: { is_active: true, name: "Fictional Co" } }]);
    }
    // Any other table: the request got past the session check, which these tests refuse.
    if (url.pathname.startsWith("/rest/v1/")) return Response.json({ message: `unexpected table ${url.pathname}` }, { status: 400 });
    throw new Error(`Unexpected endpoint ${url.pathname}`);
  }));
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  auth.userCalls = 0;
  auth.rejecting = false;
  auth.answerAs = undefined;
  auth.jwksDown = false;
  memberships.reads = [];
  memberships.role = "admin";
  at(0);
});

describe("session check with Auth", () => {
  it("asks Auth once a minute for a tab polling every 5 s for ten minutes", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    for (let second = 0; second < 600; second += 5) {
      at(second);
      visit(accessToken);
      expect(await userId()).toBe(USER_A);
    }
    expect(auth.userCalls).toBe(10);
  });

  it("refuses a rejected session at most 60 s after the last positive answer and never reuses a refusal or a failure", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    visit(accessToken);
    expect(await userId()).toBe(USER_A);

    auth.rejecting = "revoked";
    at(59.999);
    visit(accessToken);
    expect(await userId()).toBe(USER_A);
    at(60);
    visit(accessToken);
    expect(await userId()).toBeNull();
    at(61);
    visit(accessToken);
    expect(await userId()).toBeNull();

    auth.rejecting = "down";
    at(62);
    visit(accessToken);
    expect(await userId()).toBeNull();
    auth.rejecting = false;
    at(63);
    visit(accessToken);
    expect(await userId()).toBe(USER_A);
    expect(auth.userCalls).toBe(5);
  });

  it("ends the reuse as soon as any request hears a refusal", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    visit(accessToken);
    expect(await userId()).toBe(USER_A);

    auth.rejecting = "revoked";
    at(10);
    visit(accessToken, "POST");
    expect(await userId()).toBeNull();
    at(20);
    visit(accessToken);
    expect(await userId()).toBeNull();
    expect(auth.userCalls).toBe(3);
  });

  it("does not store a positive answer that arrives after a refusal heard since it was asked for", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    let deliver!: () => void;
    auth.hold = new Promise((resolve) => { deliver = resolve; });
    visit(accessToken, "POST");
    const slow = userId();
    await vi.waitFor(() => expect(auth.userCalls).toBe(1));

    auth.rejecting = "revoked";
    at(1);
    visit(accessToken, "POST");
    expect(await userId()).toBeNull();
    at(2);
    deliver();
    expect(await slow).toBe(USER_A);

    at(30);
    visit(accessToken);
    expect(await userId()).toBeNull();
    expect(auth.userCalls).toBe(3);
  });

  it("keeps the answers of two users and of two sessions of one user apart", async () => {
    const sessionId = crypto.randomUUID();
    const first = await token(USER_A, sessionId);
    visit(first);
    expect(await userId()).toBe(USER_A);

    at(1);
    visit(await token(USER_B, sessionId));
    expect(await userId()).toBe(USER_B);
    at(2);
    visit(await token(USER_A, crypto.randomUUID()));
    expect(await userId()).toBe(USER_A);
    expect(auth.userCalls).toBe(3);

    at(3);
    visit(first);
    expect(await userId()).toBe(USER_A);
    expect(auth.userCalls).toBe(3);
  });

  it("drops a refusal marker once older than a minute, counting from the session's latest refusal", async () => {
    const [x, y, z] = await Promise.all([USER_A, USER_B, USER_A].map((user) => token(user, crypto.randomUUID())));
    auth.rejecting = "revoked";
    for (const [second, refused] of [[2000, x], [2010, y], [2050, x], [2070, z]] as const) {
      at(second);
      visit(refused, "POST");
      await userId();
    }
    expect(sessionCheckMemory().refusals).toBe(2);
  });

  it("ends the reuse on a refusal heard by a request whose token could not be verified locally", async () => {
    const sessionId = crypto.randomUUID();
    const accessToken = await token(USER_A, sessionId);
    visit(accessToken);
    expect(await userId()).toBe(USER_A);

    // A token signed with a key that is not published yet, while the published keys are unreachable.
    const rotated = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    auth.rejecting = "revoked";
    auth.jwksDown = true;
    at(1);
    visit(await token(USER_A, sessionId, { key: rotated.privateKey, kid: "rotated-key" }));
    expect(await userId()).toBeNull();

    auth.jwksDown = false;
    at(2);
    visit(accessToken);
    expect(await userId()).toBeNull();
    expect(auth.userCalls).toBe(3);
  });

  it("never serves one user the answer of another whose user and session ids join into the same text", async () => {
    visit(await token("fictional/user", "session"));
    expect(await userId()).toBe("fictional/user");

    at(1);
    visit(await token("fictional", "user/session"));
    expect(await userId()).toBe("fictional");
    expect(auth.userCalls).toBe(2);
  });

  it("does not remember an answer that names another user than the token", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    auth.answerAs = USER_B;
    visit(accessToken);
    await userId();

    auth.answerAs = undefined;
    at(1);
    visit(accessToken);
    expect(await userId()).toBe(USER_A);
    expect(auth.userCalls).toBe(2);
  });

  it("does not reuse an answer for a token whose signature does not verify", async () => {
    const sessionId = crypto.randomUUID();
    visit(await token(USER_A, sessionId));
    expect(await userId()).toBe(USER_A);

    const other = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    at(1);
    visit(await token(USER_A, sessionId, { key: other.privateKey }));
    expect(await userId()).toBeNull();
    expect(auth.userCalls).toBe(2);
  });

  it("asks Auth on every write request, every fresh check and every route outside the proxy", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    visit(accessToken);
    expect(await userId()).toBe(USER_A);

    for (const second of [1, 2, 3]) {
      at(second);
      visit(accessToken, "POST");
      expect(await userId()).toBe(USER_A);
    }
    expect(auth.userCalls).toBe(4);

    at(4);
    visit(accessToken);
    expect((await getFreshAuthenticatedTenantContext()).userId).toBe(USER_A);
    at(5);
    visit(accessToken);
    expect((await readAuthenticatedUser("route")).user?.id).toBe(USER_A);
    expect(auth.userCalls).toBe(6);
  });

  it("stops the caller of confirmSessionWithAuth when Auth refuses, even with a remembered answer", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    visit(accessToken);
    expect((await confirmSessionWithAuth()).id).toBe(USER_A);

    auth.rejecting = "revoked";
    at(1);
    visit(accessToken);
    await expect(confirmSessionWithAuth()).rejects.toMatchObject({ status: 401, code: "UNAUTHORIZED" });
    expect(auth.userCalls).toBe(2);
  });

  it("asks Auth on every request for a symmetric token, once per request", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID(), { symmetric: true });
    for (const second of [0, 1, 2]) {
      at(second);
      visit(accessToken);
      expect(await userId()).toBe(USER_A);
    }
    expect(auth.userCalls).toBe(3);
  });

  it("asks Auth at most once per request whatever the cookie mode, and again for a fresh check after a reused answer", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    visit(accessToken);
    await readAuthenticatedUser();
    await readAuthenticatedUser("route");
    await getAuthenticatedTenantContext();
    await getFreshAuthenticatedTenantContext();
    expect(auth.userCalls).toBe(1);

    at(1);
    visit(accessToken);
    await readAuthenticatedUser();
    expect(auth.userCalls).toBe(1);
    await getFreshAuthenticatedTenantContext();
    await getFreshAuthenticatedTenantContext();
    expect(auth.userCalls).toBe(2);
  });

  it("reads the membership and role on every request while the session answer is reused", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    visit(accessToken);
    expect((await getAuthenticatedTenantContext()).tenantRole).toBe("admin");

    memberships.role = "viewer";
    at(1);
    visit(accessToken);
    expect((await getAuthenticatedTenantContext()).tenantRole).toBe("viewer");
    expect(auth.userCalls).toBe(1);
    expect(memberships.reads).toEqual([USER_A, USER_A]);
  });

  it("asks Auth outside a request and for a token whose header does not parse", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    visit(accessToken);
    expect(await userId()).toBe(USER_A);

    for (const second of [1, 2]) {
      at(second);
      visit(accessToken);
      current.headers = null;
      expect(await userId()).toBe(USER_A);
    }
    expect(auth.userCalls).toBe(3);

    const garbled = `not-json.${accessToken.split(".").slice(1).join(".")}`;
    auth.issued.add(garbled);
    for (const second of [3, 4]) {
      at(second);
      visit(garbled);
      expect(await userId()).toBe(USER_A);
    }
    expect(auth.userCalls).toBe(5);
  });

  it("lets any other error of the request headers through instead of treating it as no request", async () => {
    visit(await token(USER_A, crypto.randomUUID()));
    const nextOwn = new Error("Route /fictional used `headers()` inside `after()` while rendering.");
    current.headers = nextOwn;
    await expect(readAuthenticatedUser()).rejects.toBe(nextOwn);
    expect(auth.userCalls).toBe(0);
  });

  it("remembers at most 1000 sessions, dropping the oldest answer first", async () => {
    at(1000);
    const oldest = await token(USER_A, crypto.randomUUID());
    visit(oldest);
    await userId();
    for (let index = 1; index < 1000; index += 1) {
      visit(await token(USER_B, crypto.randomUUID()));
      await userId();
    }
    at(1001);
    const newest = await token(USER_B, crypto.randomUUID());
    visit(newest);
    await userId();
    const calls = auth.userCalls;

    at(1002);
    visit(newest);
    expect(await userId()).toBe(USER_B);
    expect(auth.userCalls).toBe(calls);
    visit(oldest);
    expect(await userId()).toBe(USER_A);
    expect(auth.userCalls).toBe(calls + 1);
  });

  const VERSION_ID = "33333333-3333-4333-8333-333333333333";
  const params = <T,>(value: T) => ({ params: Promise.resolve(value) });
  it.each([
    ["affaire Google Drive", () => getDriveIntake(new Request("https://app.example.invalid"), params({ projectId: VERSION_ID }))],
  ])("asks Auth on the %s GET, which writes, even with a remembered answer", async (_route, call) => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    visit(accessToken);
    expect(await userId()).toBe(USER_A);

    auth.rejecting = "revoked";
    at(1);
    visit(accessToken);
    expect((await call()).status).toBe(401);
    expect(auth.userCalls).toBe(2);
  });
  it("keeps a refusal against an earlier slow answer however many other sessions are refused meanwhile", async () => {
    // A flood raises the refusal floor for the rest of this file: these run last, latest in time.
    at(2300);
    const accessToken = await token(USER_A, crypto.randomUUID());
    let deliver!: () => void;
    auth.hold = new Promise((resolve) => { deliver = resolve; });
    visit(accessToken, "POST");
    const slow = userId();
    await vi.waitFor(() => expect(auth.userCalls).toBe(1));

    auth.rejecting = "down";
    at(2301);
    visit(accessToken, "POST");
    expect(await userId()).toBeNull();
    for (let index = 0; index < 1000; index += 1) {
      visit(await token(USER_B, crypto.randomUUID()), "POST");
      await userId();
    }
    at(2302);
    deliver();
    expect(await slow).toBe(USER_A);

    auth.rejecting = false;
    at(2303);
    visit(accessToken);
    const calls = auth.userCalls;
    expect(await userId()).toBe(USER_A);
    expect(auth.userCalls).toBe(calls + 1);
  });

  it("bounds the refusal markers under a flood of forged sessions without reopening the race", async () => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    let deliver!: () => void;
    auth.hold = new Promise((resolve) => { deliver = resolve; });
    at(2400);
    visit(accessToken, "POST");
    const slow = userId();
    await vi.waitFor(() => expect(auth.userCalls).toBe(1));

    auth.rejecting = "revoked";
    at(2401);
    visit(accessToken, "POST");
    expect(await userId()).toBeNull();
    // Self-made tokens with random user and session ids, refused by Auth.
    for (let index = 0; index < 1500; index += 1) {
      visit(await token(crypto.randomUUID(), crypto.randomUUID(), { symmetric: true }));
      await userId();
    }
    expect(sessionCheckMemory().refusals).toBeLessThanOrEqual(1000);

    at(2402);
    deliver();
    expect(await slow).toBe(USER_A);
    auth.rejecting = false;
    at(2403);
    visit(accessToken);
    let calls = auth.userCalls;
    expect(await userId()).toBe(USER_A);
    expect(auth.userCalls).toBe(calls + 1);

    // Asked after the flood: stored, then reused.
    at(2404);
    visit(accessToken);
    calls = auth.userCalls;
    expect(await userId()).toBe(USER_A);
    expect(auth.userCalls).toBe(calls);
  });
});

/** URL of every page and route handler under src/app, dynamic segments filled in. */
function appUrls(directory = path.join(process.cwd(), "src/app"), url = ""): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      const segment = entry.name.startsWith("(") ? "" : `/${entry.name.replace(/^\[+\.{0,3}|\]+$/g, "")}`;
      return appUrls(path.join(directory, entry.name), url + segment);
    }
    return /^(route\.ts|page\.tsx)$/.test(entry.name) ? [url || "/"] : [];
  });
}

// The proxy marks read-only requests and deletes a mark a client sent. On a path it
// skips, the client's own mark reaches the handler: no evidence that only the proxy can
// produce exists without a shared secret, so these handlers must ask Auth themselves.
describe("routes outside the proxy", () => {
  it("are only the import routes below", () => {
    const skipped = appUrls().filter((url) => !unstable_doesMiddlewareMatch({ config: proxyConfig, url }));
    // tabular-pdf/review is a public calculation: it reads no user.
    expect(skipped.sort()).toEqual(["/api/imports", "/api/imports/tabular-pdf/review", "/api/imports/tabular-pdf/review-file"]);
  });

  const forged = (contentType: string) => new Request("https://app.example.invalid", {
    method: "POST", headers: { "content-type": contentType, "x-mergeone-read-only": "1" }, body: "{}",
  });
  it.each([
    ["POST /api/imports (JSON)", () => postImport(forged("application/json"))],
    ["POST /api/imports (multipart)", () => postImport(forged("multipart/form-data; boundary=fictional"))],
    ["POST /api/imports/tabular-pdf/review-file", () => postTabularPdfReviewFile(forged("multipart/form-data; boundary=fictional"))],
  ])("%s asks Auth despite a forged read-only mark", async (_route, call) => {
    const accessToken = await token(USER_A, crypto.randomUUID());
    visit(accessToken);
    expect(await userId()).toBe(USER_A);

    auth.rejecting = "revoked";
    at(1);
    visit(accessToken);
    expect((await call()).status).toBe(401);
    expect(auth.userCalls).toBe(2);
  });
});
