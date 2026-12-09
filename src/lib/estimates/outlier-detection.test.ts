import { describe, expect, it } from "vitest";

import {
  detectEstimateOutliers,
  type EstimateOutlierFlagKey,
  type EstimateOutlierFlagsByItemId,
} from "@/lib/estimates/outlier-detection";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];
type EstimateCategory = Database["public"]["Tables"]["estimate_categories"]["Row"];

function createLine(input: {
  id: string;
  categoryId: string | null;
  quantity: number;
  unitPriceHtCents: number;
  unitCode?: string | null;
  description?: string | null;
}): EstimateItem {
  return {
    id: input.id,
    item_type: "line",
    category_id: input.categoryId,
    quantity: input.quantity,
    unit_price_ht_cents: input.unitPriceHtCents,
    unit_code: input.unitCode ?? null,
    description: input.description ?? null,
  } as EstimateItem;
}

function sortedFlags(
  map: EstimateOutlierFlagsByItemId,
  itemId: string
): EstimateOutlierFlagKey[] {
  return [...(map[itemId] ?? [])].sort();
}

describe("outlier detection", () => {
  it("detects quantity and price outliers with IQR by category", () => {
    const categories = [{ id: "cat-a" }, { id: "cat-b" }] as EstimateCategory[];

    const items = [
      createLine({ id: "a-1", categoryId: "cat-a", quantity: 1, unitPriceHtCents: 10000 }),
      createLine({ id: "a-2", categoryId: "cat-a", quantity: 1.1, unitPriceHtCents: 10100 }),
      createLine({ id: "a-3", categoryId: "cat-a", quantity: 1.2, unitPriceHtCents: 9800 }),
      createLine({ id: "a-4", categoryId: "cat-a", quantity: 1.3, unitPriceHtCents: 9900 }),
      createLine({ id: "a-5", categoryId: "cat-a", quantity: 8, unitPriceHtCents: 42000 }),
      createLine({ id: "b-1", categoryId: "cat-b", quantity: 8, unitPriceHtCents: 42000 }),
      createLine({ id: "b-2", categoryId: "cat-b", quantity: 8.1, unitPriceHtCents: 42100 }),
      createLine({ id: "b-3", categoryId: "cat-b", quantity: 7.9, unitPriceHtCents: 41900 }),
      createLine({ id: "b-4", categoryId: "cat-b", quantity: 8.2, unitPriceHtCents: 42300 }),
    ];

    const result = detectEstimateOutliers({
      items,
      categories,
      config: {
        method: "iqr",
        threshold: 1.5,
        groupByCategory: true,
      },
    });

    expect(sortedFlags(result, "a-5")).toEqual([
      "price_outlier",
      "quantity_outlier",
    ]);
    expect(result["b-1"]).toBeUndefined();
  });

  it("supports zscore threshold configuration", () => {
    const items = [
      createLine({ id: "l-1", categoryId: null, quantity: 1, unitPriceHtCents: 1000 }),
      createLine({ id: "l-2", categoryId: null, quantity: 1.1, unitPriceHtCents: 1000 }),
      createLine({ id: "l-3", categoryId: null, quantity: 1.2, unitPriceHtCents: 1000 }),
      createLine({ id: "l-4", categoryId: null, quantity: 1.25, unitPriceHtCents: 1000 }),
      createLine({ id: "l-5", categoryId: null, quantity: 2.5, unitPriceHtCents: 1000 }),
    ];

    const strictResult = detectEstimateOutliers({
      items,
      config: {
        method: "zscore",
        threshold: 1.6,
        groupByCategory: false,
      },
    });

    const relaxedResult = detectEstimateOutliers({
      items,
      config: {
        method: "zscore",
        threshold: 3,
        groupByCategory: false,
      },
    });

    expect(strictResult["l-5"]).toContain("quantity_outlier");
    expect(relaxedResult["l-5"]).toBeUndefined();
  });
  it("keeps the plain fences for prices: a price close to the one most lines share is still atypical", () => {
    const items = [100, 100, 100, 100, 100, 100, 200, 800].map((unitPriceHtCents, index) =>
      createLine({ id: `p-${index}`, categoryId: null, quantity: 1, unitPriceHtCents, unitCode: index % 2 ? "ml" : "u" }));

    const flags = detectEstimateOutliers({ items, config: { method: "iqr", threshold: 1.5, groupByCategory: false } });

    expect(Object.keys(flags).filter((id) => flags[id].includes("price_outlier")).sort()).toEqual(["p-6", "p-7"]);
  });

  describe("quantities", () => {
    const quantityLine = (id: string, quantity: number, unitCode: string | null) =>
      createLine({ id, categoryId: null, quantity, unitPriceHtCents: 1000, unitCode });
    const quantityFlagged = (items: EstimateItem[]) =>
      Object.entries(detectEstimateOutliers({ items, config: { method: "iqr", threshold: 1.5, groupByCategory: false } }))
        .filter(([, flags]) => flags.includes("quantity_outlier"))
        .map(([id]) => id)
        .sort();

    it("compares a quantity with the lines of its unit only: metres of pipe are not atypical next to single sets", () => {
      const items = [
        ...[1, 1, 1, 1, 1, 2, 2, 2].map((quantity, index) => quantityLine(`ens-${index}`, quantity, "ens")),
        ...[5, 8, 12, 20, 25].map((quantity, index) => quantityLine(`ml-${index}`, quantity, "ml")),
      ];

      expect(quantityFlagged(items)).toEqual([]);
    });

    it("still flags a length far from the other lengths", () => {
      const items = [
        ...[5, 6, 7, 8, 400].map((quantity, index) => quantityLine(`ml-${index}`, quantity, "ml")),
        ...[1, 1, 2, 2].map((quantity, index) => quantityLine(`u-${index}`, quantity, "u")),
      ];

      expect(quantityFlagged(items)).toEqual(["ml-4"]);
    });

    it("reads the unit an engine 1 line writes in its description, however it is spelled", () => {
      const v1Line = (id: string, quantity: number, description: string) =>
        createLine({ id, categoryId: null, quantity, unitPriceHtCents: 1000, description });
      const items = [
        ...[1, 1, 1, 1, 1, 2, 2, 2].map((quantity, index) => v1Line(`ens-${index}`, quantity, index % 2 ? "ens" : "ENS")),
        ...[5, 8, 12, 20, 25].map((quantity, index) => v1Line(`ml-${index}`, quantity, index % 2 ? "m.l." : "ml")),
      ];

      expect(quantityFlagged(items)).toEqual([]);
    });

    it("compares a category's few lines of a unit with that unit's lines in the whole version", () => {
      const categories = [{ id: "cat-a" }, { id: "cat-b" }] as EstimateCategory[];
      const line = (id: string, categoryId: string, quantity: number, unitCode: string) =>
        createLine({ id, categoryId, quantity, unitPriceHtCents: 1000, unitCode });
      const items = [
        line("a-ml-1", "cat-a", 5, "ml"),
        line("a-ml-2", "cat-a", 4000, "ml"),
        ...[1, 1, 2, 2, 2, 3].map((quantity, index) => line(`a-u-${index}`, "cat-a", quantity, "u")),
        ...[6, 7, 8].map((quantity, index) => line(`b-ml-${index}`, "cat-b", quantity, "ml")),
      ];

      const flags = detectEstimateOutliers({ items, categories, config: { method: "iqr", threshold: 1.5, groupByCategory: true } });

      expect(Object.keys(flags).filter((id) => flags[id].includes("quantity_outlier"))).toEqual(["a-ml-2"]);
    });

    it("compares the lines without a unit among themselves", () => {
      const items = [
        ...[1, 1.1, 1.2, 1.3, 9].map((quantity, index) => quantityLine(`none-${index}`, quantity, null)),
        ...[40, 45, 50, 55].map((quantity, index) => quantityLine(`m2-${index}`, quantity, "m2")),
      ];

      expect(quantityFlagged(items)).toEqual(["none-4"]);
    });

    it("does not flag every other quantity when most lines share one: only a quantity far from it", () => {
      const items = [1, 1, 1, 1, 1, 1, 2, 8].map((quantity, index) => quantityLine(`ens-${index}`, quantity, "ens"));

      expect(quantityFlagged(items)).toEqual(["ens-7"]);
    });

    it("flags a quantity far under the one most lines share, not one close to it", () => {
      const items = [10, 10, 10, 10, 10, 10, 5, 3].map((quantity, index) => quantityLine(`u-${index}`, quantity, "u"));

      expect(quantityFlagged(items)).toEqual(["u-7"]);
    });
  });
});
