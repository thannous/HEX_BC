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

  it("preserves ESTIMATE_V3_INPUT_INVALID precedence over earlier ESTIMATE_AMOUNT_OVERFLOW in fused computeEstimateV3Breakdown", () => {
    const overflowLine = makeLine(UUID_1, {
      quantity: 100_000,
      unit_price_ht_cents: 100_000_000,
    });
    const invalidLaterLine = makeLine(UUID_2, {
      quantity: -5,
    });
    let caught: EstimateV3Error | null = null;
    try {
      computeEstimateV3Breakdown({
        params: baseParams(),
        items: [overflowLine, invalidLaterLine],
      });
    } catch (error) {
      caught = error instanceof EstimateV3Error ? error : null;
    }
    expect(caught?.code).toBe(ESTIMATE_V3_INPUT_INVALID);
    expect(caught?.field).toBe("items[1].quantity");
  });
});
