/**
 * PU imposé (décision du 08/12/2026) : une ligne chiffrée vend au PU imposé, ses saisies de coût restent les siennes.
 * Attendus calculés à la main (fictifs) ; le jumeau SQL rend les mêmes (supabase/tests/database/estimate-imposed-pu.test.sql,
 * npm run engine:v3:parity).
 */
import { describe, expect, it } from "vitest";

import {
  computeEstimateV3Breakdown,
  computeEstimateV3Canonical,
  createEstimateV3IncrementalBreakdownRunner,
  ESTIMATE_V3_INPUT_INVALID,
  type EstimateV3ItemInput,
  type EstimateV3LineResult,
} from "@/lib/estimates/engine-v3";
import { v3Input, v3Line } from "@/lib/estimates/engine-v3/oracle.fixtures";

function line(result: ReturnType<typeof computeEstimateV3Breakdown>, index = 0): EstimateV3LineResult {
  return result.lines[index];
}

function amounts(result: EstimateV3LineResult) {
  return {
    pu: result.pu_ht_cents,
    computed: result.computed_pu_ht_cents,
    imposed: result.pu_imposed,
    gross: result.gross_ht_cents,
    fo: result.gross_fo_ht_cents,
    mo: result.gross_mo_ht_cents,
    atelier: result.gross_mo_atelier_ht_cents,
    chantier: result.gross_mo_chantier_ht_cents,
    cost: result.cost_ht_cents,
  };
}

/** Q 12,5 ml, PR 57,08 € × K FO 1,25 : PU calculé 71,35 € ; vendu 56,66 €. */
const SOLD_LINE: Partial<EstimateV3ItemInput> = { quantity: 12.5, unit_price_ht_cents: 5708, k_fo: 1.25 };

