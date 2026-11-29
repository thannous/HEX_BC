import { utils, write } from "xlsx";
import { describe, expect, it } from "vitest";

import { readSupplierBaseWorkbook, readSupplierBaseWorkbookCells } from "./supplier-base-workbook";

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
      // The section and condition Excel uses for the value, a scaling comma, phone groups, a colour tag, a format
      // that shows nothing of the number (review of lot 6).
      "[<=99999]00000;00000-0000", "0,", "0# ## ## ## ##", "[Blue]#,##0", "dd/mm/yyyy",
      // Groups the format writes the code with, thousands grouped by spaces, a point with no decimals (round 2).
      "00 00 00 00 00", "0 000", "0.###",
      // The Text format, where a long code typed as a number shows « 3.25061E+12 » (round 6).
      "@", "@",
    ];
    const references = [
      3250614312345, 3250614312346, 3250614312347, 3250614312348, 3250614312349, 1234, 1235, 8199, 3250614312350, 8200, 40,
      1234567, 3250614312351, 612345678, 1234, 123456789,
      1234567890, 1234, 1234, 3250614312352, 9007199254740992,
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
        ["[<=99999]00000;00000-0000", "00123-4567", "1234.50", 1200],
        // « 3250614312 » would be a truncated code.
        ["0,", "3250614312351", "1234.50", 1200],
        ["0# ## ## ## ##", "06 12 34 56 78", "1234.50", 1200],
        ["[Blue]#,##0", "1234", "1234.50", 1200],
        // A date out of range shows nothing: the digits, not a missing reference.
        ["dd/mm/yyyy", "123456789", "1234.50", 1200],
        ["00 00 00 00 00", "12 34 56 78 90", "1234.50", 1200],
        ["0 000", "1234", "1234.50", 1200],
        ["0.###", "1234", "1234.50", 1200],
        ["@", "3250614312352", "1234.50", 1200],
        ["@", "9007199254740992", "1234.50", 1200],
      ]);
    expect(read.rows[15]?.issues).not.toContain("missing_reference");
  });

  it("sends each number format once per sheet, so that one long format on every cell stays within the text budget", async () => {
    // A format Excel accepts (at most 255 characters) whose text only shows for text cells, on every number of a
    // 1 000 × 60 sheet: each number shows as itself.
    const format = `0;-0;0;"${"x".repeat(240)}"`;
    const sheet = utils.aoa_to_sheet([
      [...HEADERS, ...Array.from({ length: 54 }, (_, index) => `Colonne ${index}`)],
      ...Array.from({ length: 999 }, (_, row) => [`Tube fictif ${row}`, 3250614300000 + row, 12.5, "u", 46000, 4, ...Array.from({ length: 54 }, (_, column) => row + column)]),
    ]);
    for (const key of Object.keys(sheet)) if (!key.startsWith("!") && typeof sheet[key].v === "number") sheet[key].z = format;
    const book = utils.book_new();
    utils.book_append_sheet(book, sheet, "Fournisseur Atlas");
    const cells = await readSupplierBaseWorkbookCells(Buffer.from(write(book, { type: "buffer", bookType: "xlsx" })));
    expect(cells.sheets[0]?.formats).toEqual([format]);
    // Sent with every cell, the format alone would weigh about 15 MB here.
    expect(JSON.stringify(cells).length).toBeLessThan(3_000_000);
    expect(JSON.stringify(cells.sheets[0]?.rows)).not.toContain(format);
    const read = await readSupplierBaseWorkbook(Buffer.from(write(book, { type: "buffer", bookType: "xlsx" })));
    expect(read.rows.slice(0, 2).map((row) => row.supplier_reference)).toEqual(["3250614300000", "3250614300001"]);
  });
});
