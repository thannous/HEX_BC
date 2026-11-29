import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import {
  costingWorkbookColumnsRefusal,
  costingWorkbookCompetingHeadersMessage,
  costingWorkbookMissingColumnsMessage,
  costingWorkbookPointingEdits,
  hasCostingWorkbookShape,
  inspectCostingWorkbookColumns,
  readCostingWorkbookRows,
  recogniseCostingWorkbookColumns,
  workbookReferenceKey,
} from "./costing-workbook";
import { COSTING_WORKBOOK_MAX_ROWS } from "./costing-workbook-contract";
import {
  applyWorkbookFileEdits,
  costingWorkbookImportBody,
  CostingWorkbookFileError,
  readCostingWorkbookFile,
  workbookFileCostingShape,
  workbookFileOriginalRows,
  workbookFileRecognisedColumns,
  workbookFileSheet,
} from "./costing-workbook-file";
import { applyWorkbookEdits, workbookEditEntries, type WorkbookEdit } from "./costing-workbook-edits";
import { reapplyWorkbookJournal, workbookJournalRows } from "./costing-workbook-corrections";

/**
 * Failure modes, written before the code: an ordinary Excel list of articles, which is not the costing workbook
 * the import was written for, must be importable. Every file is built here from invented data and read through
 * the real file reader, then through the request body, as the server reads it.
 *  1. A workbook without a sheet « All_data » is refused, or another sheet than the one that holds the articles
 *     is read (a notes sheet, a hidden sheet), or the office cannot read another visible sheet.
 *  2. A list without « Matériau » nor « Type_ligne » is refused, or its rows are ignored because none says « Art ».
 *  3. A usual header (« Référence », « Désignation », « Prix HT »…) is not read without a click; a header that
 *     could be two columns, or one of two candidates for a column, is taken anyway; a value of the sheet (« U »)
 *     is taken for a header; a column recognised this way is blanked in the request body.
 *  4. A price read from another header is not the amount of the cell in cents (« 12,50 € », a thousands
 *     separator, a formatted number).
 *  5. The original workbook's own rules reach a list: an article is a « tube » by its first word or « divers » by
 *     default, a reference that starts with « DB_…__ » is taken for its twin.
 *  6. On a list every row is an article: a total, a section title or a header row repeated lower down is
 *     imported.
 *  7. A message names « All_data » when another sheet is read, or a refusal lists column codes instead of
 *     saying what is missing.
 *  8. (review) The original workbook with its « Type_ligne » header renamed is read as a list: a note row and an
 *     earlier import's prefixed reference become drafts, every family is lost. A sheet of the original's shape
 *     must wait for the office to point that column.
 *  9. (review) A list that names a column by its own header and also holds a usual header of it (« ID » and
 *     « Réf », « Caractéristique » and « Désignation ») has one of them read without a word.
 * 10. (review) A price is read from a usual header while another price-like header sits beside it (« Prix net HT »,
 *     « Remise », « Prix de vente »): the wrong amount may become the reference price.
 * 11. (review) A password-protected workbook or an old .xls renamed .xlsx is refused without saying why.
 * 12. (review) « Reprendre les corrections » on the same list chosen again drops valid corrections: they are checked
 *     against the file's headers before its usual headers are read as their columns.
 */

type Cell = string | number | null;

function workbook(sheets: Record<string, Cell[][]>, prepare?: (book: XLSX.WorkBook) => void): ArrayBuffer {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  prepare?.(book);
  return XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
}

/** The file as the screen loads it: the sheet read, the columns recognised at load, what the server then reads. */
async function load(file: ArrayBuffer, wanted?: string) {
  const rows = await readCostingWorkbookFile(file, wanted);
  const sheet = workbookFileSheet(rows);
  const recognised = workbookFileRecognisedColumns(rows);
  const mapped = applyWorkbookFileEdits(rows, recognised.edits);
  const sent = (JSON.parse(costingWorkbookImportBody(mapped, false, {}, sheet?.name)) as { rows: typeof rows }).rows;
  return {
    rows, sheet, recognised, mapped, sent, inspection: inspectCostingWorkbookColumns(mapped),
    // Read on demand: a sheet the reader refuses throws here.
    get read() { return readCostingWorkbookRows(sent); },
  };
}

const recognisedAs = (columns: ReadonlyArray<{ column: string; text: string }>) => columns.map(({ column, text }) => [text, column]);

// a. One sheet, the usual four headers, no family.
const FILE_A = () => workbook({
  Tarif: [
    ["Référence", "Désignation", "Unité", "Prix HT"],
    ["RAC-001", "Raccord laiton 15/21", "u", 4.2],
    ["TUB-020", "Tube cuivre écroui 20x22", "ml", "12,50 €"],
    ["VAN-100", "Vanne à sphère DN100", "U", "1 234,50 €"],
    [10452, "Collier isophonique", "pce", 1234.5],
    ["DIV-9", "Divers petites fournitures", "ens", "1 045,00 €"],
  ],
}, (book) => {
  // A price shown with its thousands separator in Excel.
  book.Sheets.Tarif.D5.z = "#,##0.00";
});

