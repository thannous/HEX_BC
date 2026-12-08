import { describe, expect, it, vi } from "vitest";

// PU imposé : les deux lectures serveur qui calculent un PU sans rien écrire, sur le vrai moteur 3 et le vrai calcul de
// version (version-totals) ; seule la base est remplacée. Valeurs fictives : rôle « Tuyauteur » à 40 €/h, c_FO 1,30,
// c_MO 1,20.
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));
vi.mock("@/lib/feature-flags", () => ({ isFeatureEnabled: vi.fn(async () => false) }));

import { readImposedPuLines } from "@/lib/estimates/imposed-pu-review-server";
import { planReusedPriceInputs } from "@/lib/estimates/price-reuse-plan";
import { computeReusedPus } from "@/lib/estimates/price-reuse-sold-pu-server";
import { calculateEstimateV3SnapshotForItems } from "@/lib/estimates/version-totals";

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

// Revue Codex (P2, PR #1054) : chaque article repris est calculé seul, sans pied. Même PU qu'avant sur un ensemble
// ordinaire ; une comparaison de mille articles ne déborde plus d'un total ; un PU qui déborde seul donne null.
describe("computeReusedPus, line by line", () => {
  const ROLES = { targetRoles: [{ id: "role-target", name: "Tuyauteur" }], referenceRoles: [{ id: "role-reference", name: "Tuyauteur" }] };
  const target = {
    version: { id: "version-1", calc_engine_version: 3, status: "draft", ...VERSION },
    project: { user_id: "owner" },
  } as never;
  const reusedPus = (references: ReturnType<typeof line>[]) => computeReusedPus({
    context: { supabase: fakeSupabase(), tenantId: "tenant", userId: "owner" } as never, target,
    references: references as never, ...ROLES,
  });
  const id = (n: number) => `30000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

  /** The computation before the review: every reused line at Q 1 in one synthetic version, through the full snapshot. */
  async function previousReusedPus(references: ReturnType<typeof line>[]) {
    const byId = new Map(references.map((reference) => [reference.id, reference]));
    const lineItems = planReusedPriceInputs({ references: references as never, ...ROLES }).map(({ referenceId, data }) => ({
      ...byId.get(referenceId)!, ...data, parent_id: null, quantity: 1, fo_provision: 1, tax_rate_bp: 2000,
    }));
    const { breakdown } = await calculateEstimateV3SnapshotForItems({
      supabase: fakeSupabase() as never, tenantId: "tenant", projectUserId: "owner",
      version: { id: "version-1", calc_engine_version: 3, ...VERSION, margin_multiplier: 1, margin_mode: "fixed", discount_bp: 0,
        discount_amount_cents: null, discount_mode: "simple", discount_steps: [], global_coefficient: 1, rounding_mode: "none",
        rounding_step_cents: 1, contractor_role: "principal" } as never,
      lineItems: lineItems as never,
    });
    return new Map(breakdown.lines.map((entry) => [entry.id, entry.computed_pu_ht_cents]));
  }

  it("gives the same PU as the whole-version computation on an ordinary set", async () => {
    const references = [
      line(id(1), { unit_price_ht_cents: 1250, fo_provision: 1.02, h_mo_per_unit: 0.35, labor_role_id: "role-reference" }),
      line(id(2), { unit_price_ht_cents: 5708, k_fo: 1.25, quantity: 12.5 }),
      line(id(3), { unit_price_ht_cents: 999, k_fo: 1.13625, fo_provision: 1.03, h_mo_per_unit: 0.3755, h_mo_majoration: 1.15,
        k_mo: 1.1, labor_role_id: "role-reference" }),
      line(id(4), { h_mo_per_unit: 2.5, labor_role_id: "role-reference", quantity: 0.125 }),
      line(id(5), { unit_price_ht_cents: 1, k_fo: 1.005 }),
      line(id(6), { unit_price_ht_cents: 0 }),
    ];
    const now = await reusedPus(references);
    expect([...now]).toEqual([...(await previousReusedPus(references))]);
    expect(now.get(id(1))).toBe(3338);
  });

  it("computes a thousand articles whose quote total is valid, where one synthetic version overflowed", async () => {
    // 1 000 × Q 0,001 × 30 000 € = 30 000 € in the reference; at Q 1 in one version, 39 000 000 € > the PostgreSQL integer.
    const references = Array.from({ length: 1000 }, (_, n) => line(id(n + 1), { quantity: 0.001, unit_price_ht_cents: 3_000_000 }));
    await expect(previousReusedPus(references)).rejects.toThrow();
    const now = await reusedPus(references);
    expect(now.size).toBe(1000);
    expect(new Set(now.values())).toEqual(new Set([3_900_000]));
  });

  it("gives null to an article whose own PU overflows, and leaves the others alone", async () => {
    const now = await reusedPus([
      line(id(1), { unit_price_ht_cents: 2_000_000_000 }),
      line(id(2), { unit_price_ht_cents: 1000 }),
    ]);
    expect([...now]).toEqual([[id(1), null], [id(2), 1300]]);
  });
});

// Revue Codex (P2, PR #1054, deuxième) : le contrôle d'envoi calcule chaque ligne à PU imposé seule, sans pied. Mêmes
// valeurs qu'avant sur un devis ordinaire ; une ligne près de la limite des entiers n'échoue plus sur une TVA ou une
// remise absentes ; une ligne qui déborde seule n'a pas de valeur, les autres si.
describe("readImposedPuLines, line by line", () => {
  const id = (n: number) => `40000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
  const read = (items: ReturnType<typeof line>[]) => readImposedPuLines({
    supabase: fakeSupabase() as never, tenantId: "tenant", versionId: "version-1", projectUserId: "owner", items: items as never,
  });

  it("gives the values the whole-version computation gave on an ordinary estimate", async () => {
    const items = [
      line(id(1), { quantity: 12.5, unit_price_ht_cents: 5708, k_fo: 1.25, imposed_pu_ht_cents: 5666 }),
      line(id(2), { quantity: 3, unit_price_ht_cents: 1000, h_mo_per_unit: 0.75, labor_role_id: "role-target", imposed_pu_ht_cents: 9000 }),
      line(id(3), { quantity: 0.125, h_mo_per_unit: 2.5, labor_role_id: "role-target", h_mo_majoration: 1.15, imposed_pu_ht_cents: 11000 }),
      line(id(4), { quantity: 2, unit_price_ht_cents: 0, imposed_pu_ht_cents: 4500 }),
    ];
    const { breakdown } = await calculateEstimateV3SnapshotForItems({
      supabase: fakeSupabase() as never, tenantId: "tenant", projectUserId: "owner",
      version: { calc_engine_version: 3, ...VERSION, margin_multiplier: 1, margin_mode: "fixed", discount_bp: 0,
        discount_amount_cents: null, discount_mode: "simple", discount_steps: [], global_coefficient: 1, rounding_mode: "none",
        rounding_step_cents: 1, contractor_role: "principal" } as never,
      lineItems: items.map((item) => ({ ...item, parent_id: null })) as never,
    });
    const pick = ({ pu_ht_cents, computed_pu_ht_cents, gross_ht_cents, cost_ht_cents, pu_imposed }: Record<string, unknown>) =>
      ({ pu_ht_cents, computed_pu_ht_cents, gross_ht_cents, cost_ht_cents, pu_imposed });
    const now = await read(items);
    expect([...now].map(([lineId, values]) => [lineId, pick(values)]))
      .toEqual(breakdown.lines.map((values) => [values.id, pick(values as never)]));
  });

  it("reads a line near the integer limit, and leaves out only a line that overflows alone", async () => {
    const now = await read([
      // 19 000 000 € of HT: a footer with 20 % VAT and no discount would overflow; the line alone does not.
      line(id(1), { unit_price_ht_cents: 1_500_000_000, imposed_pu_ht_cents: 1_900_000_000 }),
      line(id(2), { quantity: 1000, unit_price_ht_cents: 1_000_000, imposed_pu_ht_cents: 3_000_000 }),
      line(id(3), { unit_price_ht_cents: 1000, imposed_pu_ht_cents: 1200 }),
    ]);
    expect([...now.keys()]).toEqual([id(1), id(3)]);
    expect(now.get(id(1))).toMatchObject({ pu_ht_cents: 1_900_000_000, computed_pu_ht_cents: 1_950_000_000, pu_imposed: true });
  });
});
