import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  computeStoredVersionSaleSplit,
  useEstimateTableTotals,
} from "@/components/estimates/hooks/useEstimateTableTotals";
import {
  computeAllSectionTotals,
  type SectionTotals,
} from "@/lib/estimate-calculations";
import { ITEMS_BY_PARENT_ROOT_KEY } from "@/lib/estimates/editor-item-tree";
import type { Database } from "@/types/database";

afterEach(cleanup);

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

function makeItem(partial: Partial<EstimateItem>): EstimateItem {
  return {
    id: "item-1",
    version_id: "version-1",
    tenant_id: "tenant-1",
    parent_id: null,
    item_type: "line",
    title: "Item",
    description: null,
    quantity: 1,
    unit_price_ht_cents: 1000,
    tax_rate_bp: 2000,
    k_fo: 1,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    pu_ht_cents: 1000,
    line_total_ht_cents: 1000,
    line_tax_cents: 200,
    line_total_ttc_cents: 1200,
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
    snapshot_pu_ht_cents: null,
    snapshot_fo_ht_cents: null,
    snapshot_mo_ht_cents: null,
    snapshot_mo_atelier_ht_cents: null,
    snapshot_mo_chantier_ht_cents: null,
    created_at: "2026-10-17T00:00:00.000Z",
    updated_at: "2026-10-17T00:00:00.000Z",
    ...partial,
  } as EstimateItem;
}

describe("computeStoredVersionSaleSplit", () => {
  it("matches computeAllSectionTotals stored-snapshot root split across nested sections, clamped values, root lines and orphan sections", () => {
    const items: EstimateItem[] = [
      makeItem({ id: "sec-root-1", item_type: "section", parent_id: null, position: 0 }),
      makeItem({ id: "sec-child-1", item_type: "section", parent_id: "sec-root-1", position: 1 }),
      makeItem({
        id: "line-normal",
        item_type: "line",
        parent_id: "sec-child-1",
        line_total_ht_cents: 10_000,
        snapshot_fo_ht_cents: 6_500,
        snapshot_mo_ht_cents: 3_500,
      }),
      makeItem({
        id: "line-fo-exceeds-net",
        item_type: "line",
        parent_id: "sec-root-1",
        line_total_ht_cents: 5_000,
        snapshot_fo_ht_cents: 9_000,
        snapshot_mo_ht_cents: 2_000,
      }),
      makeItem({
        id: "line-null-mo",
        item_type: "line",
        parent_id: "sec-root-1",
        line_total_ht_cents: 4_000,
        snapshot_fo_ht_cents: 1_200,
        snapshot_mo_ht_cents: null,
      }),
      makeItem({
        id: "line-negative-net",
        item_type: "line",
        parent_id: "sec-root-1",
        line_total_ht_cents: -500,
        snapshot_fo_ht_cents: -100,
        snapshot_mo_ht_cents: 300,
      }),
      makeItem({ id: "sec-root-2", item_type: "section", parent_id: null, position: 2 }),
      makeItem({
        id: "line-root-2",
        item_type: "line",
        parent_id: "sec-root-2",
        line_total_ht_cents: 3_000,
        snapshot_fo_ht_cents: null,
        snapshot_mo_ht_cents: null,
      }),
      // Root line outside any section must be excluded from root section split
      makeItem({
        id: "line-root-unsectioned",
        item_type: "line",
        parent_id: null,
        line_total_ht_cents: 99_999,
        snapshot_fo_ht_cents: 99_999,
        snapshot_mo_ht_cents: 0,
      }),
      // Orphan section whose parent does not exist must be excluded from root section split
      makeItem({ id: "sec-orphan", item_type: "section", parent_id: "missing-parent", position: 3 }),
      makeItem({
        id: "line-in-orphan",
        item_type: "line",
        parent_id: "sec-orphan",
        line_total_ht_cents: 77_777,
        snapshot_fo_ht_cents: 77_777,
        snapshot_mo_ht_cents: 0,
      }),
    ];

    const referenceBySection = computeAllSectionTotals({
      items,
      marginMultiplier: 1.5,
      taxRateBp: 2000,
      discountCents: 0,
      marginMode: "fixed",
      marginTiers: [],
      globalCoefficient: 1,
      discountMode: "simple",
      discountStepsBp: [],
      calcEngineVersion: 2,
      laborRateById: new Map(),
      isLaborSplitEnabled: false,
      preserveStoredSnapshot: true,
    });

    let expectedFo = 0;
    let expectedMo = 0;
    for (const item of items) {
      if (item.parent_id !== null || item.item_type !== "section") continue;
      const totals = referenceBySection.get(item.id);
      expectedFo += totals?.foTotalCents ?? 0;
      expectedMo += totals?.moTotalCents ?? 0;
    }

    const actual = computeStoredVersionSaleSplit(items);
    expect(actual).toEqual({ foTotal: expectedFo, moTotal: expectedMo });
    // Exact check: 6500 + 5000 + 1200 + 0 = 12700 FO; 3500 + 0 + 2800 + 3000 = 9300 MO
    expect(actual).toEqual({ foTotal: 12_700, moTotal: 9_300 });
  });

  it("terminates safely on cyclic section references without infinite recursion", () => {
    const items: EstimateItem[] = [
      makeItem({ id: "sec-a", item_type: "section", parent_id: null }),
      makeItem({ id: "sec-b", item_type: "section", parent_id: "sec-a" }),
      makeItem({ id: "sec-c", item_type: "section", parent_id: "sec-b" }),
      makeItem({
        id: "line-1",
        item_type: "line",
        parent_id: "sec-b",
        line_total_ht_cents: 2_000,
        snapshot_fo_ht_cents: 1_500,
        snapshot_mo_ht_cents: 500,
      }),
    ];
    // Introduce a cycle sec-c -> sec-b (sec-b already has parent sec-a, add duplicate child link)
    items.push(makeItem({ id: "sec-b", item_type: "section", parent_id: "sec-c" }));

    expect(computeStoredVersionSaleSplit(items)).toEqual({ foTotal: 1_500, moTotal: 500 });
  });
});

