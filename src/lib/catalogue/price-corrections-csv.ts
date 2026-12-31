import type { PriceBookIssueRow } from "@/lib/catalogue/csv-import";
import { toSemicolonCsvLine } from "@/lib/csv-security";
import { PRICE_CORRECTIONS_COLUMNS } from "@/lib/imports/price-corrections-header";

/** Said in the file, where the title and the quotes of the source file cannot be fixed any more. */
const SHIFTED_ROW_FIX = "Corriger la ligne dans le fichier d'origine ; sinon, vérifier ici chaque valeur, saisir le prix et vider la case error_code.";

/**
 * The rows to fix as a file the price import reads again: each value under a column of its own. It starts with the UTF-8
 * mark: without it a French Excel reads the accents wrong, and saves them wrong with the correction.
 */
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
      suggested_fix: (row.errorCode === "ROW_PAST_HEADINGS" ? SHIFTED_ROW_FIX : row.suggestedFix) ?? "",
    };
    return toSemicolonCsvLine(PRICE_CORRECTIONS_COLUMNS.map((column) => cells[column]));
  });
  return `\uFEFF${[PRICE_CORRECTIONS_COLUMNS.join(";"), ...lines].join("\n")}\n`;
}
