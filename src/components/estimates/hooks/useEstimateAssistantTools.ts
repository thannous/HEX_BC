"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { EstimateLineFocusContext, EstimateLinesToPriceContext, GridSelectionContext } from "@/components/estimates/editor/estimate-line-focus-context";
import { useDashboardAssistant } from "@/components/assistant/dock-context";
import type { GridNavigationResult } from "@/hooks/useGridNavigation";
import { isPendingCreateEstimateItem } from "@/lib/estimates/editor-items";
import { getParentKey } from "@/lib/estimates/editor-item-tree";
import { isPricingRoundLine } from "@/lib/estimates/pricing-round";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

/**
 * Declares to the assistant's chatbox what the editor already holds for its page:
 * the lines to price (« Prix manquant » and « Non chiffrée », TI-746), the editor's own filter for them, the
 * supplier comparison of a line, the blockers of its last send check, and a line
 * shown by its identifier. Nothing here reads data: the chatbox only calls back
 * into the editor.
 */
export function useEstimateAssistantTools({
  versionId, rows, itemByClientKey, itemById, qualityFlagsByItemId, missingPrices, qualityFilter, onQualityFilterChange,
  isReadOnly, navigation, isComparable, compareSuppliers, itemsByParent, collapsedSectionIds, expandSection, sendBlockers = null,
  quickFilteredItems, onSearchChange,
}: {
  versionId: string | null | undefined;
  rows: readonly { rowId: string; columnKeys: readonly string[] }[];
  itemByClientKey: ReadonlyMap<string, EstimateItem>;
  itemById: ReadonlyMap<string, EstimateItem>;
  qualityFlagsByItemId: Readonly<Record<string, readonly string[] | undefined>>;
  /** Lines that carry « Prix manquant ». */
  missingPrices: number;
  qualityFilter: string | null | undefined;
  onQualityFilterChange(filter: "to_price" | "all_lines"): void;
  isReadOnly: boolean;
  navigation: Pick<GridNavigationResult, "selectCell" | "getSelectedRowId" | "focusActiveCell">;
  /** Whether this saved line can open the supplier comparison now. */
  isComparable(item: EstimateItem): boolean;
  compareSuppliers(lineId: string): void;
  /** Every item of the draft by parent, in display order, whatever quality filter or search is applied. */
  itemsByParent: ReadonlyMap<string, readonly EstimateItem[]>;
  collapsedSectionIds: ReadonlySet<string>;
  /** Opens a collapsed section, as its own toggle does. */
  expandSection(sectionId: string): void;
  /** The send check the editor already read for this draft (TI-742); null when there is none to show. */
  sendBlockers?: { count: number | null } | null;
  /** The items the member's search keeps (all of them without a search). */
  quickFilteredItems: readonly EstimateItem[];
  onSearchChange(value: string): void;
}) {
  const lineFocus = useContext(EstimateLineFocusContext);
  const linesToPriceRef = useContext(EstimateLinesToPriceContext);
  const register = useDashboardAssistant()?.registerEstimateTools;
  /**
   * The line the last click asked to show, for as long as that click's changes take to render: the first line without
   * a price (`missing`), or a line asked by its title (`line`).
   */
  const pending = useRef<{ itemId: string; until: number; kind: "missing" | "line"; focus: boolean } | null>(null);
  const searchHides = useCallback((itemId: string) => !quickFilteredItems.some((item) => item.id === itemId), [quickFilteredItems]);

  /** The first line to price in the draft's order, whatever the current quality filter, search or collapsed sections. */
  const firstMissingPriceLine = useCallback(() => {
    const walk = (parentId: string | null): string | null => {
      for (const item of itemsByParent.get(getParentKey(parentId)) ?? []) {
        if (item.item_type === "line" && isPricingRoundLine(item, qualityFlagsByItemId[item.id])) return item.id;
        if (item.item_type === "section") {
          const found = walk(item.id);
          if (found) return found;
        }
      }
      return null;
    };
    return walk(null);
  }, [itemsByParent, qualityFlagsByItemId]);

  const collapsedAncestors = useCallback((itemId: string) => {
    const ancestors: string[] = [];
    const seen = new Set<string>();
    for (let parentId = itemById.get(itemId)?.parent_id ?? null; parentId && !seen.has(parentId); parentId = itemById.get(parentId)?.parent_id ?? null) {
      seen.add(parentId);
      if (collapsedSectionIds.has(parentId)) ancestors.push(parentId);
    }
    return ancestors;
  }, [itemById, collapsedSectionIds]);

  // Without the focus (TI-746, a move asked by an answer), the line is selected and scrolled to, and the keyboard stays
  // where the member types: a key meant for the chatbox never edits the line.
  const focusLine = useCallback((itemId: string, focus = true) => {
    const row = rows.find(({ rowId }) => itemByClientKey.get(rowId)?.id === itemId);
    if (!row) return false;
    const element = () => document.querySelector<HTMLElement>(`[role="grid"][aria-label="Lignes de devis"] [data-estimate-item-id="${itemId}"]`);
    if (!isReadOnly && row.columnKeys[0]) {
      if (navigation.getSelectedRowId() !== row.rowId) navigation.selectCell({ rowId: row.rowId, columnKey: row.columnKeys[0] }, { focus });
      else if (focus) navigation.focusActiveCell();
      if (!focus) element()?.scrollIntoView?.({ block: "nearest" });
    } else {
      const shown = element();
      if (!shown) return false;
      if (focus) {
        shown.tabIndex = -1;
        shown.focus({ preventScroll: false });
      } else shown.scrollIntoView?.({ block: "nearest" });
    }
    return true;
  }, [rows, itemByClientKey, isReadOnly, navigation]);

  // « N lignes sans prix »: the editor's filter of the lines to price (« Prix manquant » and « Non chiffrée »), the
  // sections around the first such line opened, and the focus on that line once the grid renders it.
  const showMissingPrices = useCallback(({ focus = true }: { focus?: boolean } = {}) => {
    // The filter always applies, as from « Contrôles »; the member's search is left alone.
    if (qualityFilter !== "to_price") onQualityFilterChange("to_price");
    const itemId = firstMissingPriceLine();
    if (!itemId) {
      pending.current = null;
      return;
    }
    const closed = collapsedAncestors(itemId);
    for (const sectionId of closed) expandSection(sectionId);
    if (qualityFilter === "to_price" && closed.length === 0) {
      pending.current = null;
      focusLine(itemId, focus);
      return;
    }
    pending.current = { itemId, until: performance.now() + 2_000, kind: "missing", focus };
  }, [firstMissingPriceLine, collapsedAncestors, expandSection, qualityFilter, focusLine, onQualityFilterChange]);

  // A line named by the chatbox (TI-742): the member asked for that line, so whatever hides it gives way, as for the
  // editor's history (a search first, then a quality filter), and the focus lands on it.
  // « Lignes à chiffrer » shows every line to price: the round keeps it on for the lines it walks (TI-746).
  const filterHides = useCallback((itemId: string) => {
    const item = itemById.get(itemId);
    return qualityFilter !== "all_lines" && !(qualityFilter === "to_price" && item && isPricingRoundLine(item, qualityFlagsByItemId[itemId]));
  }, [itemById, qualityFilter, qualityFlagsByItemId]);
  const revealLine = useCallback((itemId: string) => {
    if (collapsedAncestors(itemId).length > 0) return;
    if (searchHides(itemId)) onSearchChange("");
    else if (filterHides(itemId)) onQualityFilterChange("all_lines");
  }, [collapsedAncestors, searchHides, onSearchChange, filterHides, onQualityFilterChange]);
  const showLine = useCallback((itemId: string, options?: { focus?: boolean }) => {
    if (itemById.get(itemId)?.item_type !== "line") return false;
    const focus = options?.focus !== false;
    for (const sectionId of collapsedAncestors(itemId)) expandSection(sectionId);
    if (focusLine(itemId, focus)) {
      pending.current = null;
      return true;
    }
    revealLine(itemId);
    pending.current = { itemId, until: performance.now() + 2_000, kind: "line", focus };
    return true;
  }, [itemById, collapsedAncestors, expandSection, focusLine, revealLine]);

  useEffect(() => {
    const target = pending.current;
    if (!target) return;
    if (performance.now() > target.until || focusLine(target.itemId, target.focus)) {
      pending.current = null;
      return;
    }
    if (target.kind === "line") {
      // The sections are open: a search, then a quality filter, still hides it; the click is over once nothing is left.
      if (collapsedAncestors(target.itemId).length === 0 && !searchHides(target.itemId) && !filterHides(target.itemId)) pending.current = null;
      else revealLine(target.itemId);
      return;
    }
    // Filter applied and sections open, yet the line is not rendered (a search hides it): the click is over.
    if (qualityFilter === "to_price" && collapsedAncestors(target.itemId).length === 0) pending.current = null;
  }, [qualityFilter, focusLine, collapsedAncestors, searchHides, filterHides, revealLine]);

  useLayoutEffect(() => {
    if (!lineFocus) return;
    lineFocus.current = showLine;
    return () => { lineFocus.current = null; };
  }, [lineFocus, showLine]);
  useLayoutEffect(() => {
    if (!linesToPriceRef) return;
    linesToPriceRef.current = showMissingPrices;
    return () => { linesToPriceRef.current = null; };
  }, [linesToPriceRef, showMissingPrices]);

  // « Non chiffrée » lines carry no quality flag: they join the « Prix manquant » ones in the chip's count.
  const linesToPrice = useMemo(() => missingPrices + [...itemById.values()].filter((item) =>
    item.item_type === "line" && item.pricing_status === "not_priced" && !qualityFlagsByItemId[item.id]?.includes("missing_price")).length, [missingPrices, itemById, qualityFlagsByItemId]);
  const sendBlockerCount = sendBlockers ? sendBlockers.count : undefined;
  useEffect(() => {
    if (!register || !versionId) return;
    return register({
      pathname: window.location.pathname, versionId, missingPrices: linesToPrice, showMissingPrices, showLine,
      sendBlockers: sendBlockerCount === undefined ? null : { count: sendBlockerCount },
      canCompareSuppliers: (lineId) => {
        const item = itemById.get(lineId);
        return item?.item_type === "line" && isComparable(item);
      },
      compareSuppliers,
    });
  }, [register, versionId, linesToPrice, showMissingPrices, showLine, sendBlockerCount, itemById, isComparable, compareSuppliers]);
}