// b. One sheet per trade, headers on row 3 under a title block, a free-text family, prices written with « € ».
const TRADE_HEADERS = ["Code", "Libellé", "Famille", "U", "PU HT"];
const FILE_B = () => workbook({
  Notes: [["Tarifs fictifs 2026"], ["Mise à jour trimestrielle, prix hors taxes"]],
  Plomberie: [
    ["Entreprise fictive — tarif plomberie"],
    [],
    TRADE_HEADERS,
    ["PL-01", "Mitigeur lavabo", "Plomberie", "u", "89,90 €"],
    ["PL-02", "Siphon PVC 40", "Plomberie", "u", "12,50 €"],
    ["PL-03", "Tube PER 16", "Tubes", "ml", "1 045,00 €"],
  ],
  CVC: [
    ["Entreprise fictive — tarif CVC"],
    [],
    TRADE_HEADERS,
    ["CV-01", "Bouche d’extraction", "CVC", "u", "24,00 €"],
    ["CV-02", "Gaine souple Ø125", "CVC", "ml", "6,35 €"],
  ],
  Archive: [
    ["Référence", "Désignation", "Unité", "Prix HT", "Fournisseur", "Réf. fournisseur", "Famille"],
    ["OLD-1", "Article retiré", "u", 1, "Ancien fournisseur", "AF-1", "Archive"],
  ],
}, (book) => {
  book.Workbook = { Sheets: [{ Hidden: 0 }, { Hidden: 0 }, { Hidden: 0 }, { Hidden: 1 }] };
});

// c. Six usual headers, one supplier per row.
const FILE_C = () => workbook({
  Articles: [
    ["Code article", "Libellé", "U", "PU achat", "Fournisseur", "Réf. fournisseur"],
    ["A-100", "Disjoncteur 16 A", "u", "8,40", "Comptoir Boréal", "CB-16A"],
    ["A-200", "Câble R2V 3G2,5", "ml", 1.92, "Négoce Cérès", "NC 3G25"],
    ["A-300", "Boîte de dérivation", "u", "3,05 €", "Comptoir Boréal", 440212],
  ],
});

describe("an ordinary list of articles", () => {
  it("a. reads the only sheet, takes the usual headers without a click and imports every row with its unit and price (1, 2, 3, 4)", async () => {
    const { sheet, recognised, read, inspection, sent } = await load(FILE_A());
    expect(sheet).toEqual({ name: "Tarif", names: ["Tarif"] });
    expect(recognisedAs(recognised.columns)).toEqual([["Référence", "ID"], ["Désignation", "Caractéristique"], ["Prix HT", "PR. FO"]]);
    expect(inspection).toMatchObject({ headerRow: 1, missingRequired: [], layout: "list" });
    expect(inspection.found.map(({ column }) => column)).toEqual(["ID", "Caractéristique", "Unité", "PR. FO"]);
    // The server is sent the canonical names, and the cells of the recognised columns.
    expect(sent[0]).toEqual(["ID", "Caractéristique", "Unité", "PR. FO"]);
    expect(read.issues).toEqual([]);
    expect(read.articles.map(({ row, reference, designation, unit, unit_price_cents }) => [row, reference, designation, unit, unit_price_cents])).toEqual([
      [2, "RAC-001", "Raccord laiton 15/21", "u", 420],
      [3, "TUB-020", "Tube cuivre écroui 20x22", "ml", 1250],
      [4, "VAN-100", "Vanne à sphère DN100", "u", 123450],
      [5, "10452", "Collier isophonique", "u", 123450],
      [6, "DIV-9", "Divers petites fournitures", "ens", 104500],
    ]);
    // No family in the file: none is invented, by the first word or by default (5).
    expect(read.articles.map(({ supply_type_code, supply_type_defaulted, family_code }) => [supply_type_code, supply_type_defaulted, family_code]))
      .toEqual(Array(5).fill([null, false, null]));
  });

  it("b. reads the sheet whose headers it recognises best, lets another visible sheet be read, and keeps the families as written (1, 3, 4)", async () => {
    const first = await load(FILE_B());
    // Neither the notes, first in the workbook, nor the hidden sheet, which has the most recognised headers.
    expect(first.sheet).toEqual({ name: "Plomberie", names: ["Notes", "Plomberie", "CVC"] });
    expect(first.inspection).toMatchObject({ headerRow: 3, missingRequired: [], layout: "list" });
    expect(recognisedAs(first.recognised.columns)).toEqual([
      ["Code", "ID"], ["Libellé", "Caractéristique"], ["Famille", "Type FO"], ["U", "Unité"], ["PU HT", "PR. FO"],
    ]);
    expect(first.read.articles.map(({ row, reference, unit, unit_price_cents, family_code, supply_type_code }) =>
      [row, reference, unit, unit_price_cents, family_code, supply_type_code])).toEqual([
      [4, "PL-01", "u", 8990, "Plomberie", null],
      [5, "PL-02", "u", 1250, "Plomberie", null],
      // A tube by its first word in the original workbook: here it has the family the file gives, nothing else.
      [6, "PL-03", "ml", 104500, "Tubes", null],
    ]);
    expect(first.read.issues).toEqual([]);

    const second = await load(FILE_B(), "CVC");
    expect(second.sheet).toEqual({ name: "CVC", names: ["Notes", "Plomberie", "CVC"] });
    expect(second.read.articles.map(({ reference, unit_price_cents, family_code }) => [reference, unit_price_cents, family_code]))
      .toEqual([["CV-01", 2400, "CVC"], ["CV-02", 635, "CVC"]]);

    await expect(readCostingWorkbookFile(FILE_B(), "Archive")).rejects.toThrow("Ce classeur n’a pas d’onglet visible « Archive ».");
  });

  it("c. recognises six usual headers and proposes one supplier reference per row (3, 4)", async () => {
    const { recognised, read, sent } = await load(FILE_C());
    expect(recognisedAs(recognised.columns)).toEqual([
      ["Code article", "ID"], ["Libellé", "Caractéristique"], ["U", "Unité"], ["PU achat", "PR. FO"],
      ["Fournisseur", "F1_nom"], ["Réf. fournisseur", "F1_ref"],
    ]);
    expect(sent[0]).toEqual(["ID", "Caractéristique", "Unité", "PR. FO", "F1_nom", "F1_ref"]);
    expect(read.articles.map(({ reference, unit, unit_price_cents, supplier_references }) => [reference, unit, unit_price_cents, supplier_references]))
      .toEqual([
        ["A-100", "u", 840, [{ supplier_name: "Comptoir Boréal", supplier_sku: "CB-16A", product_url: null }]],
        ["A-200", "ml", 192, [{ supplier_name: "Négoce Cérès", supplier_sku: "NC 3G25", product_url: null }]],
        ["A-300", "u", 305, [{ supplier_name: "Comptoir Boréal", supplier_sku: "440212", product_url: null }]],
      ]);
    expect(read.supplierReferenceOccurrences.map(({ row, slot, article_reference, supplier_name, supplier_sku, supplier_sku_valid }) =>
      [row, slot, article_reference, supplier_name, supplier_sku, supplier_sku_valid])).toEqual([
      [2, 1, "A-100", "Comptoir Boréal", "CB-16A", true],
      [3, 1, "A-200", "Négoce Cérès", "NC 3G25", true],
      [4, 1, "A-300", "Comptoir Boréal", "440212", true],
    ]);
  });
});

