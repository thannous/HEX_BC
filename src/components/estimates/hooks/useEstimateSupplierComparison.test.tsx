// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { SupplierComparisonAlternative } from "@/components/estimates/SupplierComparisonPanel";
import type { Database } from "@/types/database";
import { useEstimateSupplierComparison } from "./useEstimateSupplierComparison";

type Line = Database["public"]["Tables"]["estimate_items"]["Row"];

const engine = vi.hoisted(() => ({ v3: false }));
vi.mock("@/components/estimates/v3/V3LineCells", () => ({ useEstimateV3IsActive: () => engine.v3 }));

const LINE = "line-1";
const offer = (id: string, price: number, unit: string) => ({
  supplier_price_id: id, supplier_name: id, unit, currency: "EUR", unit_price_cents: price, adjusted_unit_price_cents: price,
}) as SupplierComparisonAlternative;

async function hintFor(line: Partial<Line>, alternatives: SupplierComparisonAlternative[]) {
  const item = { id: LINE, item_type: "line", unit_code: null, description: null, ...line } as Line;
  const { result } = renderHook(() => useEstimateSupplierComparison({
    versionId: "version-1", estimateCurrency: "EUR", itemById: new Map([[LINE, item]]), isReadOnly: false,
    fetchSupplierComparison: async () => ({ item_id: LINE, best_supplier_price_id: null, selected_supplier_price_id: null, alternatives }),
    onPatchItemWithSuggestionTracking: vi.fn(),
  }));
  await act(async () => { result.current.openSupplierComparisonPanel(LINE); });
  return result.current.bestSupplierPriceIdByItemId[LINE] ?? null;
}

beforeEach(() => { engine.v3 = false; });

it("ne signale un meilleur prix que s’il coûte moins au centime du moteur du devis", async () => {
  // 0,5 × 2,01 € = 1,005 € : 1,00 € au pair, 1,01 € au demi supérieur, le coût retenu (0,5 × 2,02 €).
  const line = { quantity: 0.5, description: "m²", unit_price_ht_cents: 202, selected_supplier_price_id: "retenue" };
  expect(await hintFor(line, [offer("Nord", 201, "m²")])).toBe("Nord");
  engine.v3 = true;
  expect(await hintFor({ ...line, unit_code: "m2" }, [offer("Nord", 201, "m²")])).toBeNull();
});
