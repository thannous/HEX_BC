import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import { inspectCostingWorkbookColumns, readCostingWorkbookRows } from "./costing-workbook";
import {
  COSTING_WORKBOOK_MAX_BODY_BYTES,
  COSTING_WORKBOOK_MAX_ROWS,
  costingWorkbookImportSchema,
} from "./costing-workbook-contract";
import {
  COSTING_WORKBOOK_MAX_CELLS,
  COSTING_WORKBOOK_MAX_TEXT,
  applyWorkbookFileEdits,
  CostingWorkbookFileError,
  costingWorkbookImportBody,
  readCostingWorkbookFile,
  workbookFileHiddenRows,
  workbookFileSheet,
  workbookFileUnreadColumns,
} from "./costing-workbook-file";

/**
 * Failure modes, written before the code (TI-690, lot 1: the browser reads the costing workbook's « All_data »
 * sheet and sends its rows, as SheetJS gives them, to POST /api/catalogue/workbook-import). Every row is
 * invented.
 *  1. The rows of another sheet are sent (the first sheet, or a summary sheet), or a workbook without
 *     « All_data » is sent anyway instead of refused in one sentence naming the sheet.
 *  2. The rows no longer match the spreadsheet's rows: a blank row in the middle is dropped, or a sheet whose
 *     used range does not start at A1 shifts every row, so the issues the office reads name the wrong row.
 *  3. A sheet formatted far beyond its data (used range up to row 1 048 576 or column XFD) makes the browser
 *     build millions of empty cells, or sends thousands of empty rows the server refuses.
 *  4. More rows than the import accepts are sent anyway (the server answers with a 400 the office cannot read)
 *     instead of refused in a sentence before any request.
 *  5. A cell is sent that the contract does not carry (a string over 4 000 characters, a cell past the 60th
 *     column), so the server refuses the whole sheet.
 *  6. A file that is not a workbook (a PDF renamed .xlsx) crashes the dialog instead of a sentence.
 *  7. Rows heavier than the body the route reads are posted anyway and answered with a 413 the office cannot
 *     read, instead of refused in a sentence before any request.
 *  8. (found by review, after the first version) An error cell (#N/A, #REF!) or a formula saved without its value
 *     is sent as an empty cell: a price « #N/A » becomes a silent 0 € draft instead of a remark the office reads.
 *     An empty cell must stay empty.
 *  9. (audit) A numeric code of 12 digits or more (an EAN-13 typed as a number) is read as what Excel shows in a
 *     narrow cell, « 3.25061E+12 »: its digits are lost, and every code sharing its first six digits becomes the
 *     same reference. A thousands separator of the cell's format ends up inside a code.
 * 10. (audit) A size, a precision or a standard typed as a number with its unit in the cell's format (« 40 mm »,
 *     « DN 25 », « EN 10242 ») is read as the bare number. A plain number format must not rewrite a size, and a
 *     format that groups thousands never gives its separator to a size (« 1,200 mm » reads 1,2 mm in French), and
 *     keeps its unit all the same (« 1200 mm », « 40 mm »). (review) A French number format carries a locale tag
 *     (« [$-40C] ») that SheetJS shows as « $ »: a code « $1000 », a size « $40 ».
 * 11. (audit) Rows hidden or filtered out in Excel are read without the screen knowing which they are.
 * 12. (audit) A column past the 60th is dropped without a word: the screen says « PR. FO » is missing, and cannot
 *     say where it is nor let the office point to it. Once the office has pointed the column to another header,
 *     the screen must stop saying the reader misses it.
 * 13. (audit) The columns the reader does not use (remarks, labour) are sent anyway and count toward the body's
 *     limit: a long sheet is refused as too heavy for text the server never reads. What is sent must be read by
 *     the server exactly as the whole sheet would be.
 */

const HEADERS = [
  "Fiabilité (/10)", "ID", "Matériau", "Dimension", "Caractéristique", "Précision", "norme", "Qté", "Unité",
  "PR. FO", "Type FO", "K FO", "h MO", "Type MO", "K MO", "Commentaire", "h / \"", "soudure (\")",
  "F1_nom", "F1_prix", "F1_ref", "F1_URL", "F2_nom", "F2_prix", "F2_ref", "F2_URL",
  "F3_nom", "F3_prix", "F3_ref", "F3_URL", "Type_ligne",
];

type Cell = string | number | null;
function row(values: Record<string, Cell>): Cell[] {
  return HEADERS.map((header) => (header in values ? values[header] : null));
}