describe("recogniseCostingWorkbookColumns", () => {
  const recognised = (...rows: Cell[][]) => recognisedAs(recogniseCostingWorkbookColumns(rows).columns);

  it("takes a header for a column only when nothing else could be that column (3)", () => {
    // Accents, case, dots and spaces aside.
    expect(recognised(["RÉF.", "designation", "P.U. H.T.", "Unité de vente"]))
      .toEqual([["RÉF.", "ID"], ["designation", "Caractéristique"], ["P.U. H.T.", "PR. FO"], ["Unité de vente", "Unité"]]);
    expect(recognised(["Référence article", "Intitulé", "Prix d’achat", "Catégorie", "Code fournisseur"]))
      .toEqual([["Référence article", "ID"], ["Intitulé", "Caractéristique"], ["Prix d’achat", "PR. FO"], ["Catégorie", "Type FO"], ["Code fournisseur", "F1_ref"]]);
    // Two candidates for one column: neither.
    expect(recognised(["Réf", "Code", "Désignation"])).toEqual([["Désignation", "Caractéristique"]]);
    expect(recognised(["Référence", "Désignation", "Description"])).toEqual([["Référence", "ID"]]);
    expect(recognised(["Référence", "Désignation", "Prix", "Prix HT"])).toEqual([["Référence", "ID"], ["Désignation", "Caractéristique"]]);
    // One header that could be two columns: « Type » is the row type of the original workbook as well as a family.
    expect(recognised(["Référence", "Désignation", "Type"])).toEqual([["Référence", "ID"], ["Désignation", "Caractéristique"]]);
    expect(recognised(["Référence", "Désignation", "Type", "Type_ligne"])).toEqual([["Référence", "ID"], ["Désignation", "Caractéristique"], ["Type", "Type FO"]]);
    // The sheet names the column itself: another header is never taken for it.
    expect(recognised(["ID", "Référence", "Désignation"])).toEqual([["Désignation", "Caractéristique"]]);
    // A renamed header of the original workbook stays the office's to point at.
    expect(recognised(["ID", "Caractéristique", "PR FO", "Type ligne"])).toEqual([]);
  });

  it("finds the header row under a title block, and never takes a value of the sheet for a header (3)", () => {
    const titled = recogniseCostingWorkbookColumns([["Tarif 2026"], [], ["Réf", "Libellé", "Prix"], ["A", "B", 1]]);
    expect(titled.headerRow).toBe(3);
    expect(recognisedAs(titled.columns)).toEqual([["Réf", "ID"], ["Libellé", "Caractéristique"], ["Prix", "PR. FO"]]);
    // No usual header: the unit « U » of a data row is not the header of the units.
    expect(recogniseCostingWorkbookColumns([["Article", "Nom", "Cond."], ["X-1", "Tube", "U"]]).columns).toEqual([]);
    expect(recogniseCostingWorkbookColumns([]).columns).toEqual([]);
  });
});

