/** Keep untrusted text inert when a CSV is opened in a spreadsheet. */
export function neutralizeCsvFormulaCell(value: string): string {
  return /^[\p{Cc}\p{Cf}\s]*[=+\-@]/u.test(value) ? `'${value}` : value;
}

/** One text cell of a semicolon-separated CSV. */
export function csvTextCell(value: string): string {
  const safeValue = neutralizeCsvFormulaCell(value);
  return /[;"\n\r]/.test(safeValue) ? `"${safeValue.replace(/"/g, "\"\"")}"` : safeValue;
}

/** One semicolon-separated line of text cells. */
export function toSemicolonCsvLine(values: string[]): string {
  return values.map(csvTextCell).join(";");
}

/** A number as the French exports write it (« -1 », « -0,50 »): it stays a number. */
const FRENCH_NUMBER = /^-?\d+(?:,\d+)?$/;

/** One cell of a semicolon-separated CSV whose columns hold texts and written numbers. */
export function csvCell(value: string): string {
  return FRENCH_NUMBER.test(value) ? value : csvTextCell(value);
}

/** One cell of a table copied to the clipboard, tab-separated: one line, texts and written numbers. */
export function clipboardCell(value: string | number): string {
  const text = String(value).replace(/[\t\r\n]+/g, " ").trim();
  if (FRENCH_NUMBER.test(text)) return text;
  const safeText = neutralizeCsvFormulaCell(text);
  // A spreadsheet reads a cell that starts with a quote as a quoted one.
  return safeText.startsWith("\"") ? `"${safeText.replace(/"/g, "\"\"")}"` : safeText;
}

export function serializeSpreadsheetCsv(
  rows: readonly (readonly (string | number)[])[],
  utils: Pick<typeof import("xlsx").utils, "aoa_to_sheet" | "sheet_to_csv">,
): string {
  const safeRows = rows.map((row) => row.map((cell) =>
    typeof cell === "string" ? neutralizeCsvFormulaCell(cell) : cell));
  // SheetJS quotes LF with its default row separator, but leaves a bare CR unquoted.
  const forceQuotes = safeRows.some((row) => row.some((cell) => typeof cell === "string" && cell.includes("\r")));
  return utils.sheet_to_csv(utils.aoa_to_sheet(safeRows), { FS: ";", forceQuotes });
}
