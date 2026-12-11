import { costingWorkbookHeaderName } from "@/lib/catalogue/costing-workbook";

/** A cell of a costing workbook sheet, as `sheet_to_json(ws, { header: 1, raw: true })` gives it. */
export type WorkbookSheetCell = string | number | boolean | null;

export const workbookCellText = (value: WorkbookSheetCell | undefined) => (value === null || value === undefined ? "" : String(value).trim());
export const orNull = (value: string) => value || null;

/** The first row that holds a header of the sheet, among the first ten: a title above the table is allowed. */
export function workbookHeaderRowOf(rows: readonly (readonly WorkbookSheetCell[])[], required: readonly string[]): number | null {
  const names = required.map(costingWorkbookHeaderName);
  for (let index = 0; index < Math.min(rows.length, 10); index += 1) {
    const header = new Set(rows[index].map(costingWorkbookHeaderName));
    if (names.every((name) => header.has(name))) return index;
  }
  return null;
}

/** Reads a row's cell by the key of a wanted header, found in the sheet's header row by its compared form. */
export function workbookCellReader<T extends Record<string, string>>(header: readonly WorkbookSheetCell[], columns: T) {
  const index = new Map(header.map((cell, position) => [costingWorkbookHeaderName(cell), position] as const).reverse());
  const positions = Object.fromEntries(Object.entries(columns).map(([key, name]) => [key, index.get(costingWorkbookHeaderName(name))]));
  return (cells: readonly WorkbookSheetCell[], key: keyof T): WorkbookSheetCell => {
    const position = positions[key as string];
    return position === undefined ? null : cells[position] ?? null;
  };
}
