"use client";

import { useCallback, useEffect, useRef } from "react";

import { useDashboardAssistant } from "@/components/assistant/dock-context";
import type { GridNavigationResult } from "@/hooks/useGridNavigation";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

/**
 * Declares to the assistant's chatbox what the editor already holds for its page:
 * the lines that carry « Prix manquant », the editor's own filter for them, and the
 * supplier comparison of a line. Nothing here reads data: the chatbox only calls
 * back into the editor.
 */
export function useEstimateAssistantTools({
  versionId, rows, itemByClientKey, itemById, qualityFlagsByItemId, missingPrices, qualityFilter, onQualityFilterChange,
  isReadOnly, navigation, isComparable, compareSuppliers,
}: {
  versionId: string | null | undefined;
  rows: readonly { rowId: string; columnKeys: readonly string[] }[];
  itemByClientKey: ReadonlyMap<string, EstimateItem>;
  itemById: ReadonlyMap<string, EstimateItem>;
  qualityFlagsByItemId: Readonly<Record<string, readonly string[] | undefined>>;
  missingPrices: number;
  qualityFilter: string | null | undefined;
  onQualityFilterChange(filter: "missing_price"): void;
  isReadOnly: boolean;
  navigation: Pick<GridNavigationResult, "selectCell">;
  /** Whether this saved line can open the supplier comparison now. */
  isComparable(item: EstimateItem): boolean;
  compareSuppliers(lineId: string): void;
}) {
  const register = useDashboardAssistant()?.registerEstimateTools;
  const focusPending = useRef(false);

  const focusFirstMissingPriceLine = useCallback(() => {
    const row = rows.find(({ rowId }) => {
      const item = itemByClientKey.get(rowId);
      return item?.item_type === "line" && (qualityFlagsByItemId[item.id] ?? []).includes("missing_price");
    });
    if (!row) return false;
    const itemId = itemByClientKey.get(row.rowId)?.id;
    if (!isReadOnly && row.columnKeys[0]) {
      navigation.selectCell({ rowId: row.rowId, columnKey: row.columnKeys[0] }, { focus: true });
    } else if (itemId) {
      const element = document.querySelector<HTMLElement>(`[role="grid"][aria-label="Lignes de devis"] [data-estimate-item-id="${itemId}"]`);
      if (element) {
        element.tabIndex = -1;
        element.focus({ preventScroll: false });
      }
    }
    return true;
  }, [rows, itemByClientKey, qualityFlagsByItemId, isReadOnly, navigation]);

  const showMissingPrices = useCallback(() => {
    if (qualityFilter === "missing_price") {
      focusFirstMissingPriceLine();
      return;
    }
    focusPending.current = true;
    onQualityFilterChange("missing_price");
  }, [qualityFilter, focusFirstMissingPriceLine, onQualityFilterChange]);

  // The filtered grid renders after the filter changes: focus its first line then.
  useEffect(() => {
    if (!focusPending.current || qualityFilter !== "missing_price") return;
    if (focusFirstMissingPriceLine()) focusPending.current = false;
  }, [qualityFilter, focusFirstMissingPriceLine]);

  useEffect(() => {
    if (!register || !versionId) return;
    return register({
      pathname: window.location.pathname, versionId, missingPrices, showMissingPrices,
      canCompareSuppliers: (lineId) => {
        const item = itemById.get(lineId);
        return item?.item_type === "line" && isComparable(item);
      },
      compareSuppliers,
    });
  }, [register, versionId, missingPrices, showMissingPrices, itemById, isComparable, compareSuppliers]);
}
