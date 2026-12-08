import { describe, expect, it } from "vitest";

import { computeEstimateQualityFlagsForItem, readImposedPuGap, type EstimateImposedPuLine } from "@/lib/estimate-quality";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

// PU imposé (décision du 08/12/2026) : un PU vendu sous le PU calculé ou sous le déboursé est un choix délibéré que
// le chiffreur voit, jamais un refus. Valeurs fictives.

const line = (id: string): EstimateItem => ({
  id, item_type: "line", pricing_status: "priced", line_nature: "supply_only", quantity: 12.5, unit_price_ht_cents: 5708,
  h_mo: 0, labor_role_id: null, supply_type_id: null, selected_supplier_price_id: null, product_id: null,
  imposed_pu_ht_cents: 5666,
} as EstimateItem);

const engine = (overrides: Partial<EstimateImposedPuLine> = {}): EstimateImposedPuLine => ({
  pu_ht_cents: 5666, computed_pu_ht_cents: 7135, gross_ht_cents: 70825, cost_ht_cents: 59450, pu_imposed: true, ...overrides,
});

const flagsWith = (entry: EstimateImposedPuLine | undefined) =>
  computeEstimateQualityFlagsForItem(line("l1"), { imposedPuLinesById: entry ? new Map([["l1", entry]]) : undefined })
    .filter((flag) => flag.startsWith("imposed_pu"));

describe("imposed PU review", () => {
  it("measures the gap with the computed PU, in amount and ratio", () => {
    expect(readImposedPuGap(engine())).toEqual({
      imposedCents: 5666, computedCents: 7135, gapCents: -1469, gapRatio: -1469 / 7135, belowComputed: true, belowCost: false,
    });
    expect(readImposedPuGap(engine({ computed_pu_ht_cents: 0 }))?.gapRatio).toBeNull();
    expect(readImposedPuGap(engine({ pu_imposed: false }))).toBeNull();
    expect(readImposedPuGap(null)).toBeNull();
  });

  it("flags an imposed PU below the computed PU, and below the cost", () => {
    expect(flagsWith(engine())).toEqual(["imposed_pu_below_computed"]);
    expect(flagsWith(engine({ cost_ht_cents: 89188 }))).toEqual(["imposed_pu_below_computed", "imposed_pu_below_cost"]);
    expect(flagsWith(engine({ pu_ht_cents: 7500, gross_ht_cents: 93750 }))).toEqual([]);
  });

  it("raises nothing without the engine result of the line", () => {
    expect(flagsWith(undefined)).toEqual([]);
  });
});
