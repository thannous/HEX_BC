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
}));

import { GET as getGatingRoute } from "@/app/api/estimates/[versionId]/gating/route";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { evaluateEstimateSendGating } from "@/lib/estimates/gating";
import { readApprovalVersionAccess } from "@/lib/estimates/request-version-access";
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

describe("GET estimate send gating version access", () => {
  function request() {
    return getGatingRoute(new Request(`https://example.test/api/estimates/${VERSION_ID}/gating`), {
      params: Promise.resolve({ versionId: VERSION_ID }),
    });
  }

  it("returns the revision and sent status saved while gating was running", async () => {
    const row = version(VERSION_ID);
    const { client, requests } = createInMemoryRestApi({ estimate_versions: [version(OTHER_VERSION_ID), row] });
    vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
      supabase: client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: "engineer", isTenantAdmin: false,
    } as never);
    vi.mocked(evaluateEstimateSendGating).mockImplementationOnce(async () => {
      Object.assign(row, { status: "sent", updated_at: "2026-03-01T10:00:00.123456Z" });
      return { canSend: true, checkedAt: row.updated_at, stalePriceDays: 30, blockingFlags: [], warningFlags: [] };
    });

    const response = await request();
    expect(response.status).toBe(200);
    expect(vi.mocked(evaluateEstimateSendGating).mock.calls[0][0]).toMatchObject({
      preview: true, tenantId: TENANT_ID, version: { id: VERSION_ID },
    });
    expect(await response.json()).toMatchObject({ data: { gating: { versionUpdatedAt: row.updated_at, draft: false } } });
    const reread = requests.at(-1)!;
    expect([reread.table, ...["id", "tenant_id", "select"].map(key => reread.url.searchParams.get(key))])
      .toEqual(["estimate_versions", `eq.${VERSION_ID}`, `eq.${TENANT_ID}`, "updated_at,status"]);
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

    expect(vi.mocked(evaluateEstimateSendGating).mock.calls[0][0].preview).not.toBe(true);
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
