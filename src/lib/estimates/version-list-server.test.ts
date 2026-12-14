import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/tenant-context")>()),
  getAuthenticatedTenantContext: vi.fn(),
}));

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";
import { listEstimateProjectVersions } from "./version-list-server";

const tenantId = "22222222-2222-4222-8222-222222222222";
const projectId = "44444444-4444-4444-8444-444444444444";
const owner = "33333333-3333-4333-8333-333333333333";
const editor = "55555555-5555-4555-8555-555555555555";
const hidden = "66666666-6666-4666-8666-666666666666";

function fixture(userId = owner, role = "admin", audit: boolean | "unknown" = false) {
  const versions = [
    { id: "v4", actor: [{ record_id: "v4", user_id: editor }] },
    { id: "v3", actor: [] },
    { id: "v2", actor: [{ record_id: "v2", user_id: hidden }] },
    { id: "v1", actor: [{ record_id: "v4", user_id: editor }] },
  ];
  const api = createInMemoryRestApi({
    estimate_projects: [{ id: projectId, tenant_id: tenantId, user_id: owner }],
    profiles: [{ id: owner, full_name: " Camille " }, { id: editor, full_name: "Lou" }],
  }, {
    estimate_versions: (url) => {
      const params = url.searchParams;
      if (params.get("select") === "version_number") return [{ version_number: 2 }];
      if (params.get("version_number") === "gt.2") return versions.slice(0, 2);
      return params.has("actor.limit") ? versions : versions.map(({ id }) => ({ id }));
    },
    "rpc/has_tenant_role": () => audit === "unknown"
      ? Response.json({ code: "42501", message: "no execute" }, { status: 403 })
      : Response.json(audit),
  });
  vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
    supabase: api.client, userId, tenantId, tenantRole: role, isTenantAdmin: role === "admin",
  } as never);
  return api.requests;
}

describe("listEstimateProjectVersions", () => {
  it("requests one visible editor per version and preserves missing, hidden and mismatched authors", async () => {
    const requests = fixture();
    const result = await listEstimateProjectVersions({ projectId, page: 1, pageSize: 4 });

    expect(result.items.map((row) => row.author_name)).toEqual(["Lou", "Camille", null, "Camille"]);
    expect(result.pagination).toMatchObject({ page: 1, page_size: 4, total_count: 4 });
    expect(requests.map(({ table }) => table)).not.toContain("audit_logs");
    expect(requests.map(({ table }) => table)).not.toContain("rpc/has_tenant_role");
    const pages = requests.filter((request) => request.table === "estimate_versions" && request.method === "GET");
    expect(pages).toHaveLength(1);
    const query = pages[0].url.searchParams;
    expect(query.get("select")).toContain("actor:audit_logs!audit_logs_estimate_version_id_fkey(record_id,user_id)");
    expect(query.get("tenant_id")).toBe(`eq.${tenantId}`);
    expect(query.get("project_id")).toBe(`eq.${projectId}`);
    expect(query.get("actor.tenant_id")).toBe(`eq.${tenantId}`);
    expect(query.get("actor.table_name")).toBe("eq.estimate_versions");
    expect(query.get("actor.user_id")).toBe("not.is.null");
    expect(query.get("actor.order")).toBe("created_at.desc,id.desc");
    expect(query.get("actor.limit")).toBe("1");
    expect(query.get("limit")).toBe("4");
  });

  it.each(["engineer", "director"])("omits invisible audit rows for a %s and fetches only the owner", async (role) => {
    const requests = fixture(owner, role);
    const result = await listEstimateProjectVersions({ projectId, anchorVersionId: "v2" });

    expect(result.items.map((row) => row.author_name)).toEqual(Array(4).fill("Camille"));
    expect(result.pagination).toMatchObject({ page: 1, total_count: 4, total_pages: 1 });
    const check = requests.filter((request) => request.table === "rpc/has_tenant_role");
    expect(check).toHaveLength(1);
    expect(check[0].method).toBe("GET");
    expect(check[0].url.searchParams.get("target_tenant_id")).toBe(tenantId);
    expect(check[0].url.searchParams.get("allowed_roles")).toBe("{admin}");
    expect(requests.some(({ url }) => url.searchParams.has("version_number"))).toBe(false);
    expect(requests.some(({ url }) => url.searchParams.toString().includes("audit_logs") ||
      [...url.searchParams.keys()].some((key) => key.startsWith("actor.")))).toBe(false);
    expect(requests.find(({ table }) => table === "profiles")?.url.searchParams.get("id")).toBe(`in.(${owner})`);
  });

  it.each([true, "unknown"] as const)("keeps RLS in charge of audit names for admin claims or a failed check (%s)", async (audit) => {
    const requests = fixture(owner, "engineer", audit);
    const result = await listEstimateProjectVersions({ projectId });

    expect(requests.some(({ url }) => url.searchParams.has("actor.limit"))).toBe(true);
    expect(result.items.map((row) => row.author_name)).toEqual(["Lou", "Camille", null, "Camille"]);
  });

  it("counts newer versions only when the anchor can actually change pages", async () => {
    const one = fixture();
    await listEstimateProjectVersions({ projectId, pageSize: 4, anchorVersionId: "v2" });
    expect(one.some(({ url }) => url.searchParams.has("version_number"))).toBe(false);

    const several = fixture();
    const result = await listEstimateProjectVersions({ projectId, pageSize: 2, anchorVersionId: "v2" });
    expect(several.some(({ url }) => url.searchParams.get("version_number") === "gt.2")).toBe(true);
    expect(result.pagination).toMatchObject({ page: 2, total_count: 4, total_pages: 2 });
    expect(result.items.map((row) => row.id)).toEqual(["v2", "v1"]);
  });

  it("never fetches editors before verifying access to the project", async () => {
    const requests = fixture(editor, "engineer");
    await expect(listEstimateProjectVersions({ projectId })).rejects.toMatchObject({ status: 404 });
    expect(requests.some((request) => request.url.searchParams.has("actor.limit"))).toBe(false);
    expect(requests.map(({ table }) => table)).not.toContain("profiles");
  });
});
