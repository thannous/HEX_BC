import { describe, expect, it } from "vitest";

import {
  computeEstimateV3Breakdown,
  createEstimateV3IncrementalBreakdownRunner,
  ESTIMATE_V3_INPUT_INVALID,
  EstimateV3Error,
  type EstimateV3Input,
  type EstimateV3ItemInput,
  type EstimateV3Params,
} from "@/lib/estimates/engine-v3";
import { normalizeEstimateV3Input } from "@/lib/estimates/engine-v3/input";
import { computeV3LineGross } from "@/lib/estimates/engine-v3/line";

const UUID_1 = "10000000-0000-4000-8000-000000000001";
const UUID_2 = "10000000-0000-4000-8000-000000000002";
const UUID_3 = "10000000-0000-4000-8000-000000000003";
const UUID_4 = "10000000-0000-4000-8000-000000000004";
const SECTION_UUID = "20000000-0000-4000-8000-000000000001";

function baseParams(overrides: Partial<EstimateV3Params> = {}): EstimateV3Params {
  return {
    sale_coefficient_fo: 1.3,
    sale_coefficient_mo: 1.2,
    discount_amount_cents: null,
    discount_bp: 500,
    rounding_mode: "down",
    rounding_step_cents: 100,
    reverse_charge: false,
    labor_split_enabled: false,
    ...overrides,
  };
}

function makeLine(
  id: string,
  overrides: Partial<EstimateV3ItemInput> = {}
): EstimateV3ItemInput {
  return {
    id,
    item_type: "line",
    parent_id: SECTION_UUID,
    quantity: 12.5,
    unit_price_ht_cents: 4530,
    k_fo: 1.05,
    fo_provision: 1.02,
    h_mo_per_unit: 0.75,
    h_mo_atelier_per_unit: 0.25,
    h_mo_chantier_per_unit: 0.5,
    h_mo_majoration: 1.1,
    k_mo: 1.08,
    k_mo_atelier: 1.04,
    k_mo_chantier: 1.12,
    labor_rate_cents: 5800,
    labor_rate_atelier_cents: 5200,
    labor_rate_chantier_cents: 6100,
    pricing_status: "priced",
    tax_rate_bp: 2000,
    unit_code: "m2",
    ...overrides,
  };
}

