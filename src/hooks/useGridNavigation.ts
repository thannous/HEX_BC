"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import { createGridEngine } from "@/hooks/grid-engine";
import { createGridModel } from "@/hooks/grid-model";
import type {
  GridNavigationOptions,
  GridNavigationResult,
} from "@/hooks/useGridNavigation.types";

export {
  isEditorElement,
  selectEditorText,
  writeEditorValue,
} from "@/hooks/grid-cell-editor";
export { createGridEngine } from "@/hooks/grid-engine";
export {
  createGridModel,
  getGridRangeBounds,
  GRID_RANGE_EDGE_BOTTOM,
  GRID_RANGE_EDGE_LEFT,
  GRID_RANGE_EDGE_RIGHT,
  GRID_RANGE_EDGE_TOP,
  hasGridCell,
  parseGridCellId,
  resolveGridMove,
  toGridCellId,
  type GridModel,
  type GridMove,
  type GridRangeBounds,
} from "@/hooks/grid-model";
export type {
  GridEditMode,
  GridNavigationOptions,
  GridNavigationResult,
  GridSelection,
} from "@/hooks/useGridNavigation.types";

/**
 * Grid navigation for the estimate editor, following the spreadsheet contract
 * (Excel, WAI-ARIA APG "grid"): one active cell, a rectangular range anchored
 * on it, a "replace" mode when typing over a cell and an "edit" mode on F2 or
 * double-click.
 *
 * The state lives outside React. A move notifies the rows, and only the rows
 * whose signature changed render again: the row left, the row entered and the
 * rows of a range. The navigation object handed to the tree never changes.
 *
 * Written deviations from Excel:
 * - Up/Down/Enter skip the rows that do not have the column (section rows only
 *   have a title), so a column of values is entered without renaming sections.
 * - Ctrl+Up/Down go to the first/last row of the column, not to the edge of
 *   the current data region.
 * - Ctrl+A keeps selecting the lines of the estimate (editor shortcut).
 * - Ctrl+R (fill right) is not taken: the columns of an estimate do not share
 *   a meaning, and the browser keeps its reload.
 */

export function useGridNavigation(options: GridNavigationOptions): GridNavigationResult {
  const [engine] = useState(createGridEngine);
  const model = useMemo(() => createGridModel(options.rows), [options.rows]);
  const disabled = Boolean(options.disabled);

  useLayoutEffect(() => {
    engine.setOptions(options);
  });

  useLayoutEffect(() => {
    engine.setModel(model, disabled);
  }, [engine, model, disabled]);

  useEffect(() => engine.connect(), [engine]);

  return engine.navigation;
}

type GridStoreLike = {
  subscribe?: (listener: () => void) => () => void;
  getRowSignature?: (rowId: string) => string;
  getActiveRowId?: () => string | null;
};

const subscribeToNothing = () => () => {};
const getEmptySignature = () => "";
const getNoRowId = () => null;

/**
 * Subscribes a row to the cells it shows: the row renders again only when its
 * active cell, its edited cell or its part of the selected range changes.
 */
export function useGridRowSignature(navigation: GridStoreLike, rowId: string): string {
  const getRowSignature = navigation.getRowSignature;
  return useSyncExternalStore(
    navigation.subscribe ?? subscribeToNothing,
    getRowSignature ? () => getRowSignature(rowId) : getEmptySignature,
    getEmptySignature
  );
}

/** The row of the active cell, for what follows it (breadcrumb, insertion). */
export function useGridActiveRowId(navigation: GridStoreLike): string | null {
  return useSyncExternalStore(
    navigation.subscribe ?? subscribeToNothing,
    navigation.getActiveRowId ?? getNoRowId,
    getNoRowId
  );
}
