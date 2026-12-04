import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

import { DELETE, PATCH, POST } from "@/app/api/estimates/[versionId]/lock/route";
import { ESTIMATE_DRAFT_LOCK_SESSION_HEADER } from "@/lib/estimates/lock-session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "22222222-2222-4222-8222-222222222222";
const TENANT_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_TENANT_ID = "88888888-8888-4888-8888-888888888888";
const VERSION_ID = "44444444-4444-4444-8444-444444444444";
const LOCK_ID = "55555555-5555-4555-8555-555555555555";
const SESSION_ID = "66666666-6666-4666-8666-666666666666";
const OTHER_SESSION_ID = "77777777-7777-4777-8777-777777777777";

const NOW = Date.parse("2026-07-15T10:00:00.000Z");
const LEASE_MS = 120 * 1000;
const LOCK_COLUMNS =
  "id, version_id, user_id, session_id, tenant_id, locked_at, expires_at, created_at";

type Filters = Record<string, unknown>;
type Request = {
  table: string;
  operation: "select" | "insert" | "update" | "delete";
  columns?: string;
  values?: Record<string, unknown>;
  filters: Filters;
};
type Answer = { data: unknown; error: { code: string; message: string } | null };

function lockRow(overrides: Record<string, unknown> = {}) {
  return {
    id: LOCK_ID,
    version_id: VERSION_ID,
    user_id: USER_ID,
    session_id: SESSION_ID,
    tenant_id: TENANT_ID,
    locked_at: "2026-07-15T09:50:00.000Z",
    expires_at: new Date(NOW + 60 * 1000).toISOString(),
    created_at: "2026-07-15T09:50:00.000Z",
    ...overrides,
  };
}

const membership = (role = "engineer") => ({
  data: [{ tenant_id: TENANT_ID, user_id: USER_ID, role, is_default: true }],
  error: null,
});

/**
 * A Supabase client that records every request (table, operation, columns, values, filters) and
 * answers from `answer`, which sees the whole request. Unknown requests fail the test.
 */
