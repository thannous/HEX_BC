/** The columns of the rejected rows the price import exports, for the office to fix and load again. */
export const PRICE_CORRECTIONS_COLUMNS = [
  "line_number",
  "error_code",
  "error_message",
  "raw_supplier",
  "raw_reference",
  "raw_designation",
  "raw_price",
  "raw_unit",
  "raw_currency",
  "suggested_fix",
] as const;

/** The article under its columns, or under the only one of the files exported before the reference had its own. */
const ARTICLE_COLUMNS = ["raw_reference", "raw_designation", "raw_product"];

/**
 * Whether these cells are the header of a corrections file: the supplier, the price and one article column, without
 * which nothing can be imported. The others may have been deleted, moved or completed in the meantime.
 */
export function isPriceCorrectionsHeader(row: unknown): boolean {
  if (!Array.isArray(row)) return false;
  const cells = new Set(row.map((cell) => (typeof cell === "string" ? cell.trim() : cell)));
  return cells.has("raw_supplier") && cells.has("raw_price") && ARTICLE_COLUMNS.some((column) => cells.has(column));
}