export function useEstimateAssistantSelection({
  versionId, navigation, selectedLineIdList, itemById, itemByClientKey, visibleLineIds,
}: {
  versionId: string | null | undefined;
  navigation: Pick<GridNavigationResult, "clearCellSelection" | "getActiveRowId" | "getSelectedRowId" | "subscribe">;
  selectedLineIdList: readonly string[];
  itemById: ReadonlyMap<string, EstimateItem>;
  itemByClientKey: ReadonlyMap<string, EstimateItem>;
  visibleLineIds: ReadonlySet<string>;
}) {
  const gridSelection = useContext(GridSelectionContext);
  const reportAssistantSelection = useDashboardAssistant()?.setEstimateSelection;
  useLayoutEffect(() => () => { if (gridSelection) gridSelection.current = null; }, [gridSelection, versionId]);
  const hadCheckedLines = useRef(false);
  useLayoutEffect(() => {
    const hasCheckedLines = selectedLineIdList.length > 0;
    if (hadCheckedLines.current && !hasCheckedLines) navigation.clearCellSelection();
    hadCheckedLines.current = hasCheckedLines;
    if ((!reportAssistantSelection && !gridSelection) || !versionId) return;
    const pathname = window.location.pathname;
    const sync = () => {
      const rowKey = navigation.getActiveRowId();
      const item = selectedLineIdList.length === 1 ? itemById.get(selectedLineIdList[0])
        : selectedLineIdList.length === 0 && rowKey ? itemByClientKey.get(rowKey) : undefined;
      const line = item?.item_type === "line" && visibleLineIds.has(item.id) && !isPendingCreateEstimateItem(item) ? item : null;
      const selectedForWebMcp = line !== null && (selectedLineIdList.length === 1 || (rowKey !== null && navigation.getSelectedRowId() === rowKey));
      if (gridSelection) {
        const previous = gridSelection.current?.selected;
        // Keep the identity across ordinary renders, but renew it after deselection (even A → B → A).
        let selected = previous ?? null;
        if (!selectedForWebMcp) selected = null;
        else if (selected?.id !== line.id || selected.label !== line.title) selected = { id: line.id, label: line.title };
        gridSelection.current = { checked: selectedLineIdList, selected };
      }
      reportAssistantSelection?.({
        pathname, versionId, lineId: line?.id ?? null, label: line?.title ?? null,
        selectedForWebMcp,
      });
    };
    sync();
    return navigation.subscribe(sync);
  }, [gridSelection, reportAssistantSelection, versionId, navigation, selectedLineIdList, itemById, itemByClientKey, visibleLineIds]);
  useLayoutEffect(() => {
    if (!reportAssistantSelection || !versionId) return;
    const pathname = window.location.pathname;
    return () => reportAssistantSelection({ pathname, versionId, lineId: null, selectedForWebMcp: false });
  }, [reportAssistantSelection, versionId]);
}