describe("readCostingWorkbookRows, on a list", () => {
  const HEADERS = ["ID", "Caractéristique", "Unité", "PR. FO", "Type FO"];

  it("imports the rows that are articles, and says why another is not (2, 6)", () => {
    const result = readCostingWorkbookRows([
      HEADERS,
      ["A-1", "Tube acier", "ml", 10, "Plomberie"],
      ["PLOMBERIE"],
      [null, "Total", null, 150],
      [null, null, null, 150],
      ["Référence", "Désignation", "Unité", "Prix HT", "Famille"],
      ["ID", "Caractéristique", "Unité", "PR. FO", "Type FO"],
      ["A-2", "Coude acier", "u", "#N/A", "#REF!"],
    ]);
    expect(result.layout).toBe("list");
    expect(result.sections).toBe(0);
    expect(result.articles.map(({ row, reference, unit_price_cents, family_code }) => [row, reference, unit_price_cents, family_code]))
      .toEqual([[2, "A-1", 1000, "Plomberie"], [8, "A-2", 0, null]]);
    expect(result.issues).toEqual([
      { row: 3, reference: "PLOMBERIE", message: "Ligne sans désignation : ignorée." },
      { row: 4, reference: null, message: "Ligne sans référence : ignorée." },
      { row: 6, reference: null, message: "Ligne d’en-têtes répétée : ignorée." },
      { row: 7, reference: null, message: "Ligne d’en-têtes répétée : ignorée." },
      { row: 8, reference: "A-2", message: "Cellule en erreur dans le classeur (Famille : #REF!) : ignorée." },
      { row: 8, reference: "A-2", message: "Prix « #N/A » illisible : article importé sans prix." },
    ]);
  });

  it("keeps the original workbook's own rules for the original workbook (5)", () => {
    const list = readCostingWorkbookRows([
      ["ID", "Caractéristique", "Matériau", "Type FO", "Unité"],
      ["X1", "Tuyau enterré", "PEHD", null, "ml"],
      ["DB_Tarif__X1", "Vanne à sphère", "Robinetterie", "ROB", "u"],
      ["x1", "Répété", null, null, "u"],
    ]);
    expect(list.articles.map(({ reference, supply_type_code, supply_type_defaulted, family_code }) => [reference, supply_type_code, supply_type_defaulted, family_code]))
      .toEqual([["X1", null, false, null], ["DB_Tarif__X1", null, false, "ROB"]]);
    expect(list.issues).toEqual([{ row: 4, reference: "x1", message: "Référence déjà lue ligne 2 : ignorée." }]);
    expect(workbookReferenceKey("DB_Tarif__X1", "list")).toBe("db_tarif__x1");

    // The same rows with the original workbook's « Type_ligne » column: its inference and its prefix.
    const original = readCostingWorkbookRows([
      ["ID", "Caractéristique", "Matériau", "Type FO", "Unité", "Type_ligne"],
      ["X1", "Tuyau enterré", "PEHD", null, "ml", "Art"],
      ["DB_Tarif__X1", "Vanne à sphère", "Robinetterie", "ROB", "u", "Art"],
      ["X2", "Circulateur", "Divers", null, "u", "Art"],
    ]);
    expect(original.layout).toBe("costing");
    expect(original.articles.map(({ reference, supply_type_code, supply_type_defaulted }) => [reference, supply_type_code, supply_type_defaulted]))
      .toEqual([["X1", "tube", false], ["X2", "divers", true]]);
    expect(original.issues).toEqual([{ row: 3, reference: "DB_Tarif__X1", message: "Référence déjà lue ligne 2 : ignorée." }]);
    expect(workbookReferenceKey("DB_Tarif__X1")).toBe("x1");
  });

  it("refuses a sheet without reference or designation in the office's words (7)", () => {
    expect(() => readCostingWorkbookRows([["Article", "Nom", "Prix"], ["A", "B", 1]])).toThrow(
      "Aucune colonne de référence (« ID ») ni de désignation (« Caractéristique ») n’a été reconnue dans les lignes envoyées.",
    );
    // A list without any reference stays refused.
    expect(() => readCostingWorkbookRows([["Caractéristique", "Unité"], ["Tube", "ml"]])).toThrow(
      "Aucune colonne de référence (« ID ») n’a été reconnue dans les lignes envoyées.",
    );
    expect(costingWorkbookMissingColumnsMessage(["ID", "Caractéristique"], "Tarif 2026")).toBe(
      "Aucune colonne de référence ni de désignation n’a été reconnue dans l’onglet « Tarif 2026 ». Indiquez-les dans « Colonnes du classeur ».",
    );
    expect(costingWorkbookMissingColumnsMessage(["Caractéristique"], "Tarif 2026")).toBe(
      "Aucune colonne de désignation n’a été reconnue dans l’onglet « Tarif 2026 ». Indiquez-la dans « Colonnes du classeur ».",
    );
  });
});

