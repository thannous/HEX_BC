import type {
  SpreadsheetCell,
  SpreadsheetNavigationResult,
  SpreadsheetNavigationRow,
} from "@/hooks/useSpreadsheetNavigation";

export type GridEditMode = "replace" | "edit";

export type GridSelection = {
  active: SpreadsheetCell;
  isRange: boolean;
  /** Columns covered by the selection, in display order. */
  columnKeys: string[];
  /** Rows of the selection, top to bottom, with the cells they really have. */
  rows: Array<{ rowId: string; columnKeys: string[] }>;
};

export type GridNavigationOptions = {
  rows: SpreadsheetNavigationRow[];
  disabled?: boolean;
  onActiveCellNotMounted?: (cell: SpreadsheetCell) => void;
  /** Rows moved by Page Up / Page Down. */
  getPageSize?: () => number;
  /** Delete on the selection. Return false to leave the key to the page. */
  onClearSelection?: (selection: GridSelection) => boolean | void;
  /** Ctrl+D on the selection. */
  onFillDown?: (selection: GridSelection) => void;
  /** Return false to leave Shift+click to the row selection. */
  shouldExtendOnShiftClick?: () => boolean;
};

export type GridNavigationResult = SpreadsheetNavigationResult & {
  /** True after a mouse press. A touch or pen tap edits instead, so the virtual keyboard opens. */
  selectsOnClick: boolean;
  isCellSelected: (cell: SpreadsheetCell) => boolean;
  getCellRangeEdges: (cell: SpreadsheetCell) => number;
  subscribe: (listener: () => void) => () => void;
  getRowSignature: (rowId: string) => string;
  getActiveRowId: () => string | null;
  /** The row selected by a gesture, excluding any focus the grid restores. */
  getSelectedRowId: () => string | null;
  clearCellSelection: () => void;
  getSelection: () => GridSelection | null;
  selectCell: (cell: SpreadsheetCell, options?: { focus?: boolean }) => void;
  focusActiveCell: () => void;
  startEditing: (cell: SpreadsheetCell, mode?: GridEditMode) => boolean;
  collapseSelection: () => void;
};
