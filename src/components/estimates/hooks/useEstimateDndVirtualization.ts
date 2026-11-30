"use client";
import { isKitSection } from "@/lib/estimates/kit-presentation";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type RefObject,
} from "react";
import {
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DndContextProps,
} from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";

import { useVirtualList } from "@/hooks/useVirtualList";
import { type SpreadsheetCell } from "@/hooks/useSpreadsheetNavigation";
import { type EstimateQualityFlagKey } from "@/lib/estimate-quality";
import {
  buildHierarchyIndex,
  collectSubtreeMetrics,
  isAncestorOrSelf,
  resolveSectionLevel,
} from "@/lib/estimates/hierarchy";
import {
  type TreeConnectorMeta,
} from "@/lib/estimates/tree-connectors";
import {
  type SuggestionPreview,
} from "@/components/estimates/components/EstimateSuggestionRow";
import {
  ESTIMATE_EDITOR_VIRTUALIZATION_DEFAULT_OVERSCAN,
  ESTIMATE_EDITOR_VIRTUALIZATION_DEFAULT_ROW_ESTIMATE,
} from "@/lib/estimate-editor-virtualization";
import { getParentKey } from "@/lib/estimates/editor-item-tree";
import { getEstimateEditorItemClientKey } from "@/lib/estimates/editor-items";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

type EstimateVirtualizationConfig = {
  enabled?: boolean;
  rowEstimate?: number;
  overscan?: number;
  maxHeight?: number;
  containerHeight?: number;
};

const DEFAULT_VIRTUAL_MAX_HEIGHT = 640;
const EMPTY_ITEMS: EstimateItem[] = [];
const EMPTY_QUALITY_FLAGS: EstimateQualityFlagKey[] = [];
const EMPTY_SORTABLE_IDS: string[] = [];
// Module constants on purpose: `useSensor` memoises on the identity of its
// options. Written inline they were new at every render of the table, the
// drag-and-drop context changed with them, and every mounted row rendered again
// for each scroll step.
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 8 } };
const TOUCH_SENSOR_OPTIONS = { activationConstraint: { delay: 200, tolerance: 8 } };
const KEYBOARD_SENSOR_OPTIONS = { coordinateGetter: sortableKeyboardCoordinates };

export type VirtualizedItemRow = {
  key: string;
  kind: "item";
  item: EstimateItem;
  depth: number;
  treeConnectorMeta: TreeConnectorMeta;
  unitValue: string;
  supplyTypeValue: string;
  qualityFlags: EstimateQualityFlagKey[];
};

export type VirtualizedSuggestionRow = {
  key: string;
  kind: "suggestion";
  item: EstimateItem;
  suggestions: SuggestionPreview[];
};

export type VirtualizedRow = VirtualizedItemRow | VirtualizedSuggestionRow;

export type UseEstimateDndVirtualizationInput = {
  canReorder: boolean;
  maxSectionDepth: number;
  itemsByParent: Map<string, EstimateItem[]>;
  onReorder: (parentId: string | null, orderedIds: string[]) => void;
  onMoveItem: (
    itemId: string,
    fromParentId: string | null,
    toParentId: string | null,
    orderedSourceIds: string[],
    orderedTargetIds: string[]
  ) => void;
  hasVisibleRows: boolean;
  getVisibleItems: (parentId: string | null) => EstimateItem[];
  depthMap: Map<string, number>;
  mergedUnitDrafts: Record<string, string>;
  mergedSupplyTypeDrafts: Record<string, string>;
  qualityFlagsByItemId: Record<string, EstimateQualityFlagKey[]>;
  suggestionsByItemId: Map<string, SuggestionPreview[]>;
  virtualization?: EstimateVirtualizationConfig;
  tableCardRef: RefObject<HTMLDivElement | null>;
  scrollToItemId?: string | null;
  onScrollToItemHandled?: () => void;
  /** Row (item id or client key) to keep mounted while virtualized. */
  getPinnedRowId?: () => string | null;
};