describe("readCostingWorkbookFile, on a list", () => {
  it("names the sheet it reads in its refusals (7)", async () => {
    await expect(readCostingWorkbookFile(workbook({ "Tarif 2026": [] }))).rejects.toThrow("L’onglet « Tarif 2026 » de ce classeur est vide.");
    const long = [["Référence", "Désignation"], ...Array.from({ length: COSTING_WORKBOOK_MAX_ROWS }, (_, index) => [`A.${index}`, "Tube"])];
    await expect(readCostingWorkbookFile(workbook({ "Tarif 2026": long }))).rejects.toThrow(
      /^L’onglet « Tarif 2026 » compte 6\s001 lignes : l’import en accepte 6\s000 au plus\.$/,
    );
    const heavy = Array.from({ length: 20 }, () => Array(60).fill("é".repeat(2000)));
    expect(() => costingWorkbookImportBody(heavy, false, {}, "Tarif 2026")).toThrow(CostingWorkbookFileError);
    expect(() => costingWorkbookImportBody(heavy, false, {}, "Tarif 2026")).toThrow(/^L’onglet « Tarif 2026 » est trop lourd pour être envoyé/);
  });

  it("reads a sheet with data when the first visible one is empty, and « All_data » whenever the workbook has it (1)", async () => {
    // No usual header anywhere: the first sheet that holds something, for the office to point its columns.
    const unknown = await readCostingWorkbookFile(workbook({ Feuil1: [], Feuil2: [["Article", "Nom"], ["A", "B"]] }));
    expect(workbookFileSheet(unknown)).toEqual({ name: "Feuil2", names: ["Feuil1", "Feuil2"] });
    expect(unknown).toEqual([["Article", "Nom"], ["A", "B"]]);
    // The original workbook is read as before, whatever its other sheets hold: no other sheet is parsed nor offered.
    const original = await load(workbook({
      Tarif: [["Référence", "Désignation", "Unité", "Prix HT"], ["A", "B", "u", 1]],
      All_data: [["ID", "Caractéristique", "Matériau", "Type_ligne"], ["Tub.X4so.20", "Tube", "Inox 304L soudé", "Art"]],
    }));
    expect(original.sheet).toEqual({ name: "All_data", names: ["All_data"] });
    expect(original.recognised.columns).toEqual([]);
    expect(original.inspection.layout).toBe("costing");
    await expect(readCostingWorkbookFile(workbook({ Feuil1: [] }, (book) => {
      book.Workbook = { Sheets: [{ Hidden: 1 }] };
    }))).rejects.toThrow(CostingWorkbookFileError);
  });
});

describe("the original workbook's shape, on a sheet whose « Type_ligne » header was renamed (8)", () => {
  const HEADERS = ["ID", "Matériau", "Caractéristique", "Unité", "PR. FO", "Type FO", "Type_ligne"];
  const BODY: Cell[][] = [
    [null, null, "Tuyauterie inox", null, null, null, "Rub"],
    ["Tub.1", "Inox 304L", "Tube", "ml", 12.5, "I4L", "Art"],
    ["N.1", null, "À revoir", null, null, null, "Note"],
    ["DB_All_data__Tub.1", "Inox 304L", "Tube", "ml", 13, "I4L", "Art"],
    ["Div.1", "Divers", "Circulateur", "u", 10, null, "Art"],
  ];
  const renamed = (to: string) => [HEADERS.map((header) => (header === "Type_ligne" ? to : header)), ...BODY];

  it.each(["Type ligne", "Type"])("waits for « Type_ligne » to be pointed when the header reads « %s », then reads it as before", async (header) => {
    const { rows, recognised, inspection } = await load(workbook({ Sommaire: [["Bible"]], All_data: renamed(header) }));
    expect(workbookFileCostingShape(rows)).toBe(true);
    // Nothing is taken for another column on such a sheet: the office points it.
    expect(recognised).toEqual({ columns: [], edits: [], undecided: [] });
    const shaped = inspectCostingWorkbookColumns(rows, { costingShape: true });
    expect(shaped).toMatchObject({ layout: "costing", missingRequired: ["Type_ligne"], contested: [] });
    expect(shaped.unrecognised).toContainEqual({ index: 6, text: header });
    expect(inspection.missingRequired).toEqual([]);

    // Pointed, it is read as the original workbook: sections, row types, families, the prefix of an earlier import.
    const pointed = readCostingWorkbookRows(applyWorkbookEdits(rows, [{ row: 1, column: 6, value: "Type_ligne" }]));
    expect(pointed).toMatchObject({ layout: "costing", sections: 1 });
    expect(pointed.articles.map(({ reference, supply_type_code, unit_price_cents }) => [reference, supply_type_code, unit_price_cents]))
      .toEqual([["Tub.1", "tube", 1250], ["Div.1", "divers", 1000]]);
    expect(pointed.issues.map(({ row, message }) => [row, message])).toEqual([
      [4, "Ligne de type « Note » : ignorée."], [5, "Référence déjà lue ligne 3 : ignorée."],
    ]);
  });

  it("knows the shape by the sheet's name or by the original's own headers, never on a list", async () => {
    // Another sheet name: two of the headers a list never writes (« PR. FO », « Type FO », « Fiabilité (/10) »,
    // « Type_ligne », « F1_nom »…« F3_URL »).
    expect(hasCostingWorkbookShape(renamed("Type ligne"), "Tarif")).toBe(true);
    expect(hasCostingWorkbookShape([["Liste"], ["ID", "Caractéristique", "Matériau", "PR. FO", "Type FO"]], "Tarif")).toBe(true);
    expect(hasCostingWorkbookShape([["ID", "Caractéristique", "Matériau", "PR. FO"]], "Tarif")).toBe(false);
    // Headers a list may write as they are do not count: « Caractéristique », « Matériau », « Précision », « norme ».
    expect(hasCostingWorkbookShape([["ID", "Caractéristique", "Matériau", "Précision", "norme", "Prix"]], "Tarif")).toBe(false);
    expect(hasCostingWorkbookShape([["Référence", "Désignation", "Caractéristique", "Prix"]], "Tarif")).toBe(false);
    expect(hasCostingWorkbookShape([["Référence", "Désignation"]], "ALL_DATA")).toBe(true);
    for (const file of [FILE_A, FILE_B, FILE_C]) expect(workbookFileCostingShape((await load(file())).rows)).toBe(false);
    // A sheet that names « Type_ligne » needs nothing more.
    expect(inspectCostingWorkbookColumns([HEADERS, ...BODY], { costingShape: true }).missingRequired).toEqual([]);
  });
});

