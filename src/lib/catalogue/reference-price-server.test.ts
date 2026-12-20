import { beforeEach, describe, expect, it, vi } from "vitest";
const { contextMock } = vi.hoisted(() => ({ contextMock: vi.fn() }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedTenantContext: contextMock }));
import { referencePriceActionSchema } from "./reference-price-schemas";
import { actOnReferencePrice } from "./reference-price-server";
const product = "00000000-0000-4000-8000-000000000006";
const tenant = "00000000-0000-4000-8000-000000000001";
describe("reference price server boundaries", () => {
  const rpc = vi.fn();
  const from = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    contextMock.mockResolvedValue({ supabase: { rpc, from }, tenantId: tenant, isTenantAdmin: true });
  });
  it.each([undefined, null, "included", "excluded"])("validates the submitted filter %s without editing any offer", async transport => {
    const input = referencePriceActionSchema.parse({
      action: "validate", product_id: product, quantity: 10, transport_mode: transport, fingerprint: "a".repeat(32),
    });
    rpc.mockResolvedValue({ data: {}, error: null });
    await actOnReferencePrice(input);
    expect(rpc).toHaveBeenCalledWith("validate_product_reference_price", expect.objectContaining({
      p_product_id: product, p_quantity: 10, p_transport_mode: transport === null ? "any" : transport ?? null,
    }));
    expect(from).not.toHaveBeenCalled();
  });

  it("scopes transport updates to tenant, product and the observed version", async () => {
    const query = { update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: { id: product }, error: null }) };
    from.mockReturnValue(query);
    const answer = await actOnReferencePrice({ action: "set-transport", product_id: product, offer_id: product, transport_mode: "included", expected_updated_at: "2026-09-06T12:00:00Z" });
    expect(from.mock.calls).toEqual([["supplier_pricebook"]]);
    expect(query.update.mock.calls).toEqual([[{ transport_mode: "included" }]]);
    expect(answer).toEqual({ offer_id: product });
    expect(query.eq.mock.calls).toEqual([["id", product], ["tenant_id", tenant], ["product_id", product], ["updated_at", "2026-09-06T12:00:00Z"]]);
  });
  it("answers a conflict when the offer changed since it was read", async () => {
    from.mockReturnValue({ update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) });
    await expect(actOnReferencePrice({ action: "set-transport", product_id: product, offer_id: product, transport_mode: "included", expected_updated_at: "2026-09-06T12:00:00Z" }))
      .rejects.toMatchObject({ status: 409 });
  });
});
