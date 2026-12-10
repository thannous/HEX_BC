import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import { inspectCostingWorkbookColumns, readCostingWorkbookRows } from "./costing-workbook";
import {
  costingWorkbookImportBody, readCostingWorkbookFile, workbookFileRecognisedColumns, workbookFileSheet,
} from "./costing-workbook-file";
import golden from "./costing-workbook-original.golden.json";

/**
 * The costing workbook the import was written for must read the same once any list of articles is accepted.
 * The workbook below is invented, in the shape of the original (a summary sheet, then « All_data » with a title
 * row, section rows, its thirty-one columns, its family codes, an earlier import's prefixed reference). The
 * expected reading in `costing-workbook-original.golden.json` was produced by the reader as it stood before
 * that change (commit 8c9d23ada): a difference here is a change of behaviour for the original workbook.
 *
 * The reading goes through the file reader and the request body, as the server receives it. What the change adds
 * to the reading (the layout it recognised) is asserted apart, so that the golden file stays the earlier output.
 */

const HEADERS = [
  "Fiabilité (/10)", "ID", "Matériau", "Dimension", "Caractéristique", "Précision", "norme", "Qté", "Unité",
  "PR. FO", "Type FO", "K FO", "h MO", "Type MO", "K MO", "Commentaire", "h / \"", "soudure (\")",
  "F1_nom", "F1_prix", "F1_ref", "F1_URL", "F2_nom", "F2_prix", "F2_ref", "F2_URL",
  "F3_nom", "F3_prix", "F3_ref", "F3_URL", "Type_ligne",
];

type Cell = string | number | null;
const row = (values: Record<string, Cell>): Cell[] => HEADERS.map((header) => (header in values ? values[header] : null));
const article = (values: Record<string, Cell>) => row({ "Type_ligne": "Art", ...values });

const ALL_DATA: Cell[][] = [
  ["Bible de chiffrage", "Édition fictive"],
  HEADERS,
  row({ "Type_ligne": "Rub", "Caractéristique": "Tuyauterie inox" }),
  article({
    "ID": "Tub.X4so.20", "Matériau": "Inox 304L soudé", "Dimension": "DN20", "Caractéristique": "Tube", "Précision": "21,3x1,6",
    "norme": "EN 10217-7", "Unité": "ml", "PR. FO": 12.5, "Type FO": "I4L", "Fiabilité (/10)": 8, "K FO": 1.13, "h MO": 0.4,
    "F1_nom": "Fournisseur Atlas", "F1_prix": 11.9, "F1_ref": "AT-TUB-20", "F1_URL": "https://example.test/atlas/tub-20",
    "F2_nom": "Comptoir Boréal", "F2_ref": "CB 4420",
  }),
  article({ "ID": "Cou.X4so.20", "Matériau": "Inox 304L soudé", "Dimension": "DN20", "Caractéristique": "Coude 90° – à souder", "Unité": "U", "PR. FO": 5.44, "Type FO": "I4L", "Fiabilité (/10)": 6 }),
  article({ "ID": "Van.R.25", "Matériau": "Robinetterie", "Dimension": "DN25", "Caractéristique": "Vanne à sphère", "Unité": "u", "PR. FO": "1 234,50", "Type FO": "ROB" }),
  article({ "ID": "Rob.R.15", "Matériau": "Robinetterie", "Dimension": "DN15", "Caractéristique": "Robinet d’arrêt", "Unité": "pc", "PR. FO": "12,50 €", "Type FO": "ROB" }),
  row({ "Type_ligne": "Rub", "Caractéristique": "Supportage et calorifuge" }),
  article({ "ID": "Col.S.20", "Matériau": "Supportage", "Dimension": "DN20", "Caractéristique": "Collier isophonique", "Unité": "u", "PR. FO": 0.85, "Type FO": "SUP" }),
  article({ "ID": "Cal.C.20", "Matériau": "Calorifuge", "Dimension": "DN20", "Caractéristique": "Coquille laine de roche", "Précision": "ép.30", "Unité": "ml", "PR. FO": 3.2, "Type FO": "CAL" }),
  article({ "ID": "Col.CONS.1", "Matériau": "Consommables", "Caractéristique": "Tube de colle PVC", "Unité": "u", "PR. FO": 7, "Type FO": "CONS" }),
  article({ "ID": "Div.1", "Matériau": "Divers", "Caractéristique": "Circulateur double — Débit : 25 m3/h", "Unité": "u", "PR. FO": 3491.8000000000002 }),
  article({ "ID": "Tuy.1", "Matériau": "PEHD", "Dimension": "Ø63", "Caractéristique": "Tuyau enterré", "Unité": "ml", "PR. FO": 4.1 }),
  // The same article under an earlier import's prefix, a row without reference, one without wording.
  article({ "ID": "DB_All_data__Tub.X4so.20", "Matériau": "Inox 304L soudé", "Caractéristique": "Tube", "Unité": "ml", "PR. FO": 13 }),
  article({ "Caractéristique": "Coude sans référence", "Unité": "u" }),
  article({ "ID": "Cou.X.25", "Matériau": "Inox" }),
  row({ "Type_ligne": "Note", "ID": "N.1", "Caractéristique": "À revoir" }),
  [],
  // Unreadable price, no unit, mark out of range, an error cell, a price source and a placeholder as references.
  article({
    "ID": "Té.X4se.25", "Matériau": "#N/A", "Dimension": "DN25", "Caractéristique": "Té réduit", "Précision": "28x22x28",
    "PR. FO": "12,345", "Fiabilité (/10)": 12, "Type FO": "I4L",
    "F1_nom": "Fournisseur Atlas", "F1_ref": "Devis 70102", "F2_nom": "Comptoir Boréal", "F2_ref": "idem",
    "F3_nom": "Négoce Cérès", "F3_ref": "NC-T-25",
  }),
  article({ "ID": 31, "Matériau": "Laiton", "Dimension": 40, "Caractéristique": "Mamelon", "Unité": "u", "PR. FO": 2.345, "F1_nom": "Fournisseur Atlas", "F1_ref": 4205 }),
];

