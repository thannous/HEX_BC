import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import {
  costingWorkbookMissingColumnsMessage,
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
  workbookFileRecognisedColumns,
  workbookFileSheet,
} from "./costing-workbook-file";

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
  return { rows, sheet, recognised, mapped, sent, read: readCostingWorkbookRows(sent), inspection: inspectCostingWorkbookColumns(mapped) };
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
