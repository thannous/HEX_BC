import { createHash, webcrypto } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("@/test/react-request-cache")).reactRequestCacheMock,
}));
vi.mock("@/lib/auth/tenant-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/tenant-context")>()),
  getAuthenticatedTenantContext: vi.fn(),
}));
vi.mock("@/lib/estimates/gating", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/estimates/gating")>()),
  evaluateEstimateSendGating: vi.fn(),
  evaluateEstimateSendPreview: vi.fn(),
  evaluateEstimateSendBlockers: vi.fn(),
}));

import { GET as getGatingRoute } from "@/app/api/estimates/[versionId]/gating/route";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { evaluateEstimateSendBlockers, evaluateEstimateSendGating, evaluateEstimateSendPreview } from "@/lib/estimates/gating";
import { loadApprovalSummaryItems } from "@/lib/estimates/approval-summary-server";
import { readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { readApprovalVersionAccess, readEditorVersionAccess, recordVersionWrite } from "@/lib/estimates/request-version-access";
import { getEstimateSendGating } from "@/lib/estimates/version-lifecycle-server";
import { listEstimateItemRows } from "@/lib/estimates/version-read-server";
import { withSupabaseReadClient } from "@/lib/supabase/read-scope";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";
import { runInRequestScope } from "@/test/react-request-cache";

// The affaire page's finish line runs the send gating and the order readiness once the approval projection settled:
// both check the editor's access to the same version.

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_VERSION_ID = "34343434-3434-4343-8343-343434343434";

function version(id: string) {
  return {
    id, tenant_id: TENANT_ID, project_id: PROJECT_ID, status: "draft", updated_at: "2026-03-01T09:00:00.000Z",
    content_revision: 4, margin_mode: "global", calc_engine_version: 1, approval_summary: null,
    estimate_projects: {
      id: PROJECT_ID, tenant_id: TENANT_ID, user_id: OWNER_ID, is_archived: false, name: "Affaire fictive",
      client_name: null,
    },
  };
}

function finishLineApi(options: { storedUpdatedAt?: string } = {}) {
  const api = createInMemoryRestApi(
    { estimate_versions: [version(VERSION_ID), version(OTHER_VERSION_ID)] },
    {
      "rpc/read_estimate_version_items": () => [],
      // The order readiness's unchanged check reads the stored version without its affaire.
      ...(options.storedUpdatedAt ? { estimate_versions: (url: URL, rows: Array<Record<string, unknown>>) => rows
        .filter((row) => `eq.${row.id}` === url.searchParams.get("id"))
        .map((row) => (url.searchParams.get("select") ?? "").includes("estimate_projects!inner")
          ? row : { ...row, updated_at: options.storedUpdatedAt }) } : {}),
    },
  );
  vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
    supabase: api.client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: "engineer", isTenantAdmin: false,
  } as never);
  vi.mocked(evaluateEstimateSendGating).mockResolvedValue({ blockingFlags: [], warningFlags: [] } as never);
  vi.mocked(evaluateEstimateSendPreview).mockResolvedValue({ items: [], gating: { blockingFlags: [], warningFlags: [] } } as never);
  /** The version access reads (the version with its affaire embedded), per version id and column list. */
  const accessReads = () => api.requests
    .filter((request) => request.table === "estimate_versions" &&
      (request.url.searchParams.get("select") ?? "").includes("estimate_projects!inner"))
    .map((request) => ({
      id: request.url.searchParams.get("id"),
      columns: (request.url.searchParams.get("select") ?? "").includes("approval_summary") ? "approval" : "editor",
    }));
  return { ...api, accessReads };
}

beforeEach(() => {
  vi.clearAllMocks();
});