export function useEstimateDndVirtualization({
  canReorder,
  maxSectionDepth,
  itemsByParent,
  onReorder,
  onMoveItem,
  hasVisibleRows,
  getVisibleItems,
  depthMap,
  mergedUnitDrafts,
  mergedSupplyTypeDrafts,
  qualityFlagsByItemId,
  suggestionsByItemId,
  virtualization,
  tableCardRef,
  scrollToItemId,
  onScrollToItemHandled,
  getPinnedRowId,
}: UseEstimateDndVirtualizationInput) {
  const shouldVirtualize = Boolean(virtualization?.enabled);

  const flattenedRows = useMemo(() => {
    if (!shouldVirtualize) return [] as VirtualizedRow[];

    const rows: VirtualizedRow[] = [];
    const walk = (parentId: string | null, ancestorLastChildFlags: boolean[] = []) => {
      const list = getVisibleItems(parentId);
      list.forEach((item, index) => {
        const clientKey = getEstimateEditorItemClientKey(item);
        const isLast = index === list.length - 1;
        const rowDepth = depthMap.get(item.id) ?? ancestorLastChildFlags.length;
        const hasVisibleChildren =
          item.item_type === "section" && getVisibleItems(item.id).length > 0;
        const treeConnectorMeta: TreeConnectorMeta = {
          depth: rowDepth,
          isLastChild: isLast,
          ancestorLastChildFlags,
          hasVisibleChildren,
        };
        rows.push({
          key: `item:${clientKey}`,
          kind: "item",
          item,
          depth: rowDepth,
          treeConnectorMeta,
          unitValue: mergedUnitDrafts[item.id] ?? "",
          supplyTypeValue: mergedSupplyTypeDrafts[item.id] ?? "",
          qualityFlags: qualityFlagsByItemId[item.id] ?? EMPTY_QUALITY_FLAGS,
        });

        const suggestions = suggestionsByItemId.get(item.id);
        if (suggestions && suggestions.length > 0) {
          rows.push({
            key: `suggestion:${clientKey}`,
            kind: "suggestion",
            item,
            suggestions,
          });
        }

        if (item.item_type === "section") {
          walk(item.id, [...ancestorLastChildFlags, isLast]);
        }
      });
    };

    walk(null);
    return rows;
  }, [
    depthMap,
    getVisibleItems,
    mergedSupplyTypeDrafts,
    mergedUnitDrafts,
    qualityFlagsByItemId,
    shouldVirtualize,
    suggestionsByItemId,
  ]);

  // The row holding the active cell stays mounted while it is scrolled out of
  // view: keyboard focus survives the scroll and typing still lands in it.
  const virtualRowIndexByItemIdRef = useRef<ReadonlyMap<string, number>>(new Map());
  const getPinnedIndex = useCallback(() => {
    const rowId = getPinnedRowId?.() ?? null;
    if (rowId === null) return null;
    return virtualRowIndexByItemIdRef.current.get(rowId) ?? null;
  }, [getPinnedRowId]);

  const {
    scrollRef: virtualScrollRef,
    virtualItems,
    totalSize: virtualTotalSize,
    measureElement,
    scrollToIndex,
    isVirtualized,
  } = useVirtualList({
    count: flattenedRows.length,
    enabled: shouldVirtualize && hasVisibleRows,
    estimateSize: virtualization?.rowEstimate ?? ESTIMATE_EDITOR_VIRTUALIZATION_DEFAULT_ROW_ESTIMATE,
    overscan: virtualization?.overscan ?? ESTIMATE_EDITOR_VIRTUALIZATION_DEFAULT_OVERSCAN,
    measure: "layout",
    getPinnedIndex,
  });

  const sensors = useSensors(
    useSensor(PointerSensor, POINTER_SENSOR_OPTIONS),
    useSensor(TouchSensor, TOUCH_SENSOR_OPTIONS),
    useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTIONS)
  );

  const itemById = useMemo(() => {
    const map = new Map<string, EstimateItem>();
    itemsByParent.forEach((siblings) => {
      siblings.forEach((item) => {
        map.set(item.id, item);
      });
    });
    return map;
  }, [itemsByParent]);

  const hierarchyIndex = useMemo(
    () => buildHierarchyIndex(Array.from(itemById.values())),
    [itemById]
  );

  const resolveDepth = useCallback(
    (itemId: string): number => {
      const fromMap = depthMap.get(itemId);
      if (fromMap !== undefined) return fromMap;

      let depth = 0;
      let currentParentId = itemById.get(itemId)?.parent_id ?? null;
      while (currentParentId) {
        const parent = itemById.get(currentParentId);
        if (!parent) break;
        depth += 1;
        currentParentId = parent.parent_id;
      }
      return depth;
    },
    [depthMap, itemById]
  );

  const isDescendantParent = useCallback(
    (targetParentId: string | null, activeItemId: string): boolean => {
      return isAncestorOrSelf(hierarchyIndex, activeItemId, targetParentId);
    },
    [hierarchyIndex]
  );

  const resolveSectionLevelForId = useCallback(
    (sectionId: string): number | null => {
      const level = resolveSectionLevel(hierarchyIndex, sectionId);
      if (level !== null) return level;
      const fallbackDepth = resolveDepth(sectionId);
      return fallbackDepth + 1;
    },
    [hierarchyIndex, resolveDepth]
  );

  const canMoveToParent = useCallback(
    (activeItem: EstimateItem, targetParentId: string | null): boolean => {
      if (targetParentId !== null) {
        const targetParent = itemById.get(targetParentId);
        if (!targetParent || targetParent.item_type !== "section") {
          return false;
        }
      }

      if (activeItem.item_type === "section") {
        if (
          targetParentId !== null &&
          isDescendantParent(targetParentId, activeItem.id)
        ) {
          return false;
        }

        const parentLevel =
          targetParentId === null
            ? null
            : resolveSectionLevelForId(targetParentId);
        if (targetParentId !== null && parentLevel === null) {
          return false;
        }

        const nextSectionLevel = (parentLevel ?? 0) + (isKitSection(activeItem) ? 0 : 1);
        if (nextSectionLevel > maxSectionDepth) {
          return false;
        }

        const metrics = collectSubtreeMetrics(hierarchyIndex, activeItem.id);
        if (nextSectionLevel + metrics.maxSectionRelativeDepth > maxSectionDepth) {
          return false;
        }

        return true;
      }

      if (targetParentId === null) {
        return false;
      }

      const parentLevel = resolveSectionLevelForId(targetParentId);
      return parentLevel !== null && parentLevel <= maxSectionDepth;
    },
    [
      hierarchyIndex,
      isDescendantParent,
      itemById,
      maxSectionDepth,
      resolveSectionLevelForId,
    ]
  );

  const handleDragEnd = useCallback(
    (event: Parameters<NonNullable<DndContextProps["onDragEnd"]>>[0]) => {
      if (!canReorder) return;
      const { active, over } = event;
      if (!over || active.id === over.id) return;

      const activeId = String(active.id);
      const overId = String(over.id);
      const activeItem = itemById.get(activeId);
      const overItem = itemById.get(overId);
      if (!activeItem) return;

      const activeParent =
        (active.data.current?.parentId as string | null | undefined) ??
        activeItem.parent_id ??
        null;
      const overParentFromData = over.data.current?.parentId as
        | string
        | null
        | undefined;
      const overParent =
        overParentFromData !== undefined
          ? overParentFromData
          : (overItem?.parent_id ?? null);

      let targetParentId = overParent;
      const canDropInsideSection = overItem?.item_type === "section";
      if (canDropInsideSection && canMoveToParent(activeItem, overItem.id)) {
        targetParentId = overItem.id;
      }
      if (!canMoveToParent(activeItem, targetParentId)) return;

      if (targetParentId === activeParent) {
        const siblings = itemsByParent.get(getParentKey(activeParent)) ?? EMPTY_ITEMS;
        const oldIndex = siblings.findIndex((item) => item.id === activeId);
        const newIndex = siblings.findIndex((item) => item.id === overId);
        if (oldIndex === -1 || newIndex === -1) return;

        const ordered = arrayMove(siblings, oldIndex, newIndex).map((item) => item.id);
        onReorder(activeParent, ordered);
        return;
      }

      const sourceSiblings =
        itemsByParent.get(getParentKey(activeParent)) ?? EMPTY_ITEMS;
      const targetSiblings =
        itemsByParent.get(getParentKey(targetParentId)) ?? EMPTY_ITEMS;
      const sourceIds = sourceSiblings.map((item) => item.id);
      if (!sourceIds.includes(activeId)) return;

      const orderedSourceIds = sourceIds.filter((id) => id !== activeId);
      const orderedTargetIds = targetSiblings
        .map((item) => item.id)
        .filter((id) => id !== activeId);
      const overIndex = orderedTargetIds.indexOf(overId);
      const insertIndex =
        targetParentId === overItem?.id || overIndex === -1
          ? orderedTargetIds.length
          : overIndex;
      orderedTargetIds.splice(insertIndex, 0, activeId);

      onMoveItem(
        activeId,
        activeParent,
        targetParentId,
        orderedSourceIds,
        orderedTargetIds
      );
    },
    [canMoveToParent, canReorder, itemById, itemsByParent, onMoveItem, onReorder]
  );

  // Every row of the list, not only the mounted window, as dnd-kit does for its
  // own virtualized lists: the sortable context then keeps the same value while
  // the grid scrolls or while an existing row is edited without changing order.
  const previousSortableIdsRef = useRef<string[]>(EMPTY_SORTABLE_IDS);
  const virtualizedSortableIds = useMemo(() => {
    if (!canReorder || !isVirtualized) {
      previousSortableIdsRef.current = EMPTY_SORTABLE_IDS;
      return EMPTY_SORTABLE_IDS;
    }

    const ids: string[] = [];
    flattenedRows.forEach((row) => {
      if (row.kind === "item") {
        ids.push(row.item.id);
      }
    });

    const previous = previousSortableIdsRef.current;
    if (
      previous.length === ids.length &&
      previous.every((id, index) => id === ids[index])
    ) {
      return previous;
    }

    previousSortableIdsRef.current = ids;
    return ids;
  }, [canReorder, flattenedRows, isVirtualized]);

  const virtualRowIndexByItemId = useMemo(() => {
    const map = new Map<string, number>();
    if (!isVirtualized) return map;

    flattenedRows.forEach((row, index) => {
      if (row.kind === "item") {
        map.set(row.item.id, index);
        map.set(getEstimateEditorItemClientKey(row.item), index);
      }
    });
    return map;
  }, [flattenedRows, isVirtualized]);
  useLayoutEffect(() => {
    virtualRowIndexByItemIdRef.current = virtualRowIndexByItemId;
  }, [virtualRowIndexByItemId]);

  const handleNavigationCellNotMounted = useCallback(
    (cell: SpreadsheetCell) => {
      if (!isVirtualized) return;
      const rowIndex = virtualRowIndexByItemId.get(cell.rowId);
      if (rowIndex === undefined) return;
      scrollToIndex(rowIndex);
    },
    [isVirtualized, scrollToIndex, virtualRowIndexByItemId]
  );

  useEffect(() => {
    if (!scrollToItemId) return;

    let frameId: number | null = null;
    const scrollToRow = () => {
      const rowElement = tableCardRef.current?.querySelector<HTMLElement>(
        `[data-estimate-item-id="${scrollToItemId}"]`
      );
      if (rowElement) {
        rowElement.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
      }
      onScrollToItemHandled?.();
    };

    if (isVirtualized) {
      const rowIndex = virtualRowIndexByItemId.get(scrollToItemId);
      if (rowIndex === undefined) {
        // Keep the target pending so a subsequent render (e.g. after a filter
        // update) can still scroll once the row becomes visible.
        return;
      }
      scrollToIndex(rowIndex);
      frameId = window.requestAnimationFrame(scrollToRow);
    } else {
      scrollToRow();
    }

    return () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
    };
  }, [
    isVirtualized,
    onScrollToItemHandled,
    scrollToIndex,
    scrollToItemId,
    tableCardRef,
    virtualRowIndexByItemId,
  ]);

  const virtualBodyStyle = useMemo(() => {
    if (!isVirtualized) return undefined;
    const maxHeight =
      virtualization?.maxHeight ??
      virtualization?.containerHeight ??
      DEFAULT_VIRTUAL_MAX_HEIGHT;
    return {
      maxHeight: `${maxHeight}px`,
      overflowY: "auto" as const,
    };
  }, [isVirtualized, virtualization?.containerHeight, virtualization?.maxHeight]);

  return {
    sensors,
    handleDragEnd,
    flattenedRows,
    virtualScrollRef,
    virtualItems,
    virtualTotalSize,
    measureElement,
    isVirtualized,
    virtualizedSortableIds,
    virtualBodyStyle,
    handleNavigationCellNotMounted,
  };
}