describe("useEstimateTableTotals", () => {
  it("computes stored-snapshot versionSaleSplit and filtered grandTotals consistently", () => {
    const sec1 = makeItem({ id: "sec-1", item_type: "section", parent_id: null, position: 0 });
    const line1 = makeItem({
      id: "line-1",
      item_type: "line",
      parent_id: "sec-1",
      line_total_ht_cents: 8_000,
      snapshot_fo_ht_cents: 5_000,
      snapshot_mo_ht_cents: 3_000,
    });
    const items = [sec1, line1];
    const itemsByParent = new Map<string, EstimateItem[]>([
      [ITEMS_BY_PARENT_ROOT_KEY, [sec1]],
      ["sec-1", [line1]],
    ]);
    const sectionTotalsMap = new Map<string, SectionTotals>([
      [
        "sec-1",
        {
          foTotalCents: 5_000,
          moTotalCents: 3_000,
          moAtelierTotalCents: 0,
          moChantierTotalCents: 3_000,
          totalHtCents: 8_000,
          totalTtcCents: 9_600,
        },
      ],
    ]);

    const { result } = renderHook(() =>
      useEstimateTableTotals({
        items,
        itemsByParent,
        getSectionTotals: (id) => sectionTotalsMap.get(id) ?? null,
        marginMultiplier: 1,
        discountCents: 0,
        taxRateBp: 2000,
        laborRateById: new Map(),
        isLaborSplitEnabled: false,
        sectionCalculation: {
          marginMode: "fixed",
          marginTiers: [],
          globalCoefficient: 1,
          discountMode: "simple",
          discountStepsBp: [],
          calcEngineVersion: 2,
          preserveStoredSnapshot: true,
        },
      })
    );

    expect(result.current.versionSaleSplit).toEqual({ foTotal: 5_000, moTotal: 3_000 });
    expect(result.current.grandTotals).toEqual({
      foTotal: 5_000,
      moTotal: 3_000,
      htTotal: 8_000,
    });
  });
});