function repeatingGets(row: Record<string, unknown>) {
  // Model Next's request deduplication: without an explicit signal a
  // second GET of the same URL can still answer the pre-write prices.
  const requests: string[] = [];
  const repeated = new Map<string, string>();
  const client = createClient("https://example.test", "test-anon", { global: { fetch: async (url, init) => {
    const key = String(url);
    const cached = !init?.signal ? repeated.get(key) : undefined;
    if (!cached) requests.push(key);
    const single = new Headers(init?.headers).get("accept")?.includes("vnd.pgrst.object");
    const body = cached ?? JSON.stringify(single ? row : [row]);
    if (!init?.signal) repeated.set(key, body);
    return new Response(body, { headers: { "content-type": "application/json", "content-range": "0-0/1" } });
  } } });
  return { client, requests };
}

describe("estimate items shared between approvals and the displayed revision", () => {
  it("rereads both access projections over HTTP after a version write, joining each later pair", async () => {
    const row = version(VERSION_ID);
    const { client, requests } = repeatingGets(row);
    vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
      supabase: client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: "engineer", isTenantAdmin: false,
    } as never);
    const access = () => Promise.all([readApprovalVersionAccess(VERSION_ID), readEditorVersionAccess(VERSION_ID)]);
    await runInRequestScope(async () => {
      const first = await access();
      expect(first.map(data => data.version.updated_at)).toEqual([row.updated_at, row.updated_at]);
      row.updated_at = "2026-03-01T10:00:00.000001Z";
      recordVersionWrite(VERSION_ID);
      const results = await Promise.all([access(), access()]);
      for (const result of results) expect(result.map(data => data.version.updated_at)).toEqual([row.updated_at, row.updated_at]);
    });
    expect(requests).toHaveLength(4);
  });

  it.each([
    { content_revision: 5 },
    { updated_at: "2026-03-01T10:00:00.123456Z" },
  ])("shares concurrent readers but reloads after a change %o", async change => {
    const current = version(VERSION_ID);
    const line = { id: "line", item_type: "line", title: "Avant", parent_id: null, position: 1 };
    const { client, requests } = repeatingGets(line);
    const input = { supabase: client as never, tenantId: TENANT_ID, versionId: VERSION_ID };
    const read = () => readAllEstimateItems({ ...input, revision: current });

    await runInRequestScope(async () => {
      const [approval, copy] = await Promise.all([
        loadApprovalSummaryItems({ context: input as never, version: current }), read(),
      ]);
      expect(requests).toHaveLength(1);
      expect(approval[0].title).toBe("Avant");
      copy.pop();
      expect((await read())[0].title).toBe("Avant");

      Object.assign(current, change);
      line.title = "Après";
      const [page, blockers] = await Promise.all([read(), read()]);
      expect(page[0].title).toBe("Après");
      expect(blockers[0].title).toBe("Après");
      expect(requests).toHaveLength(2);
      await readAllEstimateItems({ ...input, revision: current, fresh: true });
      expect(requests).toHaveLength(3);
      await read();
      expect(requests).toHaveLength(3);
    });

    await runInRequestScope(read);
    expect(requests).toHaveLength(4);
  });

  it("does not evict a newer read when a superseded request fails", async () => {
    let attempts = 0;
    const { client, requests } = createInMemoryRestApi({}, {
      "rpc/read_estimate_version_items": () => ++attempts === 1
        ? new Response(JSON.stringify({ code: "40001", message: "ancienne lecture" }), { status: 400 })
        : [{ id: "line", title: "À jour" }],
    });
    const read = (content_revision: number) => readAllEstimateItems({
      supabase: client as never, tenantId: TENANT_ID, versionId: VERSION_ID, revision: { content_revision },
    });
    await runInRequestScope(async () => {
      await Promise.all([expect(read(1)).rejects.toThrow(), read(2)]);
      expect((await read(2))[0].title).toBe("À jour");
    });
    expect(requests).toHaveLength(2);
  });
});