function createRecordingSupabase(answer: (request: Request) => Answer | undefined) {
  const requests: Request[] = [];
  const rpc = vi.fn((name: string, args: unknown) => {
    if (name === "cleanup_expired_draft_locks") return { data: 0, error: null };
    if (name === "takeover_estimate_draft_lock") {
      const result = answer({ table: name, operation: "insert", filters: args as Filters });
      if (!result) throw new Error("Unexpected takeover");
      return result;
    }
    if (name === "retire_estimate_draft_lock_session") {
      return { maybeSingle: () => settleRpc(args) };
    }
    throw new Error(`Unexpected RPC ${name} ${JSON.stringify(args)}`);
  });

  function settleRpc(args: unknown) {
    const request: Request = { table: "retire_estimate_draft_lock_session", operation: "delete", filters: args as Filters };
    requests.push(request);
    const result = answer(request);
    if (!result) throw new Error("Unexpected retirement");
    return result;
  }

  function from(table: string) {
    const request: Request = { table, operation: "select", filters: {} };
    const settle = async () => {
      requests.push(request);
      const result = answer(request);
      if (!result) throw new Error(`Unexpected request ${JSON.stringify(request)}`);
      return result;
    };
    const chain = {
      select(columns: string) {
        request.columns = columns;
        return chain;
      },
      delete() { request.operation = "delete"; return chain; },
      insert(values: Record<string, unknown>) {
        request.operation = "insert";
        request.values = values;
        return chain;
      },
      update(values: Record<string, unknown>) {
        request.operation = "update";
        request.values = values;
        return chain;
      },
      eq(column: string, value: unknown) {
        request.filters[column] = value;
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      single: settle,
      maybeSingle: settle,
      then(resolve: (value: Answer) => unknown, reject: (reason: unknown) => unknown) {
        return settle().then(resolve, reject);
      },
    };
    return chain;
  }

  const getUser = vi.fn(async () => ({ data: { user: { id: USER_ID } }, error: null }));
  const client = { auth: { getUser }, rpc, from: vi.fn(from) };
  vi.mocked(createSupabaseServerClient).mockResolvedValue(client as never);
  return { requests, rpc, getUser };
}

function lockRequest(method: "POST" | "PATCH") {
  const request = new Request(`http://localhost/api/estimates/${VERSION_ID}/lock`, {
    method,
    headers: { [ESTIMATE_DRAFT_LOCK_SESSION_HEADER]: SESSION_ID },
  });
  const context = { params: Promise.resolve({ versionId: VERSION_ID }) };
  return method === "POST" ? POST(request, context) : PATCH(request, context);
}

const isMembershipRead = (request: Request) =>
  request.table === "tenant_memberships" && request.filters.user_id === USER_ID;
const isVersionRead = (request: Request) =>
  request.table === "estimate_versions" &&
  request.filters.id === VERSION_ID &&
  request.filters.tenant_id === TENANT_ID;
const isOwnLeaseRenewal = (request: Request) =>
  request.table === "draft_locks" &&
  request.operation === "update" &&
  request.filters.version_id === VERSION_ID &&
  request.filters.tenant_id === TENANT_ID &&
  request.filters.user_id === USER_ID &&
  request.filters.session_id === SESSION_ID;
const isLockRead = (request: Request) =>
  request.table === "draft_locks" &&
  request.operation === "select" &&
  request.filters.version_id === VERSION_ID &&
  request.filters.tenant_id === TENANT_ID;
const isProfileRead = (userId: string) => (request: Request) =>
  request.table === "profiles" && request.filters.id === userId;

const draftVersion = (overrides: Record<string, unknown> = {}) => ({
  status: "draft",
  tenant_id: TENANT_ID,
  estimate_projects: { id: "project-1", tenant_id: TENANT_ID, user_id: USER_ID, is_archived: false },
  ...overrides,
});

describe("draft lock route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([false, true])("retires the departing session with the scoped legacy fallback (older database %s)", async (olderDatabase) => {
    const { requests } = createRecordingSupabase((request) => {
      if (isMembershipRead(request)) return membership();
      if (isVersionRead(request)) return { data: draftVersion(), error: null };
      if (request.table === "retire_estimate_draft_lock_session" &&
          request.filters.p_version_id === VERSION_ID && request.filters.p_session_id === SESSION_ID) {
        return olderDatabase ? { data: null, error: { code: "PGRST202", message: "missing function" } }
          : { data: lockRow(), error: null };
      }
      if (olderDatabase && request.table === "draft_locks" && request.operation === "delete" &&
          request.filters.version_id === VERSION_ID && request.filters.tenant_id === TENANT_ID &&
          request.filters.user_id === USER_ID && request.filters.session_id === SESSION_ID) return { data: lockRow(), error: null };
      if (isProfileRead(USER_ID)(request)) return { data: null, error: null };
    });
    const response = await DELETE(new Request(`http://localhost/api/estimates/${VERSION_ID}/lock`, {
      method: "DELETE", headers: { [ESTIMATE_DRAFT_LOCK_SESSION_HEADER]: SESSION_ID, "x-estimate-retire-draft-lock-session": "1" },
    }), { params: Promise.resolve({ versionId: VERSION_ID }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { released: true, lock: { session_id: SESSION_ID, user_id: USER_ID } } });
    expect(requests.some(r => r.table === "retire_estimate_draft_lock_session")).toBe(true);
  });

  it("treats a retirement header of 0 as an ordinary DELETE of an empty slot", async () => {
    createRecordingSupabase(request => {
      if (isMembershipRead(request)) return membership();
      if (isVersionRead(request)) return { data: draftVersion(), error: null };
      if (isLockRead(request) || (request.table === "draft_locks" && request.operation === "delete" &&
          request.filters.version_id === VERSION_ID && request.filters.tenant_id === TENANT_ID &&
          request.filters.user_id === USER_ID && request.filters.session_id === SESSION_ID)) return { data: null, error: null };
    });
    const res = await DELETE(new Request(`http://localhost/api/estimates/${VERSION_ID}/lock`, {
      method: "DELETE", headers: { [ESTIMATE_DRAFT_LOCK_SESSION_HEADER]: SESSION_ID, "x-estimate-retire-draft-lock-session": "0" },
    }), { params: Promise.resolve({ versionId: VERSION_ID }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { released: false, lock: null } });
  });

  it.each(["POST", "takeover"])("identifies a retired session to the %s caller", async method => {
    const retired = { data: null, error: { code: "P0001", message: "DRAFT_LOCK_SESSION_RETIRED" } };
    createRecordingSupabase(request => {
      if (isMembershipRead(request)) return membership("admin");
      if (isVersionRead(request)) return { data: draftVersion(), error: null };
      if (request.table === "takeover_estimate_draft_lock" &&
          request.filters.p_session_id === SESSION_ID && request.filters.p_version_id === VERSION_ID) return retired;
      if (request.table === "draft_locks" && request.operation === "insert" && request.values?.version_id === VERSION_ID &&
          request.values?.user_id === USER_ID && request.values?.tenant_id === TENANT_ID && request.values?.session_id === SESSION_ID) return retired;
    });
    const res = method === "POST" ? await lockRequest("POST") : await PATCH(new Request(
      `http://localhost/api/estimates/${VERSION_ID}/lock?force=1`,
      { method: "PATCH", headers: { [ESTIMATE_DRAFT_LOCK_SESSION_HEADER]: SESSION_ID } }
    ), { params: Promise.resolve({ versionId: VERSION_ID }) });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "DRAFT_LOCK_SESSION_RETIRED" } });
  });

  it.each(["granted", "competing holder"])("recovers a copied retired identity through the POST route: %s", async outcome => {
    const { acquireEstimateDraftLock } = await import("@/lib/estimates/client-locks");
    const sessions: string[] = [];
    vi.stubGlobal("__miaouffrageEstimateDraftLockSessions", new Map());
    vi.stubGlobal("performance", { now: performance.now.bind(performance), getEntriesByType: () => [{ type: "reload" }] });
    vi.stubGlobal("sessionStorage", { getItem: (key: string) => key.endsWith("Session:" + VERSION_ID) ? SESSION_ID : null, setItem: vi.fn() });
    vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
      const session = new Headers(init.headers).get(ESTIMATE_DRAFT_LOCK_SESSION_HEADER)!;
      sessions.push(session);
      if (sessions.length > 2 || init.method !== "POST") throw new Error("Unexpected request");
      return POST(new Request(new URL(path, "http://localhost"), init), { params: Promise.resolve({ versionId: VERSION_ID }) });
    });
    try {
      createRecordingSupabase(request => {
        if (isMembershipRead(request)) return membership();
        if (isVersionRead(request)) return { data: draftVersion({ draft_locks: sessions.length === 2 && outcome === "competing holder"
          ? lockRow({ user_id: OTHER_USER_ID, session_id: OTHER_SESSION_ID }) : null }), error: null };
        if (isProfileRead(USER_ID)(request) || isProfileRead(OTHER_USER_ID)(request)) return { data: null, error: null };
        if (request.table === "draft_locks" && request.operation === "insert" && request.values?.version_id === VERSION_ID &&
            request.values?.tenant_id === TENANT_ID && request.values?.user_id === USER_ID && request.values?.session_id === sessions.at(-1)) {
          return request.values.session_id === SESSION_ID
            ? { data: null, error: { code: "P0001", message: "DRAFT_LOCK_SESSION_RETIRED" } }
            : { data: lockRow(request.values), error: null };
        }
      });
      const result = acquireEstimateDraftLock(VERSION_ID);
      if (outcome === "competing holder") await expect(result).resolves.toMatchObject({ acquired: false, lock: { userId: OTHER_USER_ID } });
      else expect((await result).lock).toMatchObject({ sessionId: sessions[1], isOwnedByCurrentSession: true });
      expect(sessions).toHaveLength(2);
      expect(sessions[0]).toBe(SESSION_ID);
      expect(sessions[1]).not.toBe(SESSION_ID);
    } finally { vi.unstubAllGlobals(); }
  });

  describe("PATCH renews this page's lease", () => {
    it("in one request that pushes the expiry back one lease and reads the version", async () => {
      const { requests, getUser } = createRecordingSupabase((request) => {
        if (isMembershipRead(request)) return membership();
        if (isOwnLeaseRenewal(request)) {
          return {
            data: { ...lockRow(request.values), estimate_versions: draftVersion() },
            error: null,
          };
        }
        return undefined;
      });

      const response = await lockRequest("PATCH");

      expect(response.status).toBe(200);
      expect(getUser).toHaveBeenCalledTimes(1);
      expect(requests.map((request) => request.table)).toEqual(["tenant_memberships", "draft_locks"]);
      expect(requests[1]).toMatchObject({
        values: { expires_at: new Date(NOW + LEASE_MS).toISOString() },
        columns: `${LOCK_COLUMNS}, estimate_versions(status, tenant_id, estimate_projects(tenant_id, user_id))`,
      });
      expect(await response.json()).toMatchObject({
        ok: true,
        data: {
          lock: {
            session_id: SESSION_ID,
            expires_at: new Date(NOW + LEASE_MS).toISOString(),
            is_current_session: true,
          },
        },
      });
    });

    it.each([
      {
        refusal: "a version no longer in draft",
        version: draftVersion({ status: "sent" }),
        status: 403,
        body: { code: "READ_ONLY", message: "Cette version est en lecture seule." },
      },
      {
        refusal: "another member's project",
        version: draftVersion({
          estimate_projects: { tenant_id: TENANT_ID, user_id: OTHER_USER_ID },
        }),
        status: 404,
        body: { code: "NOT_FOUND", message: "Version de chiffrage introuvable." },
      },
      {
        refusal: "a version of another tenant",
        version: draftVersion({ tenant_id: OTHER_TENANT_ID }),
        status: 404,
        body: { code: "NOT_FOUND", message: "Version de chiffrage introuvable." },
      },
    ])("refuses $refusal read with the renewed lease", async ({ version, status, body }) => {
      createRecordingSupabase((request) => {
        if (isMembershipRead(request)) return membership();
        if (isOwnLeaseRenewal(request)) {
          return { data: { ...lockRow(request.values), estimate_versions: version }, error: null };
        }
        return undefined;
      });

      const response = await lockRequest("PATCH");

      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ ok: false, error: body });
    });

    it.each([
      {
        refusal: "a version no longer in draft, before looking at the lock",
        version: draftVersion({ status: "sent" }),
        lock: null,
        status: 403,
        body: { code: "READ_ONLY", message: "Cette version est en lecture seule." },
        tables: ["tenant_memberships", "draft_locks", "estimate_versions"],
      },
      {
        refusal: "a lease held by another page of the same member",
        version: draftVersion(),
        lock: lockRow({ session_id: OTHER_SESSION_ID }),
        status: 409,
        body: {
          code: "CONFLICT",
          message: "Cette version est déjà verrouillée dans une autre page d'édition.",
        },
        tables: ["tenant_memberships", "draft_locks", "estimate_versions", "draft_locks", "profiles"],
      },
      {
        refusal: "a version without lease",
        version: draftVersion(),
        lock: null,
        status: 404,
        body: { code: "NOT_FOUND", message: "Aucun verrou actif pour cette version." },
        tables: ["tenant_memberships", "draft_locks", "estimate_versions", "draft_locks"],
      },
    ])("refuses $refusal when nothing was renewed", async ({ version, lock, status, body, tables }) => {
      const { requests } = createRecordingSupabase((request) => {
        if (isMembershipRead(request)) return membership();
        if (isOwnLeaseRenewal(request)) return { data: null, error: null };
        if (isVersionRead(request)) return { data: version, error: null };
        if (isLockRead(request)) return { data: lock, error: null };
        if (isProfileRead(USER_ID)(request)) {
          return { data: { id: USER_ID, full_name: "Alice Martin", work_email: null }, error: null };
        }
        return undefined;
      });

      const response = await lockRequest("PATCH");

      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ ok: false, error: body });
      expect(requests.map((request) => request.table)).toEqual(tables);
    });
  });

  describe("POST acquires the lock", () => {
    it("refuses a lease another member holds from the version read, without cleanup or insert", async () => {
      const { requests, rpc } = createRecordingSupabase((request) => {
        if (isMembershipRead(request)) return membership();
        if (isVersionRead(request)) {
          return {
            data: draftVersion({
              draft_locks: lockRow({
                user_id: OTHER_USER_ID,
                session_id: OTHER_SESSION_ID,
                expires_at: new Date(NOW + 31 * 1000).toISOString(),
              }),
            }),
            error: null,
          };
        }
        if (isProfileRead(OTHER_USER_ID)(request)) {
          return {
            data: { id: OTHER_USER_ID, full_name: "Bob Dupont", work_email: "bob@example.test" },
            error: null,
          };
        }
        return undefined;
      });

      const response = await lockRequest("POST");

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        ok: false,
        error: {
          code: "CONFLICT",
          message: "Cette version est déjà verrouillée par un autre utilisateur.",
          details: {
            lock: { user_id: OTHER_USER_ID, is_current_user: false, owner: { full_name: "Bob Dupont" } },
          },
        },
      });
      expect(requests.map((request) => request.table)).toEqual([
        "tenant_memberships",
        "estimate_versions",
        "profiles",
      ]);
      expect(requests[1].columns).toContain(`draft_locks(${LOCK_COLUMNS})`);
      expect(rpc).not.toHaveBeenCalled();
    });

    it.each([
      {
        lease: "an expired lease of another member",
        current: lockRow({
          user_id: OTHER_USER_ID,
          session_id: OTHER_SESSION_ID,
          expires_at: new Date(NOW - 1000).toISOString(),
        }),
      },
      { lease: "this page's own live lease", current: lockRow() },
    ])("cleans up and inserts its lease over $lease", async ({ current }) => {
      const { requests, rpc } = createRecordingSupabase((request) => {
        if (isMembershipRead(request)) return membership();
        if (isVersionRead(request)) return { data: draftVersion({ draft_locks: current }), error: null };
        if (request.table === "draft_locks" && request.operation === "insert") {
          return { data: lockRow(request.values), error: null };
        }
        if (isProfileRead(USER_ID)(request)) {
          return { data: { id: USER_ID, full_name: "Alice Martin", work_email: null }, error: null };
        }
        return undefined;
      });

      const response = await lockRequest("POST");

      expect(response.status).toBe(201);
      expect(rpc).toHaveBeenCalledWith("cleanup_expired_draft_locks", { target_tenant_id: TENANT_ID });
      expect(requests.find((request) => request.operation === "insert")?.values).toEqual({
        version_id: VERSION_ID,
        user_id: USER_ID,
        session_id: SESSION_ID,
        tenant_id: TENANT_ID,
        expires_at: new Date(NOW + LEASE_MS).toISOString(),
      });
    });

    const otherHolderProfile = {
      data: { id: OTHER_USER_ID, full_name: "Bob Dupont", work_email: "bob@example.test" },
      error: null,
    };
    const duplicateKey = {
      data: null,
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    };

    it("leaves a lease within 30 s of its expiry to the cleanup and the insert", async () => {
      const nearlyExpired = lockRow({
        user_id: OTHER_USER_ID,
        session_id: OTHER_SESSION_ID,
        expires_at: new Date(NOW + 29 * 1000).toISOString(),
      });
      const { requests, rpc } = createRecordingSupabase((request) => {
        if (isMembershipRead(request)) return membership();
        if (isVersionRead(request)) return { data: draftVersion({ draft_locks: nearlyExpired }), error: null };
        if (request.table === "draft_locks" && request.operation === "insert") return duplicateKey;
        if (isLockRead(request)) return { data: nearlyExpired, error: null };
        if (isProfileRead(OTHER_USER_ID)(request)) return otherHolderProfile;
        return undefined;
      });

      const response = await lockRequest("POST");

      expect(response.status).toBe(409);
      expect(rpc).toHaveBeenCalledWith("cleanup_expired_draft_locks", { target_tenant_id: TENANT_ID });
      expect(requests.some((request) => request.operation === "insert")).toBe(true);
    });

    it("answers the page that loses an insert race with the winner's lease", async () => {
      const { requests } = createRecordingSupabase((request) => {
        if (isMembershipRead(request)) return membership();
        if (isVersionRead(request)) return { data: draftVersion({ draft_locks: null }), error: null };
        if (request.table === "draft_locks" && request.operation === "insert") return duplicateKey;
        if (isLockRead(request)) {
          return { data: lockRow({ user_id: OTHER_USER_ID, session_id: OTHER_SESSION_ID }), error: null };
        }
        if (isProfileRead(OTHER_USER_ID)(request)) return otherHolderProfile;
        return undefined;
      });

      const response = await lockRequest("POST");

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        ok: false,
        error: {
          code: "CONFLICT",
          message: "Cette version est déjà verrouillée par un autre utilisateur.",
          details: {
            lock: {
              session_id: OTHER_SESSION_ID,
              is_current_session: false,
              owner: { full_name: "Bob Dupont" },
            },
          },
        },
      });
      expect(requests.some(isOwnLeaseRenewal)).toBe(false);
    });

    it("renews its own lease when its insert meets this page's row", async () => {
      const { requests } = createRecordingSupabase((request) => {
        if (isMembershipRead(request)) return membership();
        if (isVersionRead(request)) return { data: draftVersion({ draft_locks: null }), error: null };
        if (request.table === "draft_locks" && request.operation === "insert") return duplicateKey;
        if (isLockRead(request)) return { data: lockRow(), error: null };
        if (isProfileRead(USER_ID)(request)) {
          return { data: { id: USER_ID, full_name: "Alice Martin", work_email: null }, error: null };
        }
        if (isOwnLeaseRenewal(request)) {
          return { data: { ...lockRow(request.values), estimate_versions: draftVersion() }, error: null };
        }
        return undefined;
      });

      const response = await lockRequest("POST");

      expect(response.status).toBe(201);
      expect(requests.find(isOwnLeaseRenewal)?.values).toEqual({
        expires_at: new Date(NOW + LEASE_MS).toISOString(),
      });
      expect(await response.json()).toMatchObject({
        ok: true,
        data: { lock: { session_id: SESSION_ID, is_current_session: true } },
      });
    });
  });
});