describe("a column a list names by its own header and by a usual one (9)", () => {
  it("reads neither, says which headers compete, and reads the one the office points", async () => {
    const { recognised, mapped, inspection } = await load(workbook({ Tarif: [["ID", "Réf", "Libellé", "PU HT"], [101, "A", "x", 5]] }));
    expect(recognisedAs(recognised.columns)).toEqual([["Libellé", "Caractéristique"], ["PU HT", "PR. FO"]]);
    expect(inspection).toMatchObject({
      layout: "list", missingRequired: ["ID"],
      contested: [{ column: "ID", headers: [{ index: 0, text: "ID" }, { index: 1, text: "Réf" }] }],
    });
    expect(inspection.unrecognised).toEqual([{ index: 0, text: "ID" }, { index: 1, text: "Réf" }]);
    // The server refuses the same rows in the same terms.
    expect(() => readCostingWorkbookRows(mapped)).toThrow(
      "Plusieurs en-têtes peuvent être la colonne « Référence » (« ID », « Réf ») : ne gardez qu’un en-tête pour cette colonne.",
    );
    expect(costingWorkbookCompetingHeadersMessage("ID", ["ID", "Réf"], "Tarif")).toBe(
      "Plusieurs en-têtes peuvent être la colonne « Référence » dans l’onglet « Tarif » : « ID », « Réf ». Indiquez le bon dans « Colonnes du classeur ».",
    );

    // The office points « Réf »: the other header is no longer read as the reference.
    const edits = costingWorkbookPointingEdits(mapped, inspection, "ID", 1);
    expect(edits).toEqual([{ row: 1, column: 1, value: "ID" }, { row: 1, column: 0, value: "ID (non lue)" }]);
    const read = readCostingWorkbookRows(applyWorkbookEdits(mapped, edits));
    expect(read.articles.map(({ reference, unit_price_cents }) => [reference, unit_price_cents])).toEqual([["A", 500]]);
    // Pointing the header that names the column itself sets the other one aside the same way.
    expect(costingWorkbookPointingEdits(mapped, inspection, "ID", 0)).toEqual([{ row: 1, column: 0, value: "ID" }, { row: 1, column: 1, value: "Réf (non lue)" }]);
  });

  it("does the same for the designation, and never on the original workbook", async () => {
    const { recognised, inspection } = await load(workbook({ Tarif: [["Référence", "Désignation", "Caractéristique", "Prix"], ["A", "Tube cuivre", "Ø 12 recuit", 5]] }));
    expect(recognisedAs(recognised.columns)).toEqual([["Référence", "ID"], ["Prix", "PR. FO"]]);
    expect(inspection).toMatchObject({
      missingRequired: ["Caractéristique"],
      contested: [{ column: "Caractéristique", headers: [{ index: 1, text: "Désignation" }, { index: 2, text: "Caractéristique" }] }],
    });
    // The original workbook names its own columns: a usual header beside them is one more column it does not read.
    const original = inspectCostingWorkbookColumns([["ID", "Réf", "Caractéristique", "Type_ligne"], ["A", "B", "Tube", "Art"]]);
    expect(original).toMatchObject({ layout: "costing", missingRequired: [], contested: [] });
  });

  it("skips a header row repeated lower down whose headers the office pointed by hand (lot 4b, 8.7)", () => {
    const header = ["Code interne", "Libellé", "Prix"];
    const rows = [header, ["A-1", "Tube acier", 10], [...header], ["A-2", "Coude acier", 5]];
    // « Code interne » is no usual name of the reference: the office points it, the others are read at load.
    const edits: WorkbookEdit[] = [
      { row: 1, column: 0, value: "ID" }, { row: 1, column: 1, value: "Caractéristique" }, { row: 1, column: 2, value: "PR. FO" },
    ];
    const mapped = applyWorkbookFileEdits(rows, edits);
    const result = readCostingWorkbookRows(mapped);
    expect(result.articles.map(({ row, reference }) => [row, reference])).toEqual([[2, "A-1"], [4, "A-2"]]);
    expect(result.issues.filter(({ row }) => row === 3)).toEqual([{ row: 3, reference: null, message: "Ligne d’en-têtes répétée : ignorée." }]);
    // The journal and the original values still read the file's own headers on that row.
    expect(workbookFileOriginalRows(rows, edits, 1)[2]).toEqual(header);
    // A row that only looks like the header (one cell in common) is an article.
    const lookalike = applyWorkbookFileEdits([header, ["Code interne", "Tube acier", 10]], edits);
    expect(readCostingWorkbookRows(lookalike).articles.map(({ reference }) => reference)).toEqual(["Code interne"]);
  });

  it("skips a repeated header whose other cells differ, on its reference and designation cells alone (lot 6)", () => {
    const header = ["Code int.", "Libellé", "Prix HT"];
    const edits: WorkbookEdit[] = [
      { row: 1, column: 0, value: "ID" }, { row: 1, column: 1, value: "Caractéristique" }, { row: 1, column: 2, value: "PR. FO" },
    ];
    const rows = [
      header, ["A-1", "Tube acier", 10],
      // The same row.
      [...header], ["A-2", "Coude acier", 5],
      // A page-break header with another price header and a note: accents, case, spaces and punctuation aside, the
      // same reference and designation headers, as the reader compares headers.
      ["CODE  INT", "libelle", "Prix HT 2026", "suite"], ["A-3", "Té acier", 7],
      // Its reference header differs: an article.
      ["Code fournisseur", "Libellé", "Prix HT"],
    ];
    const read = readCostingWorkbookRows(applyWorkbookFileEdits(rows, edits));
    expect(read.articles.map(({ row, reference }) => [row, reference])).toEqual([[2, "A-1"], [4, "A-2"], [6, "A-3"], [7, "Code fournisseur"]]);
    expect(read.issues.filter(({ message }) => message === "Ligne d’en-têtes répétée : ignorée.").map(({ row }) => row)).toEqual([3, 5]);
    // The journal and the original values still read the file's own cells on those rows.
    const original = workbookFileOriginalRows(rows, edits, 1);
    expect([original[2], original[4]]).toEqual([header, ["CODE  INT", "libelle", "Prix HT 2026", "suite"]]);
  });
});