async function originalWorkbook() {
  const sheet = XLSX.utils.aoa_to_sheet(ALL_DATA);
  // A zero-padded code and a size with its unit, as the cells of the original show them.
  const cell = (label: string) => sheet[XLSX.utils.encode_cell({ r: ALL_DATA.length - 1, c: HEADERS.indexOf(label) })];
  cell("ID").z = "0000";
  cell("F1_ref").z = "000000";
  cell("Dimension").z = "0\" mm\"";
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Sommaire"], ["Tarif", "ne pas lire"]]), "Sommaire");
  XLSX.utils.book_append_sheet(book, sheet, "All_data");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Référence", "Désignation"], ["X", "Y"]]), "Annexe");
  return readCostingWorkbookFile(XLSX.write(book, { bookType: "xlsm", type: "array" }) as ArrayBuffer);
}

/**
 * The reading as JSON holds it: the set of repeated rows as a list. What later changes add to each article (a unit read
 * in the designation) is left out here and asserted apart, so that the golden file stays the earlier output.
 */
function reading(rows: Parameters<typeof readCostingWorkbookRows>[0]) {
  const read = readCostingWorkbookRows(rows);
  const { issues, sections, supplierReferenceOccurrences, repeatedRows } = read;
  const articles = read.articles.map((article) =>
    Object.fromEntries(Object.entries(article).filter(([key]) => !LATER_ARTICLE_FIELDS.has(key))));
  const inspection = inspectCostingWorkbookColumns(rows);
  const { headerRow, missingRequired } = inspection;
  // The laying columns were headers the reader did not know: they stand where they stood.
  const laying = inspection.found.filter(({ column }) => LAYING_COLUMNS.has(column));
  const found = inspection.found.filter(({ column }) => !LAYING_COLUMNS.has(column));
  const unrecognised = [...inspection.unrecognised, ...laying.map(({ column, index }) => ({ index, text: column }))]
    .sort((left, right) => left.index - right.index);
  return JSON.parse(JSON.stringify({
    articles, issues, sections, supplierReferenceOccurrences, repeatedRows: [...repeatedRows],
    columns: { headerRow, found, missingRequired, unrecognised },
  })) as unknown;
}

/** What later changes add to each article: a unit read in the designation, the article's laying values (kits, lot 0). */
const LATER_ARTICLE_FIELDS = new Set(["unit_from_designation", "labor_hours_per_unit", "labor_type", "k_fo", "k_mo"]);
const LAYING_COLUMNS = new Set<string>(["h MO", "Type MO", "K FO", "K MO"]);

describe("the original costing workbook", () => {
  it("reads as it did before any list of articles was accepted", async () => {
    const rows = await originalWorkbook();
    expect(reading(rows)).toEqual(golden.sheet);
    // What the server receives and reads again.
    const sent = (JSON.parse(costingWorkbookImportBody(rows, false)) as { rows: typeof rows }).rows;
    expect(reading(sent)).toEqual(golden.sent);
    // No wording of the original ends with a unit (« 25 m3/h » is a ratio): no unit is read in a designation.
    expect(readCostingWorkbookRows(rows).articles.filter((entry) => entry.unit_from_designation)).toEqual([]);
    // Kits, lot 0: the article's laying values are read from the same columns, sent and read again by the server.
    for (const read of [readCostingWorkbookRows(rows), readCostingWorkbookRows(sent)]) {
      expect(read.articles.filter((entry) => entry.labor_hours_per_unit !== null || entry.k_fo !== null)
        .map(({ reference, labor_hours_per_unit, labor_type, k_fo, k_mo }) => ({ reference, labor_hours_per_unit, labor_type, k_fo, k_mo })))
        .toEqual([{ reference: "Tub.X4so.20", labor_hours_per_unit: 0.4, labor_type: null, k_fo: 1.13, k_mo: null }]);
    }
  });

  it("is read in its own layout, from « All_data » alone, with no header taken for another column", async () => {
    const rows = await originalWorkbook();
    // The other sheets, a list among them, are neither read nor offered.
    expect(workbookFileSheet(rows)).toEqual({ name: "All_data", names: ["All_data"] });
    expect(workbookFileRecognisedColumns(rows)).toEqual({ columns: [], edits: [], undecided: [] });
    expect(readCostingWorkbookRows(rows).layout).toBe("costing");
    expect(inspectCostingWorkbookColumns(rows).layout).toBe("costing");
  });
});
