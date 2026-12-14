"use client";

import { useCallback, useMemo } from "react";

import {
  computeAllSectionTotals,
  type EstimateItemRecord,
} from "@/lib/estimate-calculations";
import type {
  EstimateQualityFlagKey,
  EstimateQualityFlagsByItemId,
} from "@/lib/estimate-quality";
import { getParentKey } from "@/lib/estimates/editor-item-tree";
import type { EstimateQualityFilter } from "@/lib/estimates/editor-quality-filter";
import { isPricingRoundLine } from "@/lib/estimates/pricing-round";
import type { EstimateSectionCalculation } from "@/lib/estimates/editor-table-types";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

type BulkMoveDestination = {
  id: string | null;
  label: string;
};

type UseEstimateVisibilityParams = {
  items: EstimateItem[];
  reorderItems?: EstimateItem[];
  qualityFilter: EstimateQualityFilter;
  qualityFlagsByItemId: EstimateQualityFlagsByItemId;
  marginMultiplier: number;
  discountCents: number;
  taxRateBp: number;
  sectionCalculation: EstimateSectionCalculation;
  laborRateById: Map<string, number>;
  isLaborSplitEnabled: boolean;
};

const EMPTY_ITEMS: EstimateItem[] = [];

function buildItemsByParentMap(items: EstimateItem[]) {
  const map = new Map<string, EstimateItem[]>();
  items.forEach((item) => {
    const key = getParentKey(item.parent_id);
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  });
  map.forEach((list) => list.sort((a, b) => a.position - b.position));
  return map;
}

function matchesQualityFilter(
  qualityFlags: EstimateQualityFlagKey[],
  filter: EstimateQualityFilter,
  item: EstimateItem
) {
  if (filter === "all_lines") return true;
  if (filter === "with_anomalies") return qualityFlags.length > 0;
  if (filter === "to_price") return isPricingRoundLine(item, qualityFlags);
  return qualityFlags.includes(filter);
}

export function useEstimateVisibility({
  items,
  reorderItems,
  qualityFilter,
  qualityFlagsByItemId,
  marginMultiplier,
  discountCents,
  taxRateBp,
  sectionCalculation,
  laborRateById,
  isLaborSplitEnabled,
}: UseEstimateVisibilityParams) {
  const reorderSourceItems = reorderItems ?? items;

  const itemsByParent = useMemo(() => {
    return buildItemsByParentMap(reorderSourceItems);
  }, [reorderSourceItems]);

  const visibleSourceItemsByParent = useMemo(() => {
    if (items === reorderSourceItems) return itemsByParent;
    return buildItemsByParentMap(items);
  }, [items, itemsByParent, reorderSourceItems]);

  const { depthMap, bulkMoveDestinations } = useMemo(() => {
    const depthMap = new Map<string, number>();
    const bulkMoveDestinations: BulkMoveDestination[] = [{ id: null, label: "Racine" }];
    function walk(parentId: string | null, level: number) {
      const list = itemsByParent.get(getParentKey(parentId)) ?? EMPTY_ITEMS;
      for (const item of list) {
        depthMap.set(item.id, level);
        if (item.item_type !== "section") continue;
        const prefix = level > 0 ? `${"  ".repeat(level)}- ` : "";
        bulkMoveDestinations.push({ id: item.id, label: `${prefix}${item.title || "Sans titre"}` });
        walk(item.id, level + 1);
      }
    }
    walk(null, 0);
    return { depthMap, bulkMoveDestinations };
  }, [itemsByParent]);

  const itemById = useMemo(() => {
    const map = new Map<string, EstimateItem>();
    reorderSourceItems.forEach((item) => map.set(item.id, item));
    return map;
  }, [reorderSourceItems]);

  const { visibleLineIds, visibleLineIdList } = useMemo(() => {
    const visibleLineIds = new Set<string>();
    const visibleLineIdList: string[] = [];
    for (const item of items) {
      if (item.item_type !== "line") continue;
      if (qualityFilter !== "all_lines" &&
        !matchesQualityFilter(qualityFlagsByItemId[item.id] ?? [], qualityFilter, item)) continue;
      visibleLineIds.add(item.id);
      visibleLineIdList.push(item.id);
    }
    return { visibleLineIds, visibleLineIdList };
  }, [items, qualityFilter, qualityFlagsByItemId]);

  const visibleSectionIds = useMemo(() => {
    const visible = new Set<string>();

    function walk(parentId: string | null): boolean {
      const list = visibleSourceItemsByParent.get(getParentKey(parentId)) ?? [];
      let hasVisibleLine = false;

      list.forEach((item) => {
        if (item.item_type === "line") {
          if (visibleLineIds.has(item.id)) {
            hasVisibleLine = true;
          }
          return;
        }

        const hasVisibleChild = walk(item.id);
        if (qualityFilter === "all_lines" || hasVisibleChild) {
          visible.add(item.id);
        }
        if (hasVisibleChild) {
          hasVisibleLine = true;
        }
      });

      return hasVisibleLine;
    }

    walk(null);
    return visible;
  }, [qualityFilter, visibleLineIds, visibleSourceItemsByParent]);

  const sectionTotalsById = useMemo(() => {
    const calcItems = items as EstimateItemRecord[];
    return computeAllSectionTotals({
      items: calcItems,
      marginMultiplier,
      discountCents,
      taxRateBp,
      laborRateById,
      isLaborSplitEnabled,
      ...sectionCalculation,
      sectionIds: visibleSectionIds,
    });
  }, [
    discountCents,
    isLaborSplitEnabled,
    items,
    laborRateById,
    marginMultiplier,
    sectionCalculation,
    taxRateBp,
    visibleSectionIds,
  ]);

  const getSectionTotals = useCallback(
    (sectionId: string) => sectionTotalsById.get(sectionId) ?? null,
    [sectionTotalsById]
  );

  const visibleItemsByParent = useMemo(() => {
    const map = new Map<string, EstimateItem[]>();
    visibleSourceItemsByParent.forEach((list, parentKey) => {
      const visibleList = list.filter((item) => {
        if (item.item_type === "line") {
          return visibleLineIds.has(item.id);
        }
        return visibleSectionIds.has(item.id);
      });
      if (visibleList.length > 0) {
        map.set(parentKey, visibleList);
      }
    });
    return map;
  }, [visibleLineIds, visibleSectionIds, visibleSourceItemsByParent]);

  const getVisibleItems = useCallback(
    (parentId: string | null) => {
      return visibleItemsByParent.get(getParentKey(parentId)) ?? EMPTY_ITEMS;
    },
    [visibleItemsByParent]
  );

  const hasVisibleRows = getVisibleItems(null).length > 0;

  return {
    itemsByParent,
    depthMap,
    itemById,
    bulkMoveDestinations,
    visibleLineIds,
    visibleSectionIds,
    sectionTotalsById,
    getSectionTotals,
    visibleItemsByParent,
    getVisibleItems,
    hasVisibleRows,
    visibleLineIdList,
  };
}
