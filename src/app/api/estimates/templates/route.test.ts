import { expect, it, vi } from "vitest";
import { POST } from "./route";

const { eq, rpc, from } = vi.hoisted(() => ({ eq: vi.fn(), rpc: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/estimates/server-context", async original => ({
  ...await original<typeof import("@/lib/estimates/server-context")>(),
  getAuthenticatedContext: async () => ({ tenantId: "demo", tenantRole: "admin", supabase: { rpc, from } }),
}));
const sourceVersionId = "11111111-1111-4111-8111-111111111111";

it.each([
  ["estimate_template_items_check1", true],
  ["estimate_template_items_check1", false],
  ["another_check", true],
] as const)("identifies a line without a unit price only for %s (visible: %s)", async (constraint, visible) => {
  vi.clearAllMocks();
  rpc.mockResolvedValue({ error: { code: "23514", message: `violates check constraint "${constraint}"` } });
  const query = { is: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), eq: eq.mockReturnThis(), limit: vi.fn().mockResolvedValue({
    data: visible ? [{ title: "Vanne fictive" }] : [], error: null,
  }) };
  from.mockReturnValue(query);
  const response = await POST(new Request("http://localhost/api/estimates/templates", {
    method: "POST", body: JSON.stringify({ sourceVersionId, name: "Lot fictif" }),
  }));
  const body = await response.json();
  expect(rpc).toHaveBeenCalledOnce();
  if (constraint === "another_check") {
    expect(from).not.toHaveBeenCalled();
    expect(response.ok).toBe(false);
    return;
  }
  if (!visible) {
    expect(body.error.message).toBe("Impossible de créer le template.");
    return;
  }
  expect(body.error.message).toContain("Vanne fictive");
  expect(response.status).toBe(400);
  expect(from).toHaveBeenCalledWith("estimate_items");
  expect(eq).toHaveBeenCalledWith("tenant_id", "demo");
  expect(eq).toHaveBeenCalledWith("version_id", sourceVersionId);
  expect(query.is).toHaveBeenCalledWith("pu_ht_cents", null);
});
