import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("@/test/react-request-cache")).reactRequestCacheMock,
}));
vi.mock("@/lib/auth/tenant-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/tenant-context")>()),
  getAuthenticatedTenantContext: vi.fn(),
}));

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { fetchVersionZeroDraftSummary } from "@/lib/estimates/version-zero-drafts";
import { withSupabaseReadClient } from "@/lib/supabase/read-scope";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";
import { runInRequestScope } from "@/test/react-request-cache";

// The approval summary (before its projection write) and the send gating (after it) both ask for the V0 summary.

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_VERSION_ID = "34343434-3434-4343-8343-343434343434";
const DRAFT_ID = "55555555-5555-4555-8555-555555555555";
const LOT_ID = "66666666-6666-4666-8666-666666666666";

function version(id: string) {
  return {
    id, tenant_id: TENANT_ID, project_id: PROJECT_ID, status: "draft", margin_multiplier: 1, tax_rate_bp: 2000,
    updated_at: "2026-03-01T09:00:00.000Z", calc_engine_version: 1,
    estimate_projects: {
      id: PROJECT_ID, tenant_id: TENANT_ID, user_id: OWNER_ID, is_archived: false, name: "Affaire fictive",
      reference: null, client_name: null, notes: null,
    },
  };
}

function versionZeroApi(items: Record<string, unknown>[] = [], failure?: Response) {
  const api = createInMemoryRestApi({
    estimate_versions: [version(VERSION_ID), version(OTHER_VERSION_ID)],
    affaire_briefs: [],
    estimate_items: items,
    // An active draft whose every line is reviewed: reading it moves its status to ready_for_version.
    estimate_version_zero_drafts: [{
      id: DRAFT_ID, tenant_id: TENANT_ID, version_id: VERSION_ID, status: "ia_a_revoir",
      created_at: "2026-03-02T09:00:00.000Z", materialized_at: null, selected_lots: ["Gros oeuvre"], summary: {},
    }],
    estimate_version_zero_lots: [{
      id: LOT_ID, tenant_id: TENANT_ID, draft_id: DRAFT_ID, lot_key: "gros-oeuvre", lot_label: "Gros oeuvre",
      lot_order: 1, status: "complete", confidence: 0.8, provenance: {}, metadata: {}, risk_signals: [],
    }],
    estimate_version_zero_lines: [{
      id: "77777777-7777-4777-8777-777777777777", tenant_id: TENANT_ID, draft_id: DRAFT_ID, lot_id: LOT_ID,
      line_order: 1, review_status: "accepted", confidence: 0.8, proposed_title: "Dalle fictive",
      proposed_description: null, proposed_quantity: 12, proposed_unit: "m2", edited_title: null,
      edited_description: null, edited_quantity: null, edited_unit: null, provenance: {}, facts: [], hypotheses: [],
      inferences: [], missing_signals: [], metadata: {}, materialized_estimate_item_id: null,
    }],
  }, failure ? { estimate_items: () => failure } : {});
  vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
    supabase: api.client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: "engineer", isTenantAdmin: false,
  } as never);
  return api;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("fetchVersionZeroDraftSummary in one server request", () => {
  it("reads and refreshes the V0 of a version once for the approval summary and the send gating", async () => {
    const { requests } = versionZeroApi();

    const [approvalSide, gatingSide] = await runInRequestScope(() => Promise.all([
      fetchVersionZeroDraftSummary({ versionId: VERSION_ID }),
      fetchVersionZeroDraftSummary({ versionId: VERSION_ID }),
    ]));

    expect(requests.map((request) => `${request.method} ${request.table}`).sort()).toEqual([
      "GET affaire_briefs",
      "GET estimate_items",
      "GET estimate_version_zero_drafts",
      "GET estimate_version_zero_lines",
      "GET estimate_version_zero_lots",
      "GET estimate_versions",
      "PATCH estimate_version_zero_drafts",
    ]);
    expect(approvalSide.isVersionEmpty).toBe(true);
    expect(approvalSide.activeDraft).toMatchObject({ id: DRAFT_ID, status: "ready_for_version", counts: { accepted: 1 } });
    expect(gatingSide).toEqual(approvalSide);
  });

  it("asks for just one id in the version, including sections, without consulting other versions or tenants", async () => {
    const { requests } = versionZeroApi([
      { tenant_id: OWNER_ID, version_id: OTHER_VERSION_ID, item_type: "line", id: LOT_ID },
      ...Array.from({ length: 1_500 }, (_, index) => ({
        tenant_id: TENANT_ID, version_id: VERSION_ID, item_type: "section", id: String(index),
      })),
    ]);
    const [populated, empty] = await runInRequestScope(() => Promise.all([
      fetchVersionZeroDraftSummary({ versionId: VERSION_ID }),
      fetchVersionZeroDraftSummary({ versionId: OTHER_VERSION_ID }),
    ]));
    expect(populated).toMatchObject({ isVersionEmpty: false, canGenerate: false });
    expect(empty.isVersionEmpty).toBe(true);
    const reads = requests.filter((request) => request.table === "estimate_items");
    expect(reads).toHaveLength(2);
    expect(reads.map(({ url }) => url.searchParams.get("version_id")).sort()).toEqual(
      [`eq.${VERSION_ID}`, `eq.${OTHER_VERSION_ID}`].sort(),
    );
    for (const { method, url } of reads) {
      expect(method).toBe("GET");
      expect(url.searchParams.get("tenant_id")).toBe(`eq.${TENANT_ID}`);
      expect(url.searchParams.get("select")).toBe("id");
      expect(url.searchParams.get("limit")).toBe("1");
    }
  });

  it.each([403, 204])("does not treat an unavailable list as an empty version (%i)", async (status) => {
    const { requests } = versionZeroApi([], new Response(null, { status }));
    await expect(runInRequestScope(() => fetchVersionZeroDraftSummary({ versionId: VERSION_ID }))).rejects.toThrow();
    expect(requests.some(({ method }) => method === "PATCH")).toBe(false);
  });

  it("shares no V0 summary between versions or with a background client", async () => {
    const { client, requests } = versionZeroApi();
    const versionReads = () => requests.filter((request) => request.table === "estimate_versions").map((request) =>
      request.url.searchParams.get("id"));

    const [first, other] = await runInRequestScope(() => Promise.all([
      fetchVersionZeroDraftSummary({ versionId: VERSION_ID }),
      fetchVersionZeroDraftSummary({ versionId: OTHER_VERSION_ID }),
    ]));
    expect(versionReads().sort()).toEqual([`eq.${VERSION_ID}`, `eq.${OTHER_VERSION_ID}`].sort());
    expect(first.activeDraft?.id).toBe(DRAFT_ID);
    expect(other).toMatchObject({ versionId: OTHER_VERSION_ID, activeDraft: null });

    requests.length = 0;
    await runInRequestScope(() => withSupabaseReadClient(client as never, () => Promise.all([
      fetchVersionZeroDraftSummary({ versionId: OTHER_VERSION_ID }),
      fetchVersionZeroDraftSummary({ versionId: OTHER_VERSION_ID }),
    ])));
    expect(versionReads()).toHaveLength(2);
  });
});
