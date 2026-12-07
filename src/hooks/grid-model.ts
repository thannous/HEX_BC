import { findRowWithColumn } from "@/hooks/grid-row-search";
import type {
  SpreadsheetCell,
  SpreadsheetNavigationRow,
} from "@/hooks/useSpreadsheetNavigation";

const CELL_ID_SEPARATOR = "::";
export const DEFAULT_PAGE_SIZE = 10;

export const GRID_RANGE_EDGE_TOP = 1;
export const GRID_RANGE_EDGE_RIGHT = 2;
export const GRID_RANGE_EDGE_BOTTOM = 4;
export const GRID_RANGE_EDGE_LEFT = 8;

export type GridMove =
  | "left"
  | "right"
  | "up"
  | "down"
  | "rowStart"
  | "rowEnd"
  | "gridStart"
  | "gridEnd"
  | "edgeUp"
  | "edgeDown"
  | "pageUp"
  | "pageDown"
  | "next"
  | "previous";

export type GridModel = {
  rowOrder: string[];
  rowIndexById: Map<string, number>;
  /** Column keys of each row, by row index. Rows share the same array. */
  rowColumns: string[][];
  /** Every column of the grid, in display order. */
  columnOrder: string[];
  columnIndex: Map<string, number>;
};

export type GridRangeBounds = {
  rowStart: number;
  rowEnd: number;
  columnStart: number;
  columnEnd: number;
};

export function toGridCellId(cell: SpreadsheetCell) {
  return `${cell.rowId}${CELL_ID_SEPARATOR}${cell.columnKey}`;
}

export function parseGridCellId(cellId: string): SpreadsheetCell | null {
  const index = cellId.lastIndexOf(CELL_ID_SEPARATOR);
  if (index <= 0) return null;
  return {
    rowId: cellId.slice(0, index),
    columnKey: cellId.slice(index + CELL_ID_SEPARATOR.length),
  };
}

function mergeColumnOrder(order: string[], columns: string[]) {
  let previousIndex = -1;
  for (const key of columns) {
    const existingIndex = order.indexOf(key);
    if (existingIndex >= 0) {
      previousIndex = existingIndex;
      continue;
    }
    previousIndex += 1;
    order.splice(previousIndex, 0, key);
  }
}

export function createGridModel(rows: SpreadsheetNavigationRow[]): GridModel {
  const rowOrder: string[] = [];
  const rowIndexById = new Map<string, number>();
  const rowColumns: string[][] = [];
  const columnOrder: string[] = [];
  // Thousands of rows share a handful of column lists: normalize each once.
  const normalized = new Map<string[], string[]>();

  for (const row of rows) {
    let columns = normalized.get(row.columnKeys);
    if (!columns) {
      columns = row.columnKeys.filter(
        (key, index, keys) => key.trim().length > 0 && keys.indexOf(key) === index
      );
      normalized.set(row.columnKeys, columns);
      mergeColumnOrder(columnOrder, columns);
    }
    if (columns.length === 0 || rowIndexById.has(row.rowId)) continue;
    rowIndexById.set(row.rowId, rowOrder.length);
    rowOrder.push(row.rowId);
    rowColumns.push(columns);
  }

  const columnIndex = new Map<string, number>();
  columnOrder.forEach((key, index) => columnIndex.set(key, index));

  return { rowOrder, rowIndexById, rowColumns, columnOrder, columnIndex };
}

export function hasGridCell(model: GridModel, cell: SpreadsheetCell) {
  const rowIndex = model.rowIndexById.get(cell.rowId);
  if (rowIndex === undefined) return false;
  return model.rowColumns[rowIndex].includes(cell.columnKey);
}

/**
 * The cell reached from `cell` by `move`. Returns the same cell at an edge of
 * the grid, and null when the cell is not part of the model.
 */
