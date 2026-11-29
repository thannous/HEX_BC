import { utils, write } from "xlsx";
import { describe, expect, it } from "vitest";

import { previewMaterialRequestWorkbook } from "./workbook-preview";

function workbook(sheets: Record<string, unknown[][]>) {
  const result = utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    utils.book_append_sheet(result, utils.aoa_to_sheet(rows), name);
  }
  return Buffer.from(write(result, { type: "buffer", bookType: "xlsx" }));
}

describe("material request workbook preview", () => {
  it("keeps the source row numbers, decimal quantities, references and optional fields below a title", async () => {
    const input = workbook({ Matériel: [
      ["Demande de matériel fictive"], [],
      ["Référence", "Désignation", "Dimension", "Quantité", "Unité", "Zone", "Matière"],
      ["00025", "Tube inox 316L", "Ø 28 mm", 12.5, "m", "Local technique", "Inox"],
      [],
      ["TEST-02", "Coude inox", "Ø 28 mm", "2,750", "pièce"],
      [null, "Total", null, 15.25],
    ] });
    expect(await previewMaterialRequestWorkbook(input)).toMatchObject({
      sheet_name: "Matériel", sheet_names: ["Matériel"], header_row: 3, omitted_rows: 0, issues: [],
      rows: [
        { row_number: 4, line: { original_text: "Tube inox 316L", product_type: "Tube inox 316L", reference: "00025",
          dimension: "Ø 28 mm", quantity: 13, unit: "m", zone: "Local technique", material: "Inox" },
        selected: true, remarks: [{ code: "rounded", message: "Arrondi de 12,5" }] },
        { row_number: 6, line: { original_text: "Coude inox", product_type: "Coude inox", reference: "TEST-02",
          dimension: "Ø 28 mm", quantity: 3, unit: "pièce" },
        selected: true, remarks: [{ code: "rounded", message: "Arrondi de 2,75" }] },
      ],
    });
  });

  it("allows a different recognized sheet and reports incomplete rows without inventing a quantity", async () => {
    const input = workbook({ Notes: [["Désignation"], ["Brève description"]], Tube: [["Article", "Qté"], ["Tube", 1]],
      Raccords: [["Libellé", "Qty", "Unité"], ["Coude", "4,1234", "pièce"], [null, 3, "pièce"], ["Té", null, "pièce"]] });
    const preview = await previewMaterialRequestWorkbook(input, { sheet: "Raccords" });
    expect(preview.sheet_names).toEqual(["Notes", "Tube", "Raccords"]);
    expect(preview.rows.map(({ row_number, line, selected }) => [row_number, line.quantity, selected])).toEqual([[2, 5, true], [4, undefined, false]]);
    expect(preview.rows[1]?.remarks).toEqual([{ code: "no_quantity", message: "Sans quantité" }]);
    expect(preview.issues).toEqual([
      { row_number: 3, message: "Désignation manquante ou illisible. Ligne écartée." },
    ]);
  });

  it("does not treat dates as quantities or repeated headers as articles", async () => {
    const input = workbook({ Matériel: [
      ["Désignation", "Quantité"], ["Coude", new Date("2026-11-26T00:00:00Z")],
      ["Désignation", "Quantité"], ["Tube", 5],
    ] });
    const preview = await previewMaterialRequestWorkbook(input);
    expect(preview.rows.map(({ row_number, line }) => [row_number, line.quantity])).toEqual([[2, undefined], [4, 5]]);
    expect(preview.issues).toEqual([]);
  });

  it("reports rows beyond the request limit and lets the header row of an unrecognized table be chosen", async () => {
    const input = workbook({ Matériel: [["Article", "Quantité"], ...Array.from({ length: 302 }, (_, i) => ["Tube " + i, 1])] });
    const preview = await previewMaterialRequestWorkbook(input);
    expect(preview.rows).toHaveLength(300);
    expect(preview.omitted_rows).toBe(2);
    await expect(previewMaterialRequestWorkbook(workbook({ Notes: [["Titre"], ["abc"]] }))).resolves.toMatchObject({
      sheet_name: "Notes", header_row: null, columns: [], rows: [], first_rows: [{ row_number: 1 }, { row_number: 2 }],
    });
  });

  it("reads a numeric reference as its digits under a locale tag or an accounting format, and its quantity as before", async () => {
    // Invented codes; the formats are those Excel writes for a French sheet. SheetJS shows the tag as « $ ».
    const formats = [
      "[$-40C]0", "[$-fr-FR]0", "_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-",
      "_-* # ##0 _€_-;-* # ##0 _€_-;_-* \"-\" _€_-;_-@_-", "_-* #,##0\\ _€_-;\\-* #,##0\\ _€_-;_-* \"-\"??\\ _€_-;_-@_-",
      "[$-40C]000000", "#,##0", "0.00E+00",
      // The section and condition Excel uses for the value, a scaling comma, a colour tag (review of lot 6).
      "[<=99999]00000;00000-0000", "000000;000000;00000000", "0,", "[Red]#,##0", "0#########", "0.###",
      // The Text format, where a long code typed as a number shows « 3.25061E+12 » (round 6).
      "@", "@",
    ];
    const values = [3250614312345, 3250614312346, 3250614312347, 3250614312348, 3250614312349, 1234, 8199, 3250614312350, 1234567, 0, 3250614312351, 1234, 12, 1234, 3250614312352, 9007199254740992];
    const book = utils.book_new();
    const sheet = utils.aoa_to_sheet([["Référence", "Désignation", "Quantité"], ...values.map((value, index) => [value, `Tube ${index}`, 1200])]);
    for (const [index, format] of formats.entries()) {
      sheet[utils.encode_cell({ r: index + 1, c: 0 })].z = format;
      sheet[utils.encode_cell({ r: index + 1, c: 2 })].z = format;
    }
    utils.book_append_sheet(book, sheet, "Matériel");
    const preview = await previewMaterialRequestWorkbook(Buffer.from(write(book, { type: "buffer", bookType: "xlsx" })));
    expect(preview.rows.map(({ line }, index) => [formats[index], line.reference, line.quantity])).toEqual([
      ["[$-40C]0", "3250614312345", 1200],
      ["[$-fr-FR]0", "3250614312346", 1200],
      [formats[2], "3250614312347", 1200],
      [formats[3], "3250614312348", 1200],
      [formats[4], "3250614312349", 1200],
      // The zeros a padded format shows are part of the code.
      ["[$-40C]000000", "001234", 1200],
      ["#,##0", "8199", 1200],
      ["0.00E+00", "3250614312350", 1200],
      ["[<=99999]00000;00000-0000", "00123-4567", 1200],
      ["000000;000000;00000000", "00000000", 1200],
      // « 3250614312 » would be a truncated code.
      ["0,", "3250614312351", 1200],
      ["[Red]#,##0", "1234", 1200],
      ["0#########", "012", 1200],
      // « 1234. » would not match the code « 1234 ».
      ["0.###", "1234", 1200],
      ["@", "3250614312352", 1200],
      ["@", "9007199254740992", 1200],
    ]);
  });

  it("limits concurrent readers and releases the slot after the work completes", async () => {
    const input = workbook({ Matériel: [["Article", "Quantité"], ["Tube", 1]] });
    const pending = [previewMaterialRequestWorkbook(input), previewMaterialRequestWorkbook(input)];
    await expect(previewMaterialRequestWorkbook(input)).rejects.toThrow(/est en cours/);
    await Promise.all(pending);
    await expect(previewMaterialRequestWorkbook(input)).resolves.toMatchObject({ sheet_name: "Matériel" });
  });
});
