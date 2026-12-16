import { expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "example.test:8443", "x-forwarded-proto": "https" }) }));
vi.mock("@/lib/assistant/model", async (original) => ({ ...await original<object>(), assertAssistantRequest: vi.fn() }));
vi.mock("@/lib/auth/tenant-context", () => {
  const current = vi.fn();
  return { getAuthenticatedContext: current, getAuthenticatedTenantContext: current };
});

import { assertAssistantRequest } from "@/lib/assistant/model";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";

import { prepareAssistantMaterialFromPage } from "./assistant-workflows";

const TENANT = "6c3f0000-0000-4000-8000-000000000001";
const USER = "6c3f0000-0000-4000-8000-000000000002";
const AFFAIRE = "6c3f0000-0000-4000-8000-000000000003";

it("prepares a WebMCP draft whose figures all stay to check: the server knows no words of the request", async () => {
  const api = createInMemoryRestApi({
    estimate_projects: [{ id: AFFAIRE, tenant_id: TENANT, user_id: USER, name: "Affaire fictive", is_archived: false }],
    material_request_technicians: [],
  });
  vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
    userId: USER, tenantId: TENANT, tenantRole: "engineer", supabase: api.client,
  } as never);
  const result = await prepareAssistantMaterialFromPage({ userId: USER, tenantId: TENANT }, AFFAIRE, {
    intention: "nouvelle_demande", lines: [{ productType: "Coude 12 DN 50", quantity: 12, unit: "u", dimension: "DN 50" }],
  });
  expect(assertAssistantRequest).toHaveBeenCalledWith("example.test:8443", "https");
  expect(result).toEqual({ ok: true, data: { draft: {
    lines: [{
      productType: "Coude 12 DN 50", quantity: 12, unit: "u", dimension: "DN 50", check: { quantity: "not_found", dimension: "not_found" },
    }],
    urgent: false, neededOn: null, technicianId: null, technicianName: null,
  } } });
  expect(api.requests.some(({ table }) => table.startsWith("rpc/"))).toBe(false);
});