describe("a price among other price-like headers (10)", () => {
  it.each([
    [["Réf", "Désignation", "Prix HT", "Prix net HT"], ["Prix HT", "Prix net HT"]],
    // « Net » alone says no price (« Poids net »): only « Remise » competes.
    [["Réf", "Désignation", "Prix", "Remise", "Net"], ["Prix", "Remise"]],
    [["Réf", "Désignation", "Prix", "Prix de vente"], ["Prix", "Prix de vente"]],
    [["Réf", "Désignation", "PU HT", "Montant"], ["PU HT", "Montant"]],
  ])("reads no price from %j and says which headers compete", (headers, competing) => {
    const result = recogniseCostingWorkbookColumns([headers, ["A", "x", 100, 70, 30]]);
    expect(recognisedAs(result.columns)).toEqual([["Réf", "ID"], ["Désignation", "Caractéristique"]]);
    expect(result.undecided).toEqual([{ column: "PR. FO", headers: competing.map((text) => ({ index: headers.indexOf(text), text })) }]);
  });

  it("still reads the price of a list beside a quantity, a unit of sale or a power", () => {
    for (const headers of [["Réf", "Désignation", "Qté", "Prix"], ["Réf", "Désignation", "Unité de vente", "Prix"], ["Réf", "Désignation", "Puissance", "PU"]]) {
      const result = recogniseCostingWorkbookColumns([headers, ["A", "x", 3, 300]]);
      expect(result.columns.find(({ column }) => column === "PR. FO")?.text).toBe(headers[3]);
      expect(result.undecided).toEqual([]);
    }
    // Two usual names of the price: neither, and both are said.
    expect(recogniseCostingWorkbookColumns([["Réf", "Désignation", "Prix", "Prix HT"]]).undecided)
      .toEqual([{ column: "PR. FO", headers: [{ index: 2, text: "Prix" }, { index: 3, text: "Prix HT" }] }]);
  });
});

describe("a file Excel protects or saved in the old format (11)", () => {
  it("says why it is not read", async () => {
    const cfb = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    await expect(readCostingWorkbookFile(cfb.buffer as ArrayBuffer)).rejects.toThrow(
      "Ce classeur est protégé par un mot de passe ou enregistré dans l’ancien format Excel (.xls). Enregistrez-le sans mot de passe au format .xlsx, puis choisissez-le de nouveau.",
    );
  });
});

describe("corrections taken over when the same list is chosen again (12)", () => {
  /** The journal the screen exports: the office's corrections, on the rows as the reader sees them. */
  async function journalOf(file: ArrayBuffer, own: WorkbookEdit[]) {
    const rows = await readCostingWorkbookFile(file);
    const startPoint = applyWorkbookFileEdits(rows, own);
    const renames = workbookFileRecognisedColumns(startPoint).edits;
    const mapped = applyWorkbookFileEdits(rows, [...renames, ...own]);
    const { headerRow } = inspectCostingWorkbookColumns(mapped);
    const original = workbookFileOriginalRows(rows, [...renames, ...own], headerRow);
    return workbookJournalRows(workbookEditEntries(original, own, headerRow, mapped), original, mapped);
  }
  const prepare = (rows: Parameters<typeof workbookFileRecognisedColumns>[0]) => workbookFileRecognisedColumns(rows).edits;

  it("takes over every correction of file a, whose headers were read at load", async () => {
    const own = [{ row: 3, column: 3, value: "13,00" }, { row: 4, column: 2, value: "u" }];
    const entries = await journalOf(FILE_A(), own);
    const replay = reapplyWorkbookJournal(entries, await readCostingWorkbookFile(FILE_A()), prepare);
    expect(replay).toEqual({ edits: own, skipped: [] });
  });

  it("takes over the columns the office pointed itself and the corrections that depend on them", async () => {
    const file = () => workbook({ Tarif: [["Article", "Nom", "Prix HT"], ["X-1", "Tube", 3], ["X-2", "Coude", 4]] });
    const own = [{ row: 1, column: 0, value: "ID" }, { row: 1, column: 1, value: "Caractéristique" }, { row: 2, column: 2, value: "3,50" }];
    const entries = await journalOf(file(), own);
    const replay = reapplyWorkbookJournal(entries, await readCostingWorkbookFile(file()), prepare);
    expect(replay).toEqual({ edits: own, skipped: [] });
  });
});

