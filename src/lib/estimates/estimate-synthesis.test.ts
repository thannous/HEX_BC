import { describe, expect, it } from "vitest";
import { computeVersionBreakdown } from "./engine/compute";
import { buildEstimateSynthesis } from "./estimate-synthesis";
import { buildEstimateV3Input, toEstimateV3VersionTotals } from "./v3-persistence";

type Source = Parameters<typeof buildEstimateSynthesis>[0];
const itemId = "00000000-0000-4000-8000-000000000001";
const parent = "00000000-0000-4000-8000-000000000002";

function example(changes: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) {
  const source = {
    version: {
      calc_engine_version: 3, sale_coefficient_fo: 1.5, sale_coefficient_mo: 1.2, tax_rate_bp: 2000,
      discount_bp: 0, discount_amount_cents: null, rounding_mode: "none", rounding_step_cents: 1,
      contractor_role: "subcontractor", ...settings,
    },
    items: [
      { id: itemId, item_type: "line", title: "Fixations", position: 1, parent_id: parent,
        quantity: 2, unit_price_ht_cents: 1000, k_fo: 1.1, fo_provision: 1.05, h_mo_majoration: 1,
        labor_role_atelier_id: "a", h_mo_atelier_per_unit: 0.5, k_mo_atelier: 1.2,
        labor_role_chantier_id: "b", h_mo_chantier_per_unit: 2, k_mo_chantier: 1,
        pricing_status: "priced", supply_type_id: "t", ...changes },
      { id: parent, title: "Lot A", item_type: "section", position: 1, parent_id: null },
    ],
    labor_roles: [{ id: "a", name: "Atelier", hourly_rate_cents: 3000 }, { id: "b", name: "Pose", hourly_rate_cents: 4000 }],
    supply_types: [{ id: "t", name: "Supports" }], is_labor_split_enabled: true, margin_tiers: [],
  } as unknown as Source;
  const v3 = buildEstimateV3Input({ version: source.version, lines: source.items,
    laborRatesById: new Map([["a", 3000], ["b", 4000]]), laborSplitEnabled: true });
  const result = computeVersionBreakdown({ calcEngineVersion: 3, v3 });
  Object.assign(source.version, toEstimateV3VersionTotals(result));
  return source;
}

describe("Synthèse avant envoi", () => {
  it("sépare les heures et les coûts majorés, même avec remise, prix imposé et autoliquidation", () => {
    const result = buildEstimateSynthesis(example({ imposed_pu_ht_cents: 20000 }, { discount_bp: 1000 }));
    expect(result).toMatchObject({ lots: 1, net: 36000, hours: 5, labor: 19600, supplies: 2310,
      roles: [{ label: "Pose", hours: 4, cents: 16000 }, { label: "Atelier", hours: 1, cents: 3600 }],
      lines: [{ title: "Fixations", lot: "Lot A", type: "Supports", net: 36000 }],
    });
  });

  it("conserve le centime résiduel sur chaque ligne et le type non renseigné", () => {
    const result = buildEstimateSynthesis(example({ supply_type_id: null, quantity: 0.33,
      unit_price_ht_cents: 101, h_mo_atelier_per_unit: 0.123, h_mo_chantier_per_unit: 0.057 }));
    expect(result?.lines[0].type).toBe("Non renseigné");
    expect(result!.supplies + result!.labor).toBe(Math.round(0.33 * (101 * 1.05 * 1.1 + 0.123 * 3000 * 1.2 + 0.057 * 4000)));
    expect(result!.roles.reduce((sum, r) => sum + r.cents, 0)).toBe(result!.labor);
  });

  it("ignore les lignes non chiffrées dans les budgets et la charge", () => {
    expect(buildEstimateSynthesis(example({ pricing_status: "included" }))).toMatchObject({
      roles: [], supplies: 0, net: 0, hours: 0, lines: [{ net: null }],
    });
  });

  it("ne publie pas de marge pour un tarif manquant ou des totaux divergents", () => {
    expect(buildEstimateSynthesis(example({ labor_role_atelier_id: null, imposed_pu_ht_cents: 22000 }))).toBeNull();
    const other = example();
    other.version.total_ht_cents++;
    expect(buildEstimateSynthesis(other)).toBeNull();
  });

  it("distingue les montants bruts par ligne du pied remisé du moteur historique", () => {
    const legacy = example();
    Object.assign(legacy.version, { calc_engine_version: 1, discount_amount_cents: 200,
      discount_mode: "simple", discount_steps: [], margin_multiplier: 1, margin_mode: "fixed",
      global_coefficient: 1, total_ht_cents: 9800 });
    legacy.items = [{ id: itemId, item_type: "line", title: "Pose", parent_id: null,
      quantity: 2, unit_price_ht_cents: 1000, h_mo: 2, labor_role_id: "b" }] as Source["items"];
    legacy.is_labor_split_enabled = false;
    expect(buildEstimateSynthesis(legacy)).toMatchObject({
      grossLines: true, hours: 2, labor: 8000, supplies: 2000, net: 9800, lineTotal: 10000,
    });
  });
});
