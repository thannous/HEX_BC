import type { PriceBookIssueRow } from "@/lib/catalogue/csv-import";
import { toSemicolonCsvLine } from "@/lib/csv-security";
import { PRICE_CORRECTIONS_COLUMNS } from "@/lib/imports/price-corrections-header";

/** The rows to fix as a file the price import reads again: each value under a column of its own. */
export function priceCorrectionsCsv(rejectedRows: PriceBookIssueRow[]): string {
  const lines = rejectedRows.map((row) => {
    const cells: Record<(typeof PRICE_CORRECTIONS_COLUMNS)[number], string> = {
      line_number: String(row.lineNumber),
      error_code: row.errorCode,
      error_message: row.reason,
      raw_supplier: row.rawSupplier,
      raw_reference: row.rawReference,
      raw_designation: row.rawDesignation,
      raw_price: row.rawPrice,
      raw_unit: row.rawUnit,
      raw_currency: row.rawCurrency,
      suggested_fix: row.suggestedFix ?? "",
    };
    return toSemicolonCsvLine(PRICE_CORRECTIONS_COLUMNS.map((column) => cells[column]));
  });
  return `${[PRICE_CORRECTIONS_COLUMNS.join(";"), ...lines].join("\n")}\n`;
}