describe("GET estimate send gating version access", () => {
  function request(query = "", digest?: string) {
    return getGatingRoute(new Request(`https://example.test/api/estimates/${VERSION_ID}/gating${query}`, {
      headers: digest ? { "X-Estimate-Line-Set": digest } : undefined,
    }), {
      params: Promise.resolve({ versionId: VERSION_ID }),
    });
  }

  it.each([
    { content_revision: 5 }, { status: "sent" }, { updated_at: "2026-03-01T10:00:00.123456Z" },
  ])("rejects a preview computed across a concurrent change %o", async change => {
    const row = version(VERSION_ID);
    const { client } = createInMemoryRestApi({ estimate_versions: [row] });
    vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
      supabase: client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: "engineer", isTenantAdmin: false,
    } as never);
    vi.mocked(evaluateEstimateSendPreview).mockImplementationOnce(async () => {
      Object.assign(row, change);
      return {
        items: [], gating: { canSend: true, checkedAt: row.updated_at, stalePriceDays: 30, blockingFlags: [], warningFlags: [] },
      };
    });
    const response = await request("", "a".repeat(64));
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain("canSend");
  });

  it("ignores an invalid line set and keeps ordinary reads private", async () => {
    const row = version(VERSION_ID);
    const { client } = createInMemoryRestApi({ estimate_versions: [row] });
    vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
      supabase: client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: "engineer", isTenantAdmin: false,
    } as never);
    // A save during the control: the read by line set would answer 409, the ordinary read reports the new revision.
    vi.mocked(evaluateEstimateSendPreview).mockImplementationOnce(async () => {
      Object.assign(row, { updated_at: "2026-03-01T10:00:00.123456Z" });
      return { items: [], gating: { canSend: true, checkedAt: row.updated_at, stalePriceDays: 30, blockingFlags: [], warningFlags: [] } };
    });
    const response = await request("", "a".repeat(65));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(evaluateEstimateSendPreview).toHaveBeenCalledOnce();
    expect(evaluateEstimateSendGating).not.toHaveBeenCalled();
    expect((await response.json()).data.gating).toMatchObject({ draft: true, versionUpdatedAt: row.updated_at });
  });

  it("only packs flags from the same authorized snapshot and rechecks the revision", async () => {
    const { requests } = finishLineApi();
    const ids = Array.from({ length: 133 }, (_, i) => "77777777-7777-4777-8777-" + String(i).padStart(12, "0"));
    const items = ids.map(id => ({ id, item_type: "line" }));
    const digest = createHash("sha256").update(JSON.stringify([VERSION_ID, ids])).digest("hex");
    const flag = { key: "missing_price", severity: "blocking", label: "Prix", description: "À corriger", count: ids.length };
    const gating = {
      canSend: false, checkedAt: version(VERSION_ID).updated_at, stalePriceDays: 30,
      blockingFlags: [{ ...flag, item_ids: ids }], warningFlags: [],
    };
    vi.mocked(evaluateEstimateSendPreview).mockResolvedValue({ items: items.reverse(), gating } as never);
    vi.stubGlobal("crypto", webcrypto);
    try {
      const response = await request("", digest);
      expect(response.status).toBe(200);
      expect(response.headers.get("Vary")).toContain("X-Estimate-Line-Set");
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await response.json()).toEqual({ ok: true, data: { lineSet: digest, byLine: {
        ...gating, versionUpdatedAt: version(VERSION_ID).updated_at, draft: true,
        blockingFlags: [{ ...flag, lineMask: "f".repeat(33) + "1" }],
      } } });
      expect(requests.map(r => r.table)).toEqual(["estimate_versions", "estimate_versions"]);
      expect(requests.at(-1)?.url.searchParams.get("select")).toBe("updated_at,status,content_revision");
      expect(evaluateEstimateSendPreview).toHaveBeenCalledWith(expect.objectContaining({
        version: expect.objectContaining({ id: VERSION_ID }), tenantId: TENANT_ID,
      }));
      const stale = await request("", "0".repeat(64));
      expect((await stale.json()).data).toEqual({ gating: { ...gating, draft: true, versionUpdatedAt: version(VERSION_ID).updated_at } });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["engineer", "admin"] as const)("reads the draft panel for a permitted %s and keeps the revision check", async tenantRole => {
    const row = version(VERSION_ID);
    const { client, requests } = createInMemoryRestApi({ estimate_versions: [row] });
    vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
      supabase: client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole, isTenantAdmin: tenantRole === "admin",
    } as never);
    vi.mocked(evaluateEstimateSendBlockers).mockResolvedValueOnce({ checkedAt: row.updated_at, blockers: [] });
    const response = await request("?view=blockers");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: {
      versionId: VERSION_ID, versionUpdatedAt: row.updated_at, draft: true, checkedAt: row.updated_at, blockers: [],
    } });
    expect(requests.at(-1)?.url.searchParams.get("select")).toBe("updated_at,status,content_revision");
    expect(evaluateEstimateSendGating).not.toHaveBeenCalled();
  });

  it.each([
    { role: "viewer", status: "draft" },
    { role: "engineer", status: "sent" },
  ])("does not read correction links outside the delivery panel ($role, $status)", async ({ role, status }) => {
    const { client } = createInMemoryRestApi({ estimate_versions: [{ ...version(VERSION_ID), status }] });
    vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
      supabase: client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: role, isTenantAdmin: false,
    } as never);
    expect((await request("?view=blockers")).status).toBe(403);
    expect(evaluateEstimateSendBlockers).not.toHaveBeenCalled();
  });

  it.each([
    { updated_at: "2026-03-01T10:00:00.123456Z" },
    { content_revision: 5 },
  ])("never attaches correction titles to a newer revision %o", async change => {
    const row = version(VERSION_ID);
    const { client } = createInMemoryRestApi({ estimate_versions: [row] });
    vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
      supabase: client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: "engineer", isTenantAdmin: false,
    } as never);
    vi.mocked(evaluateEstimateSendBlockers).mockImplementationOnce(async () => {
      Object.assign(row, change);
      return { checkedAt: row.updated_at, blockers: [{ key: "missing_price", label: "Ancien", description: "Ancien", target: null }] };
    });
    const response = await request("?view=blockers");
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain("Ancien");
  });

  it("returns the revision and sent status saved while gating was running", async () => {
    const row = version(VERSION_ID);
    const { client, requests } = createInMemoryRestApi({ estimate_versions: [version(OTHER_VERSION_ID), row] });
    vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
      supabase: client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: "engineer", isTenantAdmin: false,
    } as never);
    vi.mocked(evaluateEstimateSendPreview).mockImplementationOnce(async () => {
      Object.assign(row, { status: "sent", updated_at: "2026-03-01T10:00:00.123456Z" });
      return { items: [], gating: { canSend: true, checkedAt: row.updated_at, stalePriceDays: 30, blockingFlags: [], warningFlags: [] } };
    });

    const response = await request();
    expect(response.status).toBe(200);
    expect(vi.mocked(evaluateEstimateSendGating)).not.toHaveBeenCalled();
    expect(vi.mocked(evaluateEstimateSendPreview).mock.calls[0][0]).toMatchObject({
      tenantId: TENANT_ID, version: { id: VERSION_ID },
    });
    expect(await response.json()).toMatchObject({ data: { gating: { versionUpdatedAt: row.updated_at, draft: false } } });
    const reread = requests.at(-1)!;
    expect([reread.table, ...["id", "tenant_id", "select"].map(key => reread.url.searchParams.get(key))])
      .toEqual(["estimate_versions", `eq.${VERSION_ID}`, `eq.${TENANT_ID}`, "updated_at,status,content_revision"]);
  });

  it.each([
    { name: "no row", rows: [] },
    { name: "another tenant", rows: [{ ...version(VERSION_ID), tenant_id: "another-tenant" }] },
    { name: "another owner", rows: [{
      ...version(VERSION_ID), estimate_projects: { ...version(VERSION_ID).estimate_projects, user_id: "another-owner" },
    }] },
  ])("returns the same 404 for an absent or inaccessible version ($name)", async ({ rows }) => {
    const { client } = createInMemoryRestApi({ estimate_versions: rows });
    vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
      supabase: client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: "engineer", isTenantAdmin: false,
    } as never);

    const response = await request();
    expect(response.status).toBe(404);
    expect((await request("?view=blockers")).status).toBe(404);
    expect((await request("", "a".repeat(64))).status).toBe(404);
    expect(evaluateEstimateSendPreview).not.toHaveBeenCalled();
    expect(evaluateEstimateSendBlockers).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({
      ok: false, error: { code: "NOT_FOUND", message: "Version de chiffrage introuvable." },
    });
    expect(evaluateEstimateSendGating).not.toHaveBeenCalled();
  });

  it("logs the database error only on the server when the access query fails", async () => {
    const databaseError = {
      code: "57014", message: "private database error", details: "private table detail", hint: "private hint",
    };
    const { client, requests } = createInMemoryRestApi({}, {
      estimate_versions: () => Response.json(databaseError, { status: 500 }),
    });
    vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
      supabase: client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: "engineer", isTenantAdmin: false,
    } as never);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const response = await request();
      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toEqual({
        ok: false, error: { code: "INTERNAL_ERROR", message: "Impossible de vérifier l’accès au chiffrage." },
      });
      expect(log).toHaveBeenCalledExactlyOnceWith("estimate_version_access_read_failed", expect.objectContaining(databaseError));
      expect(evaluateEstimateSendGating).not.toHaveBeenCalled();
      expect(requests.map(({ table, url }) => [table, url.searchParams.get("id"), url.searchParams.get("tenant_id")]))
        .toEqual([["estimate_versions", `eq.${VERSION_ID}`, `eq.${TENANT_ID}`]]);
    } finally {
      log.mockRestore();
    }
  });
});