describe("engine 3 — imposed sale unit price", () => {
  it("sells at the imposed PU and keeps the cost of the inputs", () => {
    const computed = computeEstimateV3Breakdown(v3Input([v3Line(1, SOLD_LINE)]));
    const imposed = computeEstimateV3Breakdown(v3Input([v3Line(1, { ...SOLD_LINE, imposed_pu_ht_cents: 5666 })]));

    expect(amounts(line(computed))).toEqual({
      pu: 7135, computed: 7135, imposed: false, gross: 89188, fo: 89188, mo: 0, atelier: 0, chantier: 0, cost: 89188,
    });
    expect(amounts(line(imposed))).toEqual({
      pu: 5666, computed: 7135, imposed: true, gross: 70825, fo: 70825, mo: 0, atelier: 0, chantier: 0, cost: 89188,
    });
    expect(imposed.totals.total_ht_cents).toBe(70825);
    expect(imposed.totals.cost_subtotal_cents).toBe(89188);
  });

  it("clearing the imposed PU gives back exactly the computed line", () => {
    const base = computeEstimateV3Breakdown(v3Input([v3Line(1, SOLD_LINE)]));
    const cleared = computeEstimateV3Breakdown(v3Input([v3Line(1, { ...SOLD_LINE, imposed_pu_ht_cents: null })]));
    expect(cleared).toEqual(base);
  });

  it("splits FO and MO by the computed sale parts", () => {
    // FO 10 € et MO 1 h × 30 € : PU calculé 40 € ; imposé 20 € → 5 € FO, 15 € MO (chantier sans ventilation).
    const result = computeEstimateV3Breakdown(v3Input([v3Line(1, {
      unit_price_ht_cents: 1000, h_mo_per_unit: 1, labor_rate_cents: 3000, imposed_pu_ht_cents: 2000,
    })]));
    expect(amounts(line(result))).toEqual({
      pu: 2000, computed: 4000, imposed: true, gross: 2000, fo: 500, mo: 1500, atelier: 0, chantier: 1500, cost: 4000,
    });
  });

  it("puts a PU imposed without any computed part in MO when the line has hours, else in FO", () => {
    const withHours = computeEstimateV3Breakdown(v3Input([v3Line(1, {
      quantity: 2, h_mo_per_unit: 1.5, imposed_pu_ht_cents: 4500,
    })]));
    const withoutHours = computeEstimateV3Breakdown(v3Input([v3Line(1, { quantity: 2, imposed_pu_ht_cents: 4500 })]));
    expect(amounts(line(withHours))).toEqual({
      pu: 4500, computed: 0, imposed: true, gross: 9000, fo: 0, mo: 9000, atelier: 0, chantier: 9000, cost: 0,
    });
    expect(amounts(line(withoutHours))).toEqual({
      pu: 4500, computed: 0, imposed: true, gross: 9000, fo: 9000, mo: 0, atelier: 0, chantier: 0, cost: 0,
    });
  });

  it("splits the MO of such a line between workshop and site by their hours", () => {
    const result = computeEstimateV3Breakdown(v3Input([v3Line(1, {
      h_mo_atelier_per_unit: 1, h_mo_chantier_per_unit: 3, imposed_pu_ht_cents: 1000,
    })], { labor_split_enabled: true }));
    expect(amounts(line(result))).toMatchObject({ gross: 1000, fo: 0, mo: 1000, atelier: 250, chantier: 750 });
  });

  it("is not moved by the version sale coefficients", () => {
    const at = (coefficient: number) => computeEstimateV3Breakdown(v3Input([
      v3Line(1, { unit_price_ht_cents: 1000, imposed_pu_ht_cents: 1500 }),
      v3Line(2, { unit_price_ht_cents: 1000 }),
    ], { sale_coefficient_fo: coefficient }));
    expect([line(at(1.3), 0).pu_ht_cents, line(at(2), 0).pu_ht_cents]).toEqual([1500, 1500]);
    expect([line(at(1.3), 0).computed_pu_ht_cents, line(at(2), 0).computed_pu_ht_cents]).toEqual([1300, 2000]);
    expect([line(at(1.3), 1).pu_ht_cents, line(at(2), 1).pu_ht_cents]).toEqual([1300, 2000]);
  });

  it("still takes its share of the version discount", () => {
    const result = computeEstimateV3Breakdown(v3Input([
      v3Line(1, { imposed_pu_ht_cents: 3000 }),
      v3Line(2, { unit_price_ht_cents: 1000 }),
    ], { discount_bp: 1000 }));
    expect(result.totals.discount_applied_cents).toBe(400);
    expect(result.lines.map((entry) => [entry.pu_ht_cents, entry.line_total_ht_cents])).toEqual([[3000, 2700], [1000, 900]]);
  });

  it("ignores the imposed PU of a line that is not priced", () => {
    const result = computeEstimateV3Breakdown(v3Input([v3Line(1, { pricing_status: "included", imposed_pu_ht_cents: 1500 })]));
    expect(amounts(line(result))).toEqual({
      pu: null, computed: null, imposed: false, gross: 0, fo: 0, mo: 0, atelier: 0, chantier: 0, cost: 0,
    });
  });

  it("refuses an imposed PU of 0, a cents fraction or a negative value", () => {
    for (const value of [0, 12.5, -1]) {
      expect(() => computeEstimateV3Breakdown(v3Input([v3Line(1, { imposed_pu_ht_cents: value })])))
        .toThrow(expect.objectContaining({ code: ESTIMATE_V3_INPUT_INVALID }));
    }
  });

  it("keeps the canonical contract shared with the SQL engine", () => {
    const output = computeEstimateV3Canonical(JSON.stringify(v3Input([v3Line(1, { ...SOLD_LINE, imposed_pu_ht_cents: 5666 })])));
    expect(output.lines[0]).not.toHaveProperty("computed_pu_ht_cents");
    expect(output.lines[0]).toMatchObject({ pu_ht_cents: 5666, gross_ht_cents: 70825, cost_ht_cents: 89188 });
  });

  it("the incremental editor runner follows setting and clearing the imposed PU", () => {
    const run = createEstimateV3IncrementalBreakdownRunner();
    const items = [v3Line(1, SOLD_LINE), v3Line(2, { unit_price_ht_cents: 1000 })];
    expect(line(run(v3Input(items))).pu_ht_cents).toBe(7135);
    const imposed = [{ ...items[0], imposed_pu_ht_cents: 5666 }, items[1]];
    expect(line(run(v3Input(imposed))).pu_ht_cents).toBe(5666);
    expect(line(run(v3Input(items))).pu_ht_cents).toBe(7135);
  });
});