export function resolveGridMove(
  model: GridModel,
  cell: SpreadsheetCell,
  move: GridMove,
  pageSize: number = DEFAULT_PAGE_SIZE
): SpreadsheetCell | null {
  const rowIndex = model.rowIndexById.get(cell.rowId);
  if (rowIndex === undefined) return null;
  const columns = model.rowColumns[rowIndex];
  const columnPosition = columns.indexOf(cell.columnKey);
  if (columnPosition < 0) return null;

  const lastRowIndex = model.rowOrder.length - 1;
  const at = (targetRowIndex: number, columnKey: string): SpreadsheetCell => ({
    rowId: model.rowOrder[targetRowIndex],
    columnKey,
  });
  const inColumn = (targetRowIndex: number) =>
    targetRowIndex < 0 ? cell : at(targetRowIndex, cell.columnKey);

  switch (move) {
    case "left":
      return columnPosition > 0 ? at(rowIndex, columns[columnPosition - 1]) : cell;
    case "right":
      return columnPosition < columns.length - 1
        ? at(rowIndex, columns[columnPosition + 1])
        : cell;
    case "rowStart":
      return at(rowIndex, columns[0]);
    case "rowEnd":
      return at(rowIndex, columns[columns.length - 1]);
    case "up":
      return rowIndex > 0
        ? inColumn(findRowWithColumn(model, cell.columnKey, rowIndex - 1, 0))
        : cell;
    case "down":
      return rowIndex < lastRowIndex
        ? inColumn(findRowWithColumn(model, cell.columnKey, rowIndex + 1, lastRowIndex))
        : cell;
    case "edgeUp":
      return inColumn(findRowWithColumn(model, cell.columnKey, 0, rowIndex));
    case "edgeDown":
      return inColumn(findRowWithColumn(model, cell.columnKey, lastRowIndex, rowIndex));
    case "pageUp":
    case "pageDown": {
      const direction = move === "pageDown" ? 1 : -1;
      const size = Math.max(1, Math.floor(pageSize));
      const targetIndex = Math.min(lastRowIndex, Math.max(0, rowIndex + direction * size));
      if (targetIndex === rowIndex) return cell;
      const edge = direction > 0 ? lastRowIndex : 0;
      const beyond = findRowWithColumn(model, cell.columnKey, targetIndex, edge);
      if (beyond >= 0) return at(beyond, cell.columnKey);
      return inColumn(
        findRowWithColumn(model, cell.columnKey, targetIndex, rowIndex + direction)
      );
    }
    case "gridStart":
      return at(0, model.rowColumns[0][0]);
    case "gridEnd": {
      const lastColumns = model.rowColumns[lastRowIndex];
      return at(lastRowIndex, lastColumns[lastColumns.length - 1]);
    }
    case "next": {
      if (columnPosition < columns.length - 1) {
        return at(rowIndex, columns[columnPosition + 1]);
      }
      return rowIndex < lastRowIndex ? at(rowIndex + 1, model.rowColumns[rowIndex + 1][0]) : cell;
    }
    case "previous": {
      if (columnPosition > 0) return at(rowIndex, columns[columnPosition - 1]);
      if (rowIndex === 0) return cell;
      const previousColumns = model.rowColumns[rowIndex - 1];
      return at(rowIndex - 1, previousColumns[previousColumns.length - 1]);
    }
    default:
      return cell;
  }
}

export function getGridRangeBounds(
  model: GridModel,
  anchor: SpreadsheetCell,
  extent: SpreadsheetCell
): GridRangeBounds | null {
  const anchorRow = model.rowIndexById.get(anchor.rowId);
  const extentRow = model.rowIndexById.get(extent.rowId);
  const anchorColumn = model.columnIndex.get(anchor.columnKey);
  const extentColumn = model.columnIndex.get(extent.columnKey);
  if (
    anchorRow === undefined ||
    extentRow === undefined ||
    anchorColumn === undefined ||
    extentColumn === undefined
  ) {
    return null;
  }
  return {
    rowStart: Math.min(anchorRow, extentRow),
    rowEnd: Math.max(anchorRow, extentRow),
    columnStart: Math.min(anchorColumn, extentColumn),
    columnEnd: Math.max(anchorColumn, extentColumn),
  };
}
