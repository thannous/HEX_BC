import { utils, write } from "xlsx";
import { describe, expect, it } from "vitest";

import { readSupplierBaseWorkbook } from "./supplier-base-workbook";

const HEADERS = ["Désignation", "Réf.", "Prix unitaire", "Unité de prix", "Date du prix", "Qté par cond."];

/** A supplier sheet of invented articles, each reference and price cell under the format of its row. */
function workbook(rows: Array<{ reference: number; format: string }>) {
  const sheet = utils.aoa_to_sheet([
    HEADERS,
    // 46000 is 9 December 2025 in Excel's 1900 date system.
    ...rows.map(({ reference }, index) => [`Tube fictif ${index}`, reference, 1234.5, "u", 46000, 1200]),
  ]);
  for (const [index, { format }] of rows.entries()) {
    for (const column of [1, 2, 5]) sheet[utils.encode_cell({ r: index + 1, c: column })].z = format;
  }
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, "Fournisseur Atlas");
  return Buffer.from(write(book, { type: "buffer", bookType: "xlsx" }));
}

describe("readSupplierBaseWorkbook", () => {
  it("reads a numeric reference as its digits under a locale tag or an accounting format, and its price as before", async () => {
    const formats = [
      "[$-40C]0", "[$-fr-FR]0", "_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-",
      "_-* # ##0 _€_-;-* # ##0 _€_-;_-* \"-\" _€_-;_-@_-", "_-* #,##0\\ _€_-;\\-* #,##0\\ _€_-;_-* \"-\"??\\ _€_-;_-@_-",
      "[$-40C]000000", "000000", "#,##0", "0.00E+00", "General", "0\" mm\"",
    ];
    const references = [
      3250614312345, 3250614312346, 3250614312347, 3250614312348, 3250614312349, 1234, 1235, 8199, 3250614312350, 8200, 40,
    ];
    const read = await readSupplierBaseWorkbook(workbook(formats.map((format, index) => ({ reference: references[index], format }))));
    expect(read.rows.map((row, index) => [formats[index], row.supplier_reference, row.price?.unit_decimal, row.packaging_quantity]))
      .toEqual([
        ["[$-40C]0", "3250614312345", "1234.50", 1200],
        ["[$-fr-FR]0", "3250614312346", "1234.50", 1200],
        [formats[2], "3250614312347", "1234.50", 1200],
        [formats[3], "3250614312348", "1234.50", 1200],
        [formats[4], "3250614312349", "1234.50", 1200],
        // The zeros a padded format shows are part of the code.
        ["[$-40C]000000", "001234", "1234.50", 1200],
        ["000000", "001235", "1234.50", 1200],
        ["#,##0", "8199", "1234.50", 1200],
        ["0.00E+00", "3250614312350", "1234.50", 1200],
        ["General", "8200", "1234.50", 1200],
        // Text the format adds is what the cell shows.
        ["0\" mm\"", "40 mm", "1234.50", 1200],
      ]);
  });
});
