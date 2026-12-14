import { renderHook } from "@testing-library/react";
import { describe,expect,it } from "vitest";

import {
useEstimateVisibility
} from "@/components/estimates/hooks/useEstimateVisibility";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

function createItem(partial: Partial<EstimateItem>): EstimateItem {
  return {
    id: "",
    version_id: "version-1",
    parent_id: null,
    item_type: "line",
    title: "",
    description: null,
    quantity: 1,
    unit_price_ht_cents: 0,
    tax_rate_bp: 2000,
    k_fo: 1,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    pu_ht_cents: 0,
    line_total_ht_cents: 0,
    position: 0,
    labor_role_id: null,
    category_id: null,
    supply_type_id: null,
    selected_supplier_price_id: null,
    h_mo_atelier: null,
    k_mo_atelier: null,
    labor_role_atelier_id: null,
    h_mo_chantier: null,
    k_mo_chantier: null,
    labor_role_chantier_id: null,
    created_at: new Date().toISOString(),
    ...partial,
  } as EstimateItem;
}

describe("useEstimateVisibility", () => {

  it("keeps reorder siblings unfiltered while showing quick-filtered rows", () => {
    const allItems: EstimateItem[] = [
      createItem({ id: "section-1", item_type: "section", title: "Section", position: 0 }),
      createItem({
        id: "line-1",
        parent_id: "section-1",
        item_type: "line",
        title: "Visible line 1",
        position: 1,
      }),
      createItem({
        id: "line-2",
        parent_id: "section-1",
        item_type: "line",
        title: "Hidden line",
        position: 2,
      }),
      createItem({
        id: "line-3",
        parent_id: "section-1",
        item_type: "line",
        title: "Visible line 3",
        position: 3,
      }),
    ];
    const quickFilteredItems = allItems.filter((item) => item.id !== "line-2");

    const { result } = renderHook(() =>
      useEstimateVisibility({
        items: quickFilteredItems,
        reorderItems: allItems,
        qualityFilter: "all_lines",
        qualityFlagsByItemId: {},
        marginMultiplier: 1,
        discountCents: 0,
        taxRateBp: 2000,
        sectionCalculation: {
          marginMode: "fixed",
          marginTiers: [],
          globalCoefficient: 1,
          discountMode: "simple",
          discountStepsBp: [],
          calcEngineVersion: 1,
        },
        laborRateById: new Map(),
        isLaborSplitEnabled: false,
      })
    );

    expect(result.current.getVisibleItems("section-1").map((item) => item.id)).toEqual([
      "line-1",
      "line-3",
    ]);
    expect(result.current.itemsByParent.get("section-1")?.map((item) => item.id)).toEqual([
      "line-1",
      "line-2",
      "line-3",
    ]);
    expect(result.current.itemById.has("line-2")).toBe(true);
    expect(result.current.visibleLineIdList).toEqual(["line-1", "line-3"]);
    expect(result.current.bulkMoveDestinations).toEqual([
      { id: null, label: "Racine" }, { id: "section-1", label: "Section" },
    ]);
    expect(result.current.depthMap.get("line-2")).toBe(1);
  });

  // TI-746, review 1 (M4): « Lignes à chiffrer » shows the « Prix manquant » lines and the « Non chiffrée » ones.
  it("shows the « Non chiffrée » lines with the « Prix manquant » ones under « Lignes à chiffrer »", () => {
    const items: EstimateItem[] = [
      createItem({ id: "priced", position: 1, unit_price_ht_cents: 1_000 }),
      createItem({ id: "missing", position: 2 }),
      createItem({ id: "not-priced", position: 3, pricing_status: "not_priced" } as Partial<EstimateItem>),
    ];
    const { result } = renderHook(() => useEstimateVisibility({
      items, qualityFilter: "to_price", qualityFlagsByItemId: { missing: ["missing_price"] }, marginMultiplier: 1, discountCents: 0,
      taxRateBp: 2_000, laborRateById: new Map(), isLaborSplitEnabled: false,
      sectionCalculation: { marginMode: "fixed", marginTiers: [], globalCoefficient: 1, discountMode: "simple", discountStepsBp: [], calcEngineVersion: 1 },
    }));
    expect([...result.current.visibleLineIds].sort()).toEqual(["missing", "not-priced"]);
  });

  it("derives section totals from the stored calculation engine", () => {
    const items: EstimateItem[] = [
      createItem({
        id: "section-1",
        item_type: "section",
        title: "Section",
        position: 0,
      }),
      createItem({
        id: "line-1",
        parent_id: "section-1",
        unit_price_ht_cents: 1_000, line_total_ht_cents: 1_100, line_tax_cents: 220,
        position: 1,
      }),
    ];
    const base = {
      items,
      qualityFilter: "all_lines" as const,
      qualityFlagsByItemId: {},
      marginMultiplier: 1,
      discountCents: 0,
      taxRateBp: 2_000,
      laborRateById: new Map<string, number>(),
      isLaborSplitEnabled: false,
    };
    const calculation = {
      marginMode: "fixed" as const,
      marginTiers: [],
      globalCoefficient: 1.1,
      discountMode: "simple" as const,
      discountStepsBp: [],
    };

    const legacy = renderHook(() =>
      useEstimateVisibility({
        ...base,
        sectionCalculation: { ...calculation, calcEngineVersion: 1 },
      })
    );
    const fromStoredAmounts = renderHook(() =>
      useEstimateVisibility({
        ...base,
        sectionCalculation: { ...calculation, calcEngineVersion: 1, useStoredLineAmounts: true },
      })
    );

    expect(legacy.result.current.getSectionTotals("section-1")).toMatchObject({
      totalHtCents: 1_000,
      totalTtcCents: 1_200,
    });
    expect(fromStoredAmounts.result.current.getSectionTotals("section-1")).toMatchObject({
      totalHtCents: 1_100,
      totalTtcCents: 1_320,
    });
  });
});