describe("the finish line's version access in one server request", () => {
  it("checks the version once for the send gating and the order readiness", async () => {
    const { accessReads } = finishLineApi();

    const [reading] = await runInRequestScope(() => Promise.all([
      getEstimateSendGating(VERSION_ID),
      listEstimateItemRows(VERSION_ID),
    ]));

    expect(vi.mocked(evaluateEstimateSendPreview)).not.toHaveBeenCalled();
    expect(reading.gating).toMatchObject({ draft: true, versionUpdatedAt: version(VERSION_ID).updated_at });
    expect(accessReads()).toEqual([{ id: `eq.${VERSION_ID}`, columns: "editor" }]);
    expect(vi.mocked(evaluateEstimateSendGating).mock.calls[0][0]).toMatchObject({
      tenantId: TENANT_ID,
      version: { id: VERSION_ID, content_revision: 4 },
      project: { id: PROJECT_ID, user_id: OWNER_ID },
    });
  });

  it("keeps the order readiness refusing a version that changed since the read it shares", async () => {
    finishLineApi({ storedUpdatedAt: "2026-03-01T09:05:00.000Z" });

    await expect(runInRequestScope(() => listEstimateItemRows(VERSION_ID)))
      .rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
  });

  it("shares no access between versions, with the approval side or with a background client", async () => {
    const { client, accessReads } = finishLineApi();

    await runInRequestScope(() => Promise.all([
      getEstimateSendGating(VERSION_ID),
      listEstimateItemRows(OTHER_VERSION_ID),
      readApprovalVersionAccess(VERSION_ID),
    ]));
    expect(accessReads()).toHaveLength(3);
    expect(accessReads()).toEqual(expect.arrayContaining([
      { id: `eq.${VERSION_ID}`, columns: "editor" },
      { id: `eq.${OTHER_VERSION_ID}`, columns: "editor" },
      { id: `eq.${VERSION_ID}`, columns: "approval" },
    ]));

    const before = accessReads().length;
    await runInRequestScope(() => withSupabaseReadClient(client as never, () => Promise.all([
      getEstimateSendGating(VERSION_ID),
      listEstimateItemRows(VERSION_ID),
    ])));
    expect(accessReads().length - before).toBe(2);
  });
});
