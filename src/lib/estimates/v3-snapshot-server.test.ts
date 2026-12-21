import { expect, it, vi } from "vitest";
import { prepareEstimateV3FreezeArguments } from "./v3-snapshot-server";

const read = vi.hoisted(() => ({ lines: vi.fn(), checkRevision: vi.fn() }));
vi.mock("@/lib/estimates/read-all-items-server", () => ({
  readAllEstimateItems: read.lines, assertEstimateVersionUnchanged: read.checkRevision,
}));
vi.mock("@/lib/feature-flags", () => ({ isFeatureEnabled: async () => false }));
vi.mock("@/lib/estimates/calc-policy-server", () => ({
  readTenantCalcPolicy: async () => ({ allowedTaxRatesBp: [2000, 550] }),
}));

// Use the actual calculation engine and snapshot projection. No write client is needed.
function prepare(role: string, rates: number[]) {
  const version = {
    estimate_projects: { user_id: "u" }, calc_engine_version: 3, contractor_role: role,
    sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.2, tax_rate_bp: 2000, rounding_mode: "none",
  };
  read.lines.mockResolvedValueOnce(rates.map((tax_rate_bp, index) => ({
    id: `a3250000-0000-4000-8000-00000000000${index}`,
    item_type: "line", tax_rate_bp, pricing_status: "priced", unit_code: "u", quantity: 1,
    unit_price_ht_cents: 1000, k_fo: 1, k_mo: 1, h_mo_majoration: 1, h_mo_per_unit: 0,
  })));
  const query = {
    from: () => query, select: () => query, eq: () => query, single: async () => ({ data: version }),
  };
  return prepareEstimateV3FreezeArguments({
    versionId: "v", tenantId: "t", supabase: query as unknown as Parameters<typeof prepareEstimateV3FreezeArguments>[0]["supabase"],
  });
}

it("prépare un devis mixte en autoliquidation et préserve les bases par taux", async () => {
  const args = await prepare("subcontractor", [2000, 0]);
  expect(args.p_version_totals).toMatchObject({ total_ht_cents: 2600, total_ttc_cents: 2600, total_tax_cents: 0 });
  expect(args.p_calculation_context).toMatchObject({ tax_breakdown: [
    { rate_bp: 0, base_cents: 1300, tax_cents: 0 }, { rate_bp: 2000, base_cents: 1300, tax_cents: 0 },
  ] });
  expect(read.checkRevision).toHaveBeenCalled();
});

it("conserve la TVA d’un devis ordinaire", async () => {
  expect((await prepare("principal", [2000])).p_version_totals).toMatchObject({
    total_ht_cents: 1300, total_tax_cents: 260, total_ttc_cents: 1560,
  });
});

it.each([["principal", 0], ["subcontractor", 1960]] as const)(
  "refuse seulement le taux non autorisé du devis %s (%i)", async (role, rate) => {
    await expect(prepare(role, [2000, rate])).rejects.toMatchObject({
      code: "ESTIMATE_V3_TAX_RATE_NOT_ALLOWED", details: { item_ids: ["a3250000-0000-4000-8000-000000000001"] },
    });
  });