describe("review round 2: the original's shape and price rivals", () => {
  const list = (headers: Cell[]) => workbook({ Tarif: [headers, ["A1", "Tube cuivre", "Cuivre", "EN 1057", "12x1", 10]] });

  it.each([
    ["Référence", "Désignation", "Matériau", "Norme", "Précision", "Prix HT"],
    ["RÉFÉRENCE", "DÉSIGNATION", "MATÉRIAU", "NORME", "PRÉCISION", "PRIX HT"],
  ])("reads a list that writes « Matériau », « Norme » and « Précision » as a list: %j", async (...headers) => {
    const { rows, recognised, read } = await load(list(headers));
    expect(workbookFileCostingShape(rows)).toBe(false);
    expect(recognised.columns.map(({ column }) => column)).toEqual(["ID", "Caractéristique", "PR. FO"]);
    expect(read).toMatchObject({ layout: "list" });
    expect(read.articles.map(({ reference, designation, unit_price_cents, material }) => [reference, designation, unit_price_cents, material]))
      .toEqual([["A1", "Tube cuivre (12x1)", 1000, "Cuivre"]]);
  });

  it("keeps « CARACTERISTIQUE | MATERIAU | NORME » a list, its designation contested as in round 1", async () => {
    const { rows, inspection } = await load(workbook({ Tarif: [["REFERENCE", "DESIGNATION", "CARACTERISTIQUE", "MATERIAU", "NORME", "PRIX"], ["A1", "Tube", "Ø 12", "Cu", "EN", 10]] }));
    expect(workbookFileCostingShape(rows)).toBe(false);
    expect(inspection).toMatchObject({ layout: "list", missingRequired: ["Caractéristique"] });
    expect(inspection.contested.map(({ column }) => column)).toEqual(["Caractéristique"]);
  });

  it("blocks a cut-down original without « Type_ligne » with the same sentence", async () => {
    const rows = await readCostingWorkbookFile(workbook({ Feuil1: [["ID", "Caractéristique", "Matériau", "PR. FO", "Type FO"], ["T.1", "Tube", "Cu", 5, "I4L"]] }));
    expect(workbookFileCostingShape(rows)).toBe(true);
    expect(costingWorkbookColumnsRefusal(inspectCostingWorkbookColumns(rows, { costingShape: true }), "Feuil1")).toBe(
      "L’onglet « Feuil1 » a la forme du classeur de chiffrage, mais sa colonne « Type_ligne » n’a pas été reconnue. Indiquez-la dans « Colonnes du classeur ».",
    );
  });

  it("refuses on the server rows of the original without « Type_ligne », and still reads files b and c as sent", async () => {
    const original = [
      ["Fiabilité (/10)", "ID", "Matériau", "Caractéristique", "Unité", "PR. FO", "Type FO", "F1_nom", "F1_ref", "F1_URL", "F2_nom", "F2_ref", "Type ligne"],
      [8, "Tub.1", "Inox", "Tube", "ml", 12.5, "I4L", "Atlas", "A-1", null, null, null, "Art"],
      [null, "N.1", null, "À revoir", null, null, null, null, null, null, null, null, "Note"],
    ];
    expect(() => readCostingWorkbookRows(original)).toThrow(
      "Ces lignes ont la forme du classeur de chiffrage, mais leur colonne « Type_ligne » n’a pas été reconnue : nommez-la « Type_ligne ».",
    );
    expect(inspectCostingWorkbookColumns(original)).toMatchObject({ layout: "costing", missingRequired: ["Type_ligne"] });
    // The rows of files b and c as the screen sends them name « PR. FO », « Type FO », « F1_nom », « F1_ref »: still lists.
    expect((await load(FILE_B())).read.layout).toBe("list");
    expect((await load(FILE_C())).read.articles).toHaveLength(3);
  });

  it.each([
    ["Prix HT", "PA HT"], ["Prix HT", "P.A."], ["Prix HT", "Px achat"], ["Prix HT", "Coût d’achat"], ["PU HT", "PV HT"],
    ["Prix", "Coût unitaire"], ["Prix HT", "Px net"], ["Prix HT", "Prix de revient"],
    ["Prix HT", "Prix net HT"], ["Prix HT", "Remise"], ["Prix HT", "Montant"], ["Prix HT", "Prix de vente"], ["Prix HT", "Prix TTC"], ["Prix HT", "Total HT"],
    // A header of one word that names a sale or a purchase is the price of it (lot 4b, 8.5).
    ["Prix HT", "Vente"], ["Prix HT", "Achat"],
  ])("reads no price from « %s » beside « %s »", (price, rival) => {
    const result = recogniseCostingWorkbookColumns([["Référence", "Désignation", price, rival], ["A", "x", 100, 70]]);
    expect(result.columns.map(({ column }) => column)).toEqual(["ID", "Caractéristique"]);
    expect(result.undecided).toEqual([{ column: "PR. FO", headers: [{ index: 2, text: price }, { index: 3, text: rival }] }]);
  });

  it.each(["Poids net", "Hauteur totale", "Point de vente", "Coefficient de vente", "Pupitre", "Pulvérisateur", "Tarification", "Sous-total", "Puissance"])(
    "reads the price beside « %s », which is no price", (other) => {
      const result = recogniseCostingWorkbookColumns([["Référence", "Désignation", "Prix HT", other], ["A", "x", 100, 70]]);
      expect(result.columns.find(({ column }) => column === "PR. FO")?.text).toBe("Prix HT");
      expect(result.undecided).toEqual([]);
    },
  );
});