describe("createEstimateV3IncrementalBreakdownRunner", () => {
  it("matches computeEstimateV3Breakdown bit-for-bit across edits, parameter switches, reorders and in-place mutations", () => {
    const runner = createEstimateV3IncrementalBreakdownRunner();

    const line1 = makeLine(UUID_1, { quantity: 10, unit_price_ht_cents: 3250, tax_rate_bp: 2000 });
    const line2 = makeLine(UUID_2, {
      quantity: 3.333,
      unit_price_ht_cents: 12999,
      tax_rate_bp: 1000,
      fo_provision: null,
    });
    const line3 = makeLine(UUID_3, {
      quantity: 5,
      unit_price_ht_cents: 8000,
      pricing_status: "included",
      tax_rate_bp: 2000,
    });

    const assertMatches = (input: EstimateV3Input) => {
      const expected = computeEstimateV3Breakdown(input);
      const actual = runner(input);
      expect(actual).toEqual(expected);
    };

    // Initial cold run
    assertMatches({ params: baseParams(), items: [line1, line2, line3] });

    // Single-line edit (only line2 changes; line1 & line3 hit gross cache)
    const editedLine2 = { ...line2, quantity: 7.25, unit_price_ht_cents: 14123 };
    assertMatches({ params: baseParams(), items: [line1, editedLine2, line3] });

    // Discount & rounding change (all lines hit gross cache, global allocation recomputes)
    assertMatches({
      params: baseParams({ discount_bp: 0, discount_amount_cents: 2500, rounding_mode: "none", rounding_step_cents: 1 }),
      items: [line1, editedLine2, line3],
    });

    // Zero discount & zero rounding fast path (skips global sort)
    assertMatches({
      params: baseParams({ discount_bp: 0, discount_amount_cents: null, rounding_mode: "none", rounding_step_cents: 1 }),
      items: [line1, editedLine2, line3],
    });

    // Reverse charge toggle (all lines hit gross cache, tax fast path runs)
    assertMatches({
      params: baseParams({ reverse_charge: true }),
      items: [line1, editedLine2, line3],
    });

    // Sale coefficient change (invalidates cached gross)
    assertMatches({
      params: baseParams({ sale_coefficient_fo: 1.45, sale_coefficient_mo: 1.35 }),
      items: [line1, editedLine2, line3],
    });

    // Labor split toggle ON then OFF (invalidates cached gross)
    assertMatches({
      params: baseParams({ labor_split_enabled: true }),
      items: [line1, editedLine2, line3],
    });
    assertMatches({
      params: baseParams({ labor_split_enabled: false }),
      items: [line1, editedLine2, line3],
    });

    // Reorder + insertion + deletion
    const line4 = makeLine(UUID_4, { quantity: 1, unit_price_ht_cents: 999, h_mo_per_unit: 0, tax_rate_bp: 550 });
    assertMatches({ params: baseParams(), items: [line4, editedLine2, line1] });

    // In-place mutation safety: mutating a previously cached item must not return stale gross
    const mutableLine = makeLine(UUID_1, { quantity: 4, unit_price_ht_cents: 1000 });
    assertMatches({ params: baseParams(), items: [mutableLine, line4] });
    mutableLine.quantity = 40;
    mutableLine.unit_price_ht_cents = 2500;
    assertMatches({ params: baseParams(), items: [mutableLine, line4] });
  });

  it("throws the same EstimateV3Error code and field on duplicate IDs and invalid inputs", () => {
    const runner = createEstimateV3IncrementalBreakdownRunner();
    const valid = makeLine(UUID_1);

    // Warm the cache first
    expect(runner({ params: baseParams(), items: [valid] })).toEqual(
      computeEstimateV3Breakdown({ params: baseParams(), items: [valid] })
    );

    const duplicateInput: EstimateV3Input = {
      params: baseParams(),
      items: [valid, makeLine(UUID_1.toUpperCase())],
    };
    const captureError = (fn: () => unknown) => {
      try {
        fn();
        return null;
      } catch (error) {
        return error instanceof EstimateV3Error
          ? { code: error.code, field: error.field, message: error.message }
          : null;
      }
    };
    const expectedError = captureError(() => computeEstimateV3Breakdown(duplicateInput));
    const actualError = captureError(() => runner(duplicateInput));
    expect(actualError).toEqual(expectedError);
    expect(actualError?.code).toBe(ESTIMATE_V3_INPUT_INVALID);
    expect(actualError?.field).toBe("items[1].id");
  });

  it("checks duplicate ids on both sides of a reused line when order changes", () => {
    const run = createEstimateV3IncrementalBreakdownRunner();
    const a = makeLine(UUID_1);
    const b = makeLine(UUID_2, { imposed_pu_ht_cents: 500 });
    const c = makeLine(UUID_3);
    const params = baseParams();
    for (const items of [[b, b, c], [a, b, b]]) {
      const first = { params, items: [a, b, c] };
      expect(run(first)).toEqual(computeEstimateV3Breakdown(first));
      expect(() => run({ params, items })).toThrowError(expect.objectContaining({
        code: ESTIMATE_V3_INPUT_INVALID,
        field: items[0] === b ? "items[1].id" : "items[2].id",
      }));
      expect(run(first)).toEqual(computeEstimateV3Breakdown(first));
      const moved = { params, items: [a, c, b] };
      expect(run(moved)).toEqual(computeEstimateV3Breakdown(moved));
    }
  });

  it.each([computeEstimateV3Breakdown, createEstimateV3IncrementalBreakdownRunner()])(
    "reports a later invalid input before an earlier overflow and recovers after failure",
    (compute) => {
      const first = makeLine(UUID_1);
      const second = makeLine(UUID_2);
      const input = { params: baseParams(), items: [first, second] };
      const expected = computeEstimateV3Breakdown(input);
      expect(compute(input)).toEqual(expected);
      Object.assign(first, { quantity: 100_000, unit_price_ht_cents: 100_000_000 });
      second.quantity = -5;
      expect(() => compute(input)).toThrowError(expect.objectContaining({
        code: ESTIMATE_V3_INPUT_INVALID, field: "items[1].quantity",
      }));
      Object.assign(first, makeLine(UUID_1));
      Object.assign(second, makeLine(UUID_2));
      expect(compute(input)).toEqual(expected);
    }
  );

  it("forgets imposed prices, unpriced lines and changes to previously returned amounts", () => {
    const run = createEstimateV3IncrementalBreakdownRunner();
    const line = makeLine(UUID_1, { imposed_pu_ht_cents: 3341 });
    const input = { params: baseParams({ labor_split_enabled: true }), items: [line, makeLine(UUID_2)] };
    const previous = run(input);
    previous.lines[1].gross_ht_cents = 0;
    previous.totals.total_ht_cents = 0;
    expect(run(input)).toEqual(computeEstimateV3Breakdown(input));
    line.imposed_pu_ht_cents = null;
    line.pricing_status = "included";
    expect(run(input)).toEqual(computeEstimateV3Breakdown(input));
    line.pricing_status = "priced";
    line.labor_rate_atelier_cents = null;
    expect(run(input)).toEqual(computeEstimateV3Breakdown(input));
    line.labor_rate_atelier_cents = 5010;
    expect(run(input)).toEqual(computeEstimateV3Breakdown(input));
  });

  it("matches the exact workshop/site calculation across scales, ties and missing rates", () => {
    const run = createEstimateV3IncrementalBreakdownRunner();
    const params = baseParams({ labor_split_enabled: true, discount_bp: 0, rounding_mode: "none" });
    const line = makeLine(UUID_1, { quantity: 1, unit_price_ht_cents: 0 });
    const input = { params, items: [line] };
    const samples: Partial<EstimateV3ItemInput>[] = [
      { h_mo_atelier_per_unit: 0.125, h_mo_chantier_per_unit: "0.2" },
      { h_mo_atelier_per_unit: "0.1001", h_mo_chantier_per_unit: "0.2", k_mo_atelier: 1.033 },
      { labor_rate_chantier_cents: null },
      { h_mo_majoration: 0 },
      { k_mo_chantier: 0 },
      { h_mo_atelier_per_unit: 0.5, h_mo_chantier_per_unit: 0.5, labor_rate_atelier_cents: 1,
        labor_rate_chantier_cents: 1, k_mo_atelier: 1, k_mo_chantier: 1, h_mo_majoration: 1 },
      { quantity: "0.001", h_mo_atelier_per_unit: "10.0001", k_mo_atelier: "1.011",
        h_mo_majoration: "1.1234", labor_rate_atelier_cents: 19483123 },
    ];
    for (const sample of samples) {
      Object.assign(line, makeLine(UUID_1, { quantity: 1, unit_price_ht_cents: 0, ...sample }));
      const normalized = normalizeEstimateV3Input(input);
      const exact = computeV3LineGross(normalized.lines[0], normalized.params);
      const result = run(input);
      expect(result.lines[0]).toMatchObject({
        pu_ht_cents: Number(exact.pu),
        gross_ht_cents: Number(exact.gross),
        cost_ht_cents: Number(exact.cost),
        gross_mo_atelier_ht_cents: Number(exact.grossMoAtelier),
        gross_mo_chantier_ht_cents: Number(exact.grossMoChantier),
        h_mo_atelier: exact.hoursMoAtelier,
        h_mo_chantier: exact.hoursMoChantier,
      });
      expect(run(input)).toEqual(result);
    }
  });
});
