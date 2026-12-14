import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/tenant-context")>()),
  getAuthenticatedContext: vi.fn(),
}));

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { createInMemoryRestApi, type InMemoryRestHandler } from "@/test/in-memory-rest-api";
import { fetchAffaireRegisterScopeOptions } from "./register-scope-server";

const tenantId = "22222222-2222-4222-8222-222222222222";
const projectId = "44444444-4444-4444-8444-444444444444";
const versionId = "55555555-5555-4555-8555-555555555555";
const ownerId = "33333333-3333-4333-8333-333333333333";
const resource = "rpc/read_estimate_version_items";

function fixture(answer: InMemoryRestHandler, tenant = tenantId) {
  const api = createInMemoryRestApi({
    estimate_projects: [{ id: projectId, tenant_id: tenant, user_id: ownerId, is_archived: false }],
  }, { [resource]: answer, "rpc/read_role_policy": () => Response.json(null) });
  vi.mocked(getAuthenticatedContext).mockResolvedValue({
    supabase: api.client, userId: ownerId, tenantId, tenantRole: "engineer", isTenantAdmin: false,
  } as never);
  return api.requests;
}

describe("fetchAffaireRegisterScopeOptions", () => {
  it("numbers every child across page boundaries and breaks ties by id within the authorized version", async () => {
    const lot = { id: "lot", title: " Chaufferie ", item_type: "section", position: 0, parent_id: null };
    const lines = Array.from({ length: 1_001 }, (_, i) => ({
      id: String(i).padStart(4, "0"), title: `Ligne ${i}`, item_type: "line", position: 1, parent_id: lot.id,
    }));
    const requests = fixture(() => [lot, ...lines]);
    const options = await fetchAffaireRegisterScopeOptions({ projectId, versionId });

    expect(options.lots).toEqual([{ id: lot.id, label: "01 - Chaufferie" }]);
    expect(options.lines).toHaveLength(1_001);
    expect(options.lines.at(-1)).toEqual({ id: "1000", label: "01.1001 - Ligne 1000" });
    const pages = requests.filter((request) => request.table === resource);
    expect(pages.map(({ url }) => url.searchParams.get("offset"))).toEqual(["0", "500", "1000"]);
    for (const { method, url } of pages) {
      expect(method).toBe("GET");
      expect(url.searchParams.get("p_tenant_id")).toBe(tenantId);
      expect(url.searchParams.get("p_version_id")).toBe(versionId);
      expect(url.searchParams.get("order")).toBe("position.asc,id.asc");
      expect(url.searchParams.get("select")).toBe("id,title,item_type,parent_id,position");
      expect(url.searchParams.get("item_type")).toBe("in.(section,line)");
    }
    expect(requests.map(({ table }) => table)).not.toContain("estimate_items");
  });

  it("does not read options for another tenant's project", async () => {
    const requests = fixture(() => [], ownerId);
    await expect(fetchAffaireRegisterScopeOptions({ projectId, versionId })).rejects.toMatchObject({ status: 404 });
    expect(requests.map(({ table }) => table)).toEqual(["rpc/read_role_policy", "estimate_projects"]);
  });

  it.each([
    { name: "repeated row", response: () => [{ id: 1 }, { id: 1 }] },
    { name: "truncated page", response: () => new Response('[{"id":1}]', { headers: { "content-range": "0-0/2" } }) },
    { name: "denied", response: () => new Response(null, { status: 403 }) },
  ])("rejects a $name instead of offering an incomplete list", async ({ response }) => {
    fixture(response);
    await expect(fetchAffaireRegisterScopeOptions({ projectId, versionId })).rejects.toThrow();
  });
});