function workbook(sheets: Record<string, XLSX.WorkSheet>, bookType: XLSX.BookType = "xlsx"): ArrayBuffer {
  const book = XLSX.utils.book_new();
  for (const [name, sheet] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, sheet, name);
  return XLSX.write(book, { bookType, type: "array", sheetStubs: true }) as ArrayBuffer;
}

// `origin` places the rows away from A1, as a sheet whose used range starts lower down.
const sheet = (rows: unknown[][], origin?: string) =>
  origin ? XLSX.utils.sheet_add_aoa({}, rows, { origin }) : XLSX.utils.aoa_to_sheet(rows);

const TUBE = row({ "Type_ligne": "Art", "ID": "Tub.X4so.20", "Matériau": "Inox 304L soudé", "Caractéristique": "Tube", "Unité": "ml", "PR. FO": 12.5 });

describe("readCostingWorkbookFile", () => {
  it("reads the All_data sheet by its name from an .xlsm, never another sheet (1)", async () => {
    const rows = await readCostingWorkbookFile(workbook({
      Sommaire: sheet([["Bible de chiffrage", "ne pas envoyer"]]),
      All_data: sheet([HEADERS, TUBE]),
    }, "xlsm"));
    expect(rows).toEqual([HEADERS, TUBE.slice(0, HEADERS.length)]);
    expect(rows.flat()).not.toContain("ne pas envoyer");

    const renamed = await readCostingWorkbookFile(workbook({ Autre: sheet([["x"]]), ALL_DATA: sheet([HEADERS]) }));
    expect(renamed).toEqual([HEADERS]);
  });

  it("keeps Excel's leading zeros for article and supplier references without formatting prices", async () => {
    const source = sheet([HEADERS, row({
      "Type_ligne": "Art", "ID": 31, "Caractéristique": "Tube", "Matériau": "Inox", "Unité": "ml",
      "F1_nom": "Fournisseur Atlas", "F1_ref": 4205, "PR. FO": 17.993,
    })]);
    for (const [label, format] of [["ID", "0000"], ["F1_ref", "000000"], ["PR. FO", "0.00"]]) {
      source[XLSX.utils.encode_cell({ r: 1, c: HEADERS.indexOf(label) })].z = format;
    }
    const read = readCostingWorkbookRows(await readCostingWorkbookFile(workbook({ All_data: source })));
    expect(read.articles[0]).toMatchObject({ reference: "0031", unit_price_cents: 1799 });
    expect(read.supplierReferenceOccurrences).toMatchObject([{
      article_reference: "0031", supplier_sku: "004205",
    }]);
  });

  it("keeps every digit of a long numeric code, whatever Excel shows for it (9)", async () => {
    const tube = (id: number, values: Record<string, Cell> = {}) => row({
      "Type_ligne": "Art", "ID": id, "Caractéristique": "Tube", "Matériau": "Inox", "Unité": "ml", ...values,
    });
    const source = sheet([
      HEADERS,
      // Two invented EAN-13 that share their first six digits, shown « 3.25061E+12 » by Excel in General format.
      tube(3250614312345, { "F1_nom": "Fournisseur Atlas", "F1_ref": 123456789012, "F2_nom": "Fournisseur Boréal", "F2_ref": 3250619876543 }),
      tube(3250614398765, { "F1_nom": "Fournisseur Atlas", "F1_ref": 8199, "F2_nom": "Fournisseur Boréal", "F2_ref": 12345678901 }),
      // Fifteen digits, the most a spreadsheet number holds.
      tube(325061439876543, { "F1_nom": "Fournisseur Atlas", "F1_ref": 100000000000001 }),
    ]);
    source[XLSX.utils.encode_cell({ r: 1, c: HEADERS.indexOf("F2_ref") })].z = "0.00E+00";
    source[XLSX.utils.encode_cell({ r: 2, c: HEADERS.indexOf("F1_ref") })].z = "#,##0";
    const read = readCostingWorkbookRows(await readCostingWorkbookFile(workbook({ All_data: source })));
    expect(read.articles.map((article) => article.reference)).toEqual(["3250614312345", "3250614398765", "325061439876543"]);
    expect(read.issues.filter((issue) => issue.message.includes("déjà lue"))).toEqual([]);
    expect(read.supplierReferenceOccurrences.map((entry) => entry.supplier_sku)).toEqual([
      "123456789012", "3250619876543", "8199", "12345678901", "100000000000001",
    ]);
  });

  it("reads a size, a precision or a standard with the unit its cell shows, and leaves a plain number alone (10)", async () => {
    const coude = (id: string, values: Record<string, Cell>) => row({
      "Type_ligne": "Art", "ID": id, "Caractéristique": "Coude", "Matériau": "Inox", "Unité": "u", ...values,
    });
    const source = sheet([
      HEADERS,
      coude("C.1", { "Dimension": 40, "Précision": 0.5, "norme": 10242, "PR. FO": 12.5 }),
      coude("C.2", { "Dimension": 1200, "Précision": 33.7, "norme": 25 }),
      coude("C.3", { "Dimension": 1200, "Précision": 2500, "norme": 10242 }),
    ]);
    const format = (r: number, label: string, z: string) => { source[XLSX.utils.encode_cell({ r, c: HEADERS.indexOf(label) })].z = z; };
    format(1, "Dimension", "0\" mm\"");
    format(1, "Précision", "# ?/?\\\"");
    format(1, "norme", "\"EN \"0");
    format(1, "PR. FO", "0.00\" €\"");
    format(2, "Dimension", "#,##0");
    format(2, "Précision", "0.00");
    format(3, "Dimension", "#,##0\" mm\"");
    format(3, "Précision", "\"L \"#,##0.0");
    format(3, "norme", "\"EN \"#,###");
    const read = readCostingWorkbookRows(await readCostingWorkbookFile(workbook({ All_data: source })));
    expect(read.articles.map((article) => [article.designation, article.dimensions, article.standard, article.unit_price_cents])).toEqual([
      ["Coude — Inox 40 mm (1/2\")", "40 mm — 1/2\"", "EN 10242", 1250],
      // A thousands separator or fixed decimals are a way to show a number, not text of the size.
      ["Coude — Inox 1200 (33.7)", "1200 — 33.7", "25", 0],
      // With its unit too: « 1,200 mm » would be read 1,2 mm. The unit is kept, the separator is not.
      ["Coude — Inox 1200 mm (L 2500.0)", "1200 mm — L 2500.0", "EN 10242", 0],
    ]);

    // What a size shows, format by format: a separator of the format never, one written in its text always.
    const formats: Array<[number, string, string | number]> = [
      [40, "#,##0\" mm\"", "40 mm"],
      [1234.5, "#,##0.0\" m\"", "1234.5 m"],
      [1200, "?,???\" mm\"", "1200 mm"],
      [40, "0\" mm\";[Red]-#,##0\" mm\"", "40 mm"],
      [40, "0\" mm (tol. 0,0)\"", "40 mm (tol. 0,0)"],
      [40, "0 \"mm\"_);(#,##0)", "40 mm"],
      [1200, "0 \"mm\"_);(#,##0)", "1200 mm"],
      [1200000, "0,\" k\"", "1200 k"],
      [40, "0\\,0\" mm\"", "4,0 mm"],
      [1200, "#,##0", 1200],
      [1200, "[$-40C]#,##0\" mm\"", "1200 mm"],
    ];
    const shown = sheet([HEADERS, ...formats.map(([value], index) => coude(`F.${index}`, { "Dimension": value }))]);
    for (const [index, [, z]] of formats.entries()) shown[XLSX.utils.encode_cell({ r: index + 1, c: HEADERS.indexOf("Dimension") })].z = z;
    const sizes = await readCostingWorkbookFile(workbook({ All_data: shown }));
    expect(sizes.slice(1).map((cells, index) => [formats[index][1], cells[HEADERS.indexOf("Dimension")]]))
      .toEqual(formats.map(([, z, text]) => [z, text]));
  });

  it("reads a number under a French locale tag as Excel shows it, without the « $ » SheetJS puts for the tag (9, 10)", async () => {
    const tube = (id: number, values: Record<string, Cell> = {}) => row({
      "Type_ligne": "Art", "ID": id, "Caractéristique": "Tube", "Matériau": "Inox", "Unité": "ml",
      "F1_nom": "Fournisseur Atlas", "F1_ref": 8199, "Dimension": 40, "norme": 10242, ...values,
    });
    const formats = ["[$-40C]0", "[$-40C]00000", "[$-40C]General", "[$-40C]#,##0", "[$-40C]0\" mm\"", "[$€-40C]0", "0\\ [$€-40C]"];
    const source = sheet([HEADERS, ...formats.map((_, index) => tube(1000 + index))]);
    for (const [index, z] of formats.entries()) {
      for (const label of ["ID", "F1_ref", "Dimension", "norme"]) source[XLSX.utils.encode_cell({ r: index + 1, c: HEADERS.indexOf(label) })].z = z;
    }
    const read = readCostingWorkbookRows(await readCostingWorkbookFile(workbook({ All_data: source })));
    const skus = read.supplierReferenceOccurrences.map((entry) => entry.supplier_sku);
    expect(read.articles.map((article, index) => [formats[index], article.reference, skus[index], article.dimensions, article.standard])).toEqual([
      ["[$-40C]0", "1000", "8199", "40", "10242"],
      ["[$-40C]00000", "01001", "08199", "40", "10242"],
      ["[$-40C]General", "1002", "8199", "40", "10242"],
      ["[$-40C]#,##0", "1003", "8199", "40", "10242"],
      ["[$-40C]0\" mm\"", "1004 mm", "8199 mm", "40 mm", "10242 mm"],
      // A currency the format names is part of what the cell shows: kept, as before.
      ["[$€-40C]0", "€1005", "€8199", "€40", "€10242"],
      ["0\\ [$€-40C]", "1006 €", "8199 €", "40 €", "10242 €"],
    ]);
  });

  it("reads a numeric code as its digits under an accounting format, with or without a locale tag, and a price as before (9)", async () => {
    const tube = (id: number, sku: number) => row({
      "Type_ligne": "Art", "ID": id, "Caractéristique": "Tube", "Matériau": "Inox", "Unité": "ml",
      "F1_nom": "Fournisseur Atlas", "F1_ref": sku, "F1_prix": 1234.5, "PR. FO": 1234.5,
    });
    const formats = [
      "_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-",
      "_-* # ##0 _€_-;-* # ##0 _€_-;_-* \"-\" _€_-;_-@_-",
      "_-* #,##0\\ _€_-;\\-* #,##0\\ _€_-;_-* \"-\"??\\ _€_-;_-@_-",
      "[$-40C]_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-",
      "[$-fr-FR]0",
      "[$-40C]000000",
      // The section and condition Excel uses for the value, a scaling comma, phone groups, a colour tag (review of lot 6).
      "[<=99999]00000;00000-0000",
      "#,##0,",
      "0# ## ## ## ##",
      "[Color10]#,##0",
      // The Text format, where a long code typed as a number shows « 3.25061E+12 » (round 6).
      "@",
      "@",
    ];
    const ids = [3250614312345, 3250614312346, 3250614312347, 3250614312348, 3250614312349, 1234, 1234567, 3250614312350, 612345678, 4321, 3250614312351, 9007199254740992];
    const source = sheet([HEADERS, ...ids.map((id, index) => tube(id, 8199 + index))]);
    for (const [index, z] of formats.entries()) {
      for (const label of ["ID", "F1_ref", "F1_prix", "PR. FO"]) source[XLSX.utils.encode_cell({ r: index + 1, c: HEADERS.indexOf(label) })].z = z;
    }
    const read = readCostingWorkbookRows(await readCostingWorkbookFile(workbook({ All_data: source })));
    const skus = read.supplierReferenceOccurrences.map((entry) => entry.supplier_sku);
    expect(read.articles.map((article, index) => [formats[index], article.reference, skus[index], article.unit_price_cents])).toEqual([
      [formats[0], "3250614312345", "8199", 123450],
      [formats[1], "3250614312346", "8200", 123450],
      [formats[2], "3250614312347", "8201", 123450],
      [formats[3], "3250614312348", "8202", 123450],
      [formats[4], "3250614312349", "8203", 123450],
      // The zeros a padded format shows are part of the code.
      [formats[5], "001234", "008204", 123450],
      [formats[6], "00123-4567", "08205", 123450],
      // « 3,250,614,312 » and « 8 » would be truncated codes.
      [formats[7], "3250614312350", "8206", 123450],
      [formats[8], "06 12 34 56 78", "0 82 07", 123450],
      [formats[9], "4321", "8208", 123450],
      [formats[10], "3250614312351", "8209", 123450],
      [formats[11], "9007199254740992", "8210", 123450],
    ]);
  });

  it("says which rows Excel hides, and still reads them (11)", async () => {
    const tube = (id: string) => row({ "Type_ligne": "Art", "ID": id, "Caractéristique": "Tube", "Matériau": "Inox", "Unité": "ml" });
    const source = sheet([HEADERS, tube("T.1"), tube("T.2"), [], tube("T.4"), tube("T.5")]);
    // Hidden by hand, filtered out or in a collapsed group: Excel writes the same mark on the row. Row 4 is hidden
    // and empty.
    source["!rows"] = [{}, {}, { hidden: true }, { hidden: true }, { hidden: true }];
    const rows = await readCostingWorkbookFile(workbook({ All_data: source }));
    expect(workbookFileHiddenRows(rows)).toEqual([3, 5]);
    expect(readCostingWorkbookRows(rows).articles.map((article) => article.reference)).toEqual(["T.1", "T.2", "T.4", "T.5"]);

    const none = await readCostingWorkbookFile(workbook({ All_data: sheet([HEADERS, tube("T.1")]) }));
    expect(workbookFileHiddenRows(none)).toEqual([]);
    expect(workbookFileHiddenRows([HEADERS])).toEqual([]);
  });

  it("names the columns past the 60th, which the import cannot read (12)", async () => {
    const headers = [...HEADERS.filter((header) => header !== "PR. FO"), ...Array(COSTING_WORKBOOK_MAX_CELLS).fill(null)]
      .slice(0, COSTING_WORKBOOK_MAX_CELLS);
    const cells = sheet([["Bible de chiffrage"], headers, ["x", "A.1"]]);
    const far = (r: number, offset: number, v: string | number) => {
      cells[XLSX.utils.encode_cell({ r, c: COSTING_WORKBOOK_MAX_CELLS + offset })] = typeof v === "number" ? { t: "n", v } : { t: "s", v };
    };
    far(1, 0, "Remarque");
    far(1, 1, "PR. FO");
    far(1, 2, "ID"); // read from the first 60 columns already: a second « ID » is one more column that is not read
    far(2, 1, 12.5);
    far(2, 4, "sans en-tête");
    cells["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 2, c: COSTING_WORKBOOK_MAX_CELLS + 4 } });
    const rows = await readCostingWorkbookFile(workbook({ All_data: cells }));
    expect(rows[1]).toEqual(headers.slice(0, headers.findLastIndex((value) => value !== null) + 1));
    const unread = (read: typeof rows) => workbookFileUnreadColumns(rows, inspectCostingWorkbookColumns(read));
    expect(unread(rows)).toEqual({
      columns: [
        { column: 61, header: "PR. FO", expected: true },
        { column: 60, header: "Remarque", expected: false },
        { column: 62, header: "ID", expected: false },
        { column: 64, header: "", expected: false },
      ],
      expected: true,
      message: "4 colonnes sont au-delà de la 60ᵉ colonne (BH) et ne sont pas lues : BJ · PR. FO, BI · Remarque, BK · ID, BM. "
        + "Pour en lire une, déplacez-la avant la colonne BI dans Excel, puis choisissez à nouveau le fichier.",
    });

    // The office points « PR. FO » to the header « Qté » (column G of this sheet): the reader no longer misses it.
    const pointed = applyWorkbookFileEdits(rows, [{ row: 2, column: headers.indexOf("Qté"), value: "PR. FO" }]);
    expect(inspectCostingWorkbookColumns(pointed).missingOptional).not.toContain("PR. FO");
    expect(unread(pointed)).toMatchObject({
      columns: [
        { column: 60, header: "Remarque", expected: false },
        { column: 61, header: "PR. FO", expected: false },
        { column: 62, header: "ID", expected: false },
        { column: 64, header: "", expected: false },
      ],
      expected: false,
    });
    expect(unread(pointed)?.message).toContain(" : BI · Remarque, BJ · PR. FO, BK · ID, BM. ");

    // More columns than the sentence lists.
    const many = sheet([HEADERS, TUBE]);
    for (let offset = 0; offset < 8; offset += 1) {
      many[XLSX.utils.encode_cell({ r: 0, c: COSTING_WORKBOOK_MAX_CELLS + offset })] = { t: "s", v: `Stock ${offset + 1}` };
    }
    many["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 1, c: COSTING_WORKBOOK_MAX_CELLS + 7 } });
    const manyRows = await readCostingWorkbookFile(workbook({ All_data: many }));
    expect(workbookFileUnreadColumns(manyRows, inspectCostingWorkbookColumns(manyRows))?.message).toBe(
      "8 colonnes sont au-delà de la 60ᵉ colonne (BH) et ne sont pas lues : BI · Stock 1, BJ · Stock 2, BK · Stock 3, BL · Stock 4, "
        + "BM · Stock 5, BN · Stock 6 et 2 autres. Pour en lire une, déplacez-la avant la colonne BI dans Excel, puis choisissez à nouveau le fichier.",
    );

    const one = sheet([HEADERS, TUBE]);
    one[XLSX.utils.encode_cell({ r: 0, c: COSTING_WORKBOOK_MAX_CELLS })] = { t: "s", v: "Stock" };
    one["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 1, c: COSTING_WORKBOOK_MAX_CELLS } });
    const oneRows = await readCostingWorkbookFile(workbook({ All_data: one }));
    expect(workbookFileUnreadColumns(oneRows, inspectCostingWorkbookColumns(oneRows))).toEqual({
      columns: [{ column: 60, header: "Stock", expected: false }],
      expected: false,
      message: "1 colonne est au-delà de la 60ᵉ colonne (BH) et n’est pas lue : BI · Stock. "
        + "Pour la lire, déplacez-la avant la colonne BI dans Excel, puis choisissez à nouveau le fichier.",
    });
    const none = await readCostingWorkbookFile(workbook({ All_data: sheet([HEADERS, TUBE]) }));
    expect(workbookFileUnreadColumns(none, inspectCostingWorkbookColumns(none))).toBeNull();
    expect(workbookFileUnreadColumns([HEADERS], inspectCostingWorkbookColumns([HEADERS]))).toBeNull();
  });

  it.each(["Fiche produit", "", null])("keeps a linked product page with the Excel display value %j", async (label) => {
    const source = sheet([HEADERS, row({
      ID: "TUBE-1", Type_ligne: "Art", Caractéristique: "Tube", Matériau: "Inox",
      F1_nom: "Atlas", F1_ref: "A-1", F1_URL: label,
    })]);
    const cell = XLSX.utils.encode_cell({ r: 1, c: HEADERS.indexOf("F1_URL") });
    if (label === null) source[cell] = { t: "z", v: "" };
    source[cell].l = { Target: "https://example.test/products/A-1" };
    const read = readCostingWorkbookRows(await readCostingWorkbookFile(workbook({ All_data: source })));
    expect(read.supplierReferenceOccurrences[0].product_url).toBe("https://example.test/products/A-1");
  });

  it("reads the only sheet of a workbook without « All_data », and says which it read (1)", async () => {
    const rows = await readCostingWorkbookFile(workbook({ Feuil1: sheet([HEADERS, TUBE]) }));
    expect(rows).toEqual([HEADERS, TUBE.slice(0, HEADERS.length)]);
    expect(workbookFileSheet(rows)).toEqual({ name: "Feuil1", names: ["Feuil1"] });
    expect(workbookFileSheet(await readCostingWorkbookFile(workbook({ Sommaire: sheet([["x"]]), ALL_DATA: sheet([HEADERS]) }))))
      .toEqual({ name: "ALL_DATA", names: ["ALL_DATA"] });
  });

  it("keeps the spreadsheet's row numbers: blank rows kept, a used range away from A1 counted from A1 (2)", async () => {
    // Header on sheet row 3 (column B onwards), a blank sheet row 5, an article without unit on sheet row 6.
    const noUnit = row({ "Type_ligne": "Art", "ID": "Rob.V.15", "Matériau": "Robinetterie", "Caractéristique": "Vanne", "Unité": "" });
    const rows = await readCostingWorkbookFile(workbook({
      All_data: sheet([HEADERS, TUBE, [], noUnit], "B3"),
    }));
    expect(rows.length).toBe(6);
    const result = readCostingWorkbookRows(rows);
    expect(result.articles.map((article) => [article.row, article.reference])).toEqual([[4, "Tub.X4so.20"], [6, "Rob.V.15"]]);
    expect(result.issues).toEqual([{ row: 6, reference: "Rob.V.15", message: "Unité absente : « u » retenue." }]);
  });

  it("reads only the cells that hold something in a sheet formatted far beyond its data (3)", async () => {
    // Excel keeps formatted empty cells in the sheet's dimension; SheetJS cannot write a whole-sheet range in a
    // test, so the dimension reaches column CZ and row 20 000, three times the rows the import accepts.
    const formatted = sheet([HEADERS, TUBE]);
    formatted.CZ20000 = { t: "z" };
    formatted["!ref"] = "A1:CZ20000";
    const rows = await readCostingWorkbookFile(workbook({ All_data: formatted }));
    expect(rows.length).toBe(2);
    expect(rows[0]).toEqual(HEADERS);
    expect(rows[1]).toEqual(TUBE.slice(0, TUBE.findLastIndex((value) => value !== null) + 1));
  });

  it("refuses more rows than the import accepts, in a sentence, and accepts the limit itself (4)", async () => {
    const articles = (count: number) => Array.from({ length: count }, (_, index) => [`A.${index}`, "Art"]);
    await expect(readCostingWorkbookFile(workbook({
      All_data: sheet([["ID", "Type_ligne"], ...articles(COSTING_WORKBOOK_MAX_ROWS)]),
    }))).rejects.toThrow(/^L’onglet « All_data » compte 6\s001 lignes : l’import en accepte 6\s000 au plus\.$/);
    const rows = await readCostingWorkbookFile(workbook({
      All_data: sheet([["ID", "Type_ligne"], ...articles(COSTING_WORKBOOK_MAX_ROWS - 1)]),
    }));
    expect(rows.length).toBe(COSTING_WORKBOOK_MAX_ROWS);
  });

  it("sends only what the contract carries: no over-long text, nothing past the 60th column (5)", async () => {
    const long = "x".repeat(COSTING_WORKBOOK_MAX_TEXT + 1000);
    const cells = sheet([["ID", "Caractéristique", "Actif", "Prix"], ["A.1", long, true, 5.44]]);
    cells[XLSX.utils.encode_cell({ r: 0, c: COSTING_WORKBOOK_MAX_CELLS + 9 })] = { t: "s", v: "colonne lointaine" };
    cells["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 1, c: COSTING_WORKBOOK_MAX_CELLS + 9 } });
    const rows = await readCostingWorkbookFile(workbook({ All_data: cells }));
    expect(rows).toEqual([["ID", "Caractéristique", "Actif", "Prix"], ["A.1", "x".repeat(COSTING_WORKBOOK_MAX_TEXT), true, 5.44]]);
    expect(costingWorkbookImportSchema.safeParse({ rows, confirm: false }).success).toBe(true);
    // The limits applied here are the contract's own: one cell or one character more is refused by the route.
    expect(costingWorkbookImportSchema.safeParse({ rows: [Array(COSTING_WORKBOOK_MAX_CELLS + 1).fill(null)], confirm: false }).success).toBe(false);
    expect(costingWorkbookImportSchema.safeParse({ rows: [["x".repeat(COSTING_WORKBOOK_MAX_TEXT + 1)]], confirm: false }).success).toBe(false);
    expect(costingWorkbookImportSchema.safeParse({ rows: [Array(COSTING_WORKBOOK_MAX_CELLS).fill("x".repeat(COSTING_WORKBOOK_MAX_TEXT))], confirm: false }).success).toBe(true);
  });

  it("sends an error cell or a formula without its value as text the reader reports, and an empty cell as empty (8)", async () => {
    const cells = sheet([
      ["ID", "Vide", "Erreur", "Référence", "Sans valeur", "Formule vide"],
      ["A.1", null, null, null, null, null],
    ]);
    cells.C2 = { t: "e", v: 0x2a }; // #N/A, its displayed text kept by the file
    cells.D2 = { t: "e", v: 0x17 }; // #REF!
    cells.E2 = { t: "z", f: "SUM(Z1:Z9)" }; // a formula saved without its value (Excel writes <c><f>…</f></c>)
    cells.F2 = { t: "s", v: "", f: "\"\"" }; // a formula whose value is an empty text: empty, not an error
    cells["!ref"] = "A1:F2";
    const rows = await readCostingWorkbookFile(workbook({ All_data: cells }));
    expect(rows).toEqual([
      ["ID", "Vide", "Erreur", "Référence", "Sans valeur", "Formule vide"],
      ["A.1", null, "#N/A", "#REF!", "#ERREUR", ""],
    ]);

    // Through the reader: the price « #N/A » is a remark, never a silent 0 €; an empty price stays « to fill ».
    const tube = (id: string) => row({ "Type_ligne": "Art", "ID": id, "Matériau": "Inox 304L soudé", "Caractéristique": "Tube", "Unité": "ml" });
    const tubes = sheet([HEADERS, tube("Tub.X4so.20"), tube("Tub.X4so.25")]);
    tubes[XLSX.utils.encode_cell({ r: 1, c: HEADERS.indexOf("PR. FO") })] = { t: "e", v: 0x2a };
    const priced = await readCostingWorkbookFile(workbook({ All_data: tubes }));
    const result = readCostingWorkbookRows(priced);
    expect(result.articles.map((article) => [article.reference, article.unit_price_cents])).toEqual([
      ["Tub.X4so.20", 0], ["Tub.X4so.25", 0],
    ]);
    expect(result.issues).toEqual([
      { row: 2, reference: "Tub.X4so.20", message: "Prix « #N/A » illisible : article importé sans prix." },
    ]);
  });

  it("builds the request body, and refuses in a sentence rows heavier than the route reads (7)", () => {
    const rows = [HEADERS, TUBE];
    expect(JSON.parse(costingWorkbookImportBody(rows, false))).toEqual({ rows, confirm: false });
    expect(JSON.parse(costingWorkbookImportBody(rows, true))).toEqual({ rows, confirm: true });
    const heavy = Array.from({ length: 20 }, () => Array(COSTING_WORKBOOK_MAX_CELLS).fill("é".repeat(COSTING_WORKBOOK_MAX_TEXT / 2)));
    expect(new TextEncoder().encode(JSON.stringify({ rows: heavy })).length).toBeGreaterThan(COSTING_WORKBOOK_MAX_BODY_BYTES);
    expect(() => costingWorkbookImportBody(heavy, false)).toThrow(CostingWorkbookFileError);
    expect(() => costingWorkbookImportBody(heavy, false)).toThrow(
      /^L’onglet « All_data » est trop lourd pour être envoyé \(4,6 Mo, 4 Mo au plus\)\. Supprimez les colonnes inutiles de l’onglet ou découpez-le en plusieurs fichiers\.$/,
    );
  });

  it("sends only the columns the server reads, and the server reads them as it would the whole sheet (13)", () => {
    const long = "remarque ".repeat(100);
    const withRemarks = (values: Record<string, Cell>) => row({ "Commentaire": long, "h MO": 1.5, "F1_prix": 12, ...values });
    const rows = [
      ["Bible de chiffrage", "Édition fictive"],
      HEADERS,
      withRemarks({ "Type_ligne": "Rub", "Caractéristique": "Tuyauterie" }),
      withRemarks({ "Type_ligne": "Art", "ID": "Tub.X4so.20", "Matériau": "Inox 304L soudé", "Caractéristique": "Tube", "Unité": "ml", "PR. FO": 12.5, "F1_nom": "Atlas", "F1_ref": "A-1" }),
      // Only an unread column holds something: the reader reports this row, so it is sent whole.
      row({ "Commentaire": "à revoir avec le bureau" }),
      withRemarks({ "Type_ligne": "Art", "ID": "Tub.X4so.25", "Matériau": "Inox 304L soudé", "Caractéristique": "Tube" }),
      [],
    ];
    const sent = (JSON.parse(costingWorkbookImportBody(rows, false)) as { rows: Cell[][] }).rows;
    expect(readCostingWorkbookRows(sent)).toEqual(readCostingWorkbookRows(rows));
    expect(readCostingWorkbookRows(sent).issues.map((issue) => issue.row)).toEqual([5, 6]);
    expect(sent.slice(0, 2)).toEqual(rows.slice(0, 2));
    expect(sent[4]).toEqual(rows[4]);
    expect(sent[6]).toEqual([]);
    expect(sent.length).toBe(rows.length);
    for (const index of [2, 3, 5]) {
      expect(sent[index]).not.toContain(long);
      for (const label of ["Commentaire", "h MO", "F1_prix"]) expect(sent[index][HEADERS.indexOf(label)] ?? null).toBeNull();
      expect(sent[index][HEADERS.indexOf("Type_ligne")]).toBe(rows[index][HEADERS.indexOf("Type_ligne")]);
    }
    expect(costingWorkbookImportSchema.safeParse({ rows: sent, confirm: false }).success).toBe(true);

    // A sheet of 5 000 articles with long remarks: refused as too heavy when every column was sent.
    const heavy = [HEADERS, ...Array.from({ length: 5000 }, (_, index) => withRemarks({ "Type_ligne": "Art", "ID": `A.${index}`, "Matériau": "Inox", "Caractéristique": "Tube" }))];
    expect(new TextEncoder().encode(JSON.stringify({ rows: heavy })).length).toBeGreaterThan(COSTING_WORKBOOK_MAX_BODY_BYTES);
    const body = costingWorkbookImportBody(heavy, true, { source_name: "bible-fictive.xlsx" });
    expect(new TextEncoder().encode(body).length).toBeLessThan(COSTING_WORKBOOK_MAX_BODY_BYTES / 4);
    expect(readCostingWorkbookRows((JSON.parse(body) as { rows: Cell[][] }).rows).articles).toHaveLength(5000);

    // Without its required columns the sheet is refused by the server in its own words: it is sent as it is.
    const unreadable = [["Référence", "Désignation", "Remarque"], ["A.1", "Tube", long]];
    expect((JSON.parse(costingWorkbookImportBody(unreadable, false)) as { rows: Cell[][] }).rows).toEqual(unreadable);
  });

  it("says in a sentence that a file is not the workbook rather than failing (6)", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n");
    await expect(readCostingWorkbookFile(pdf.buffer as ArrayBuffer)).rejects.toBeInstanceOf(CostingWorkbookFileError);
    const empty = sheet([]);
    await expect(readCostingWorkbookFile(workbook({ All_data: empty }))).rejects.toThrow(
      "L’onglet « All_data » de ce classeur est vide.",
    );
  });
});
