"use client";

import { useMemo } from "react";

import { getCachedEditorSectionTotals } from "@/hooks/useEstimateEditorCalculation";
import {
  computeAllSectionTotals,
  type EstimateItemRecord,
  type SectionTotals,
} from "@/lib/estimate-calculations";
import { ITEMS_BY_PARENT_ROOT_KEY } from "@/lib/estimates/editor-item-tree";
import type { EstimateSectionCalculation } from "@/lib/estimates/editor-table-types";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];
type StoredSaleSplitItem = Pick<
  EstimateItemRecord,
  | "id"
  | "parent_id"
  | "item_type"
  | "snapshot_fo_ht_cents"
  | "snapshot_mo_ht_cents"
>;
type Input = {
  items: EstimateItem[];
  itemsByParent: Map<string, EstimateItem[]>;
  getSectionTotals: (id: string) => SectionTotals | null;
  marginMultiplier: number;
  discountCents: number;
  taxRateBp: number;
  laborRateById: Map<string, number>;
  isLaborSplitEnabled: boolean;
  sectionCalculation: EstimateSectionCalculation;
};

/**
 * Single-pass FO/MO split across root sections using the projected or issued
 * line amounts, without constructing per-line totals.
 */
export function computeStoredVersionSaleSplit(
  items: readonly StoredSaleSplitItem[]
): { foTotal: number; moTotal: number } {
  if (items.length === 0) return { foTotal: 0, moTotal: 0 };

  const rootSectionIds: string[] = [];
  const childrenByParent = new Map<string, StoredSaleSplitItem[]>();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item.parent_id === null) {
      if (item.item_type === "section") {
        rootSectionIds.push(item.id);
      }
      continue;
    }
    let siblings = childrenByParent.get(item.parent_id);
    if (!siblings) {
      siblings = [];
      childrenByParent.set(item.parent_id, siblings);
    }
    siblings.push(item);
  }

  if (rootSectionIds.length === 0) return { foTotal: 0, moTotal: 0 };

  let foTotal = 0;
  let moTotal = 0;
  const visitedSections = new Set<string>();
  const stack: string[] = [];

  for (let r = 0; r < rootSectionIds.length; r += 1) {
    const rootId = rootSectionIds[r];
    if (visitedSections.has(rootId)) continue;
    visitedSections.add(rootId);
    stack.push(rootId);

    while (stack.length > 0) {
      const sectionId = stack.pop();
      if (!sectionId) continue;
      const children = childrenByParent.get(sectionId);
      if (!children) continue;

      for (let c = 0; c < children.length; c += 1) {
        const child = children[c];
        if (child.item_type === "line") {
          foTotal += child.snapshot_fo_ht_cents ?? 0;
          moTotal += child.snapshot_mo_ht_cents ?? 0;
        } else if (child.item_type === "section" && !visitedSections.has(child.id)) {
          visitedSections.add(child.id);
          stack.push(child.id);
        }
      }
    }
  }

  return { foTotal, moTotal };
}

export function useEstimateTableTotals({
  items, itemsByParent, getSectionTotals, marginMultiplier, discountCents,
  taxRateBp, laborRateById, isLaborSplitEnabled, sectionCalculation,
}: Input) {
  // The footer describes the full version; table subtotals keep following the quick filter.
  const versionSaleSplit = useMemo(() => {
    if (sectionCalculation.useStoredLineAmounts) {
      return computeStoredVersionSaleSplit(items);
    }

    const sectionCalcInput = {
      items,
      marginMultiplier,
      discountCents,
      taxRateBp,
      laborRateById,
      isLaborSplitEnabled,
      ...sectionCalculation,
    };
    const totalsBySection =
      getCachedEditorSectionTotals(sectionCalcInput) ??
      computeAllSectionTotals(sectionCalcInput);

    let foTotal = 0;
    let moTotal = 0;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.parent_id !== null || item.item_type !== "section") continue;
      const totals = totalsBySection.get(item.id);
      foTotal += totals?.foTotalCents ?? 0;
      moTotal += totals?.moTotalCents ?? 0;
    }
    return { foTotal, moTotal };
  }, [items, marginMultiplier, discountCents, taxRateBp, laborRateById, isLaborSplitEnabled, sectionCalculation]);

  const grandTotals = useMemo(() => {
    const rootItems = itemsByParent.get(ITEMS_BY_PARENT_ROOT_KEY) ?? [];
    let foTotal = 0;
    let moTotal = 0;
    let htTotal = 0;
    for (let i = 0; i < rootItems.length; i += 1) {
      const item = rootItems[i];
      if (item.item_type !== "section") continue;
      const totals = getSectionTotals(item.id);
      if (!totals) continue;
      foTotal += totals.foTotalCents;
      moTotal += totals.moTotalCents;
      htTotal += totals.totalHtCents;
    }
    return { foTotal, moTotal, htTotal };
  }, [itemsByParent, getSectionTotals]);

  return { grandTotals, versionSaleSplit };
}
