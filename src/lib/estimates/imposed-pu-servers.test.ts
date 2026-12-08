import { describe, expect, it, vi } from "vitest";

// PU imposé : les deux lectures serveur qui calculent un PU sans rien écrire, sur le vrai moteur 3 et le vrai calcul de
// version (version-totals) ; seule la base est remplacée. Valeurs fictives : rôle « Tuyauteur » à 40 €/h, c_FO 1,30,
// c_MO 1,20.
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));
vi.mock("@/lib/feature-flags", () => ({ isFeatureEnabled: vi.fn(async () => false) }));

import { readImposedPuLines } from "@/lib/estimates/imposed-pu-review-server";
import { computeReusedPus } from "@/lib/estimates/price-reuse-sold-pu-server";

const R1 = "20000000-0000-4000-8000-000000000001";
const R2 = "20000000-0000-4000-8000-000000000002";
const IMPOSED = "10000000-0000-4000-8000-000000000001";
const COMPUTED = "10000000-0000-4000-8000-000000000002";
const EXCLUDED = "10000000-0000-4000-8000-000000000003";

const VERSION = { tax_rate_bp: 2000, sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.2, project_id: "project-1" };

/** A read-only client: the owner's role, the version's coefficients, nothing else. */
function fakeSupabase() {
  const query = (result: unknown) => {
    const builder = {
      select: () => builder, eq: () => builder,
      in: async () => result, maybeSingle: async () => result,
    };
    return builder;
  };
  return {
    from: vi.fn((table: string) => {
      if (table === "labor_roles") {
        return query({ data: [{ id: "role-target", tenant_id: "tenant", user_id: "owner", hourly_rate_cents: 4000 }], error: null });
      }
      if (table === "estimate_versions") return query({ data: VERSION, error: null });
      throw new Error(`Unexpected table: ${table}`);
    }),
  };
}

const line = (id: string, extra: Record<string, unknown>) => ({
  id, version_id: "version-1", item_type: "line", parent_id: null, position: 1, title: "Ligne", description: null,
  unit_code: "ml", pricing_status: "priced", line_nature: "supply_and_labor", quantity: 1, unit_price_ht_cents: 0,
  supply_type_id: null, k_fo: 1, fo_provision: 1, h_mo: 0, h_mo_per_unit: null, h_mo_atelier_per_unit: null,
  h_mo_chantier_per_unit: null, h_mo_majoration: 1, k_mo: 1, k_mo_atelier: null, k_mo_chantier: null, labor_role_id: null,
  labor_role_atelier_id: null, labor_role_chantier_id: null, category_id: null, selected_supplier_price_id: null,
  fo_price_origin: null, imposed_pu_ht_cents: null, pu_ht_cents: 0, line_total_ht_cents: 0, line_tax_cents: 0,
  line_total_ttc_cents: 0, tax_rate_bp: 2000, ...extra,
});

describe("computeReusedPus", () => {
  it("computes the PU the reference inputs give in the target quote, with the target's role and coefficients", async () => {
    const supabase = fakeSupabase();
    const reused = await computeReusedPus({
      context: { supabase, tenantId: "tenant", userId: "owner" } as never,
      target: {
        version: { id: "version-1", calc_engine_version: 3, status: "draft", ...VERSION },
        project: { user_id: "owner" },
      } as never,
      references: [
        // Sold at c_FO 1 in its own quote; here ⌈1 250 × 1,02 × 1,30 + 0,35 × 4 000 × 1,20⌋ = 3 338.
        line(R1, { unit_price_ht_cents: 1250, fo_provision: 1.02, h_mo_per_unit: 0.35, labor_role_id: "role-reference",
          pu_ht_cents: 2955, quantity: 40 }),
        // Its role has no namesake in the target quote: its reuse is refused by name, no PU is computed.
        line(R2, { unit_price_ht_cents: 1000, h_mo_per_unit: 1, labor_role_id: "role-unknown" }),
      ] as never,
      targetRoles: [{ id: "role-target", name: "tuyauteur " }],
      referenceRoles: [{ id: "role-reference", name: "Tuyauteur" }, { id: "role-unknown", name: "Soudeur" }],
    });
    expect([...reused]).toEqual([[R1, 3338]]);
    expect(supabase.from).toHaveBeenCalledWith("labor_roles");
  });
});

describe("readImposedPuLines", () => {
  it("computes only the priced lines with an imposed PU: their computed PU, cost and gross", async () => {
    const lines = await readImposedPuLines({
      supabase: fakeSupabase() as never, tenantId: "tenant", versionId: "version-1", projectUserId: "owner",
      items: [
        // ⌈5 708 × 1,25 × 1,30⌋ = 9 276 computed; sold 56,66 € × 12,5 = 708,25 € against 891,88 € of cost.
        line(IMPOSED, { quantity: 12.5, unit_price_ht_cents: 5708, k_fo: 1.25, imposed_pu_ht_cents: 5666 }),
        line(COMPUTED, { quantity: 3, unit_price_ht_cents: 1000 }),
        line(EXCLUDED, { pricing_status: "included", imposed_pu_ht_cents: 999 }),
      ] as never,
    });
    expect([...lines.keys()]).toEqual([IMPOSED]);
    expect(lines.get(IMPOSED)).toMatchObject({
      pu_ht_cents: 5666, computed_pu_ht_cents: 9276, gross_ht_cents: 70825, cost_ht_cents: 89188, pu_imposed: true,
    });
  });

  it("reads nothing when no line imposes a PU", async () => {
    const supabase = fakeSupabase();
    const lines = await readImposedPuLines({
      supabase: supabase as never, tenantId: "tenant", versionId: "version-1", projectUserId: "owner",
      items: [line(COMPUTED, { unit_price_ht_cents: 1000 })] as never,
    });
    expect(lines.size).toBe(0);
    expect(supabase.from).not.toHaveBeenCalled();
  });
});
