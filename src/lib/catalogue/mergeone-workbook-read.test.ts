import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

import { headersOf, type WorkbookCellValue } from "@/lib/catalogue/mergeone-workbook-format";
import { readMergeOneSheets, readMergeOneWorkbook } from "@/lib/catalogue/mergeone-workbook-read";

const readme: WorkbookCellValue[][] = [["Classeur MergeOne"], ["Version du modèle", "4.0"]];
const legacyArticleHeaders = ["ID MergeOne", "Référence", "Désignation", "Famille", "Type", "Matière", "Nuance",
  "Dimensions", "Norme", "Unité", "Prix de référence HT", "Archiver"];

function read(sheets: Record<string, WorkbookCellValue[][]>) {
  return readMergeOneSheets(Object.keys(sheets), (name) => sheets[name]);
}

describe("readMergeOneSheets", () => {
  it("accepts a file with only one data sheet filled", () => {
    const result = read({
      "Lisez-moi": readme,
      Articles: [headersOf("articles"), ["", "DEMO-1", "Article démo", "", "", "", "", "", "", "u", "1,90", null, null, null, null, ""]],
      "Tarifs fournisseurs": [headersOf("tariffs")],
    });
    expect(result.format).toBe("mergeone");
    if (result.format !== "mergeone") return;
    expect(result.issues).toEqual([]);
    expect(result.present).toEqual(["articles", "tariffs"]);
    expect(result.sheets.articles).toEqual([
      { row: 2, cells: ["", "DEMO-1", "Article démo", "", "", "", "", "", "", "u", "1,90", null, null, null, null, ""] },
    ]);
    expect(result.sheets.kits).toEqual([]);
  });

  it("recognises the original Articles layout and keeps Archiver in its original position", () => {
    const cells = [null, "DEMO-1", "Article démo", null, null, null, null, null, null, "u", 1.9, "oui"];
    const result = read({ "Lisez-moi": readme, Articles: [legacyArticleHeaders, cells] });
    expect(result).toMatchObject({ format: "mergeone", version: "4.0", issues: [],
      headers: { articles: legacyArticleHeaders }, sheets: { articles: [{ row: 2, cells }] } });
  });

  it("skips empty rows and keeps the Excel row number", () => {
    const result = read({
      "Lisez-moi": readme,
      Kits: [headersOf("kits"), [null, null], ["", "KIT-1", "Kit démo", "u", null, null, null]],
    });
    expect(result.format === "mergeone" && result.sheets.kits.map((row) => row.row)).toEqual([3]);
  });

  it("refuses missing, unknown or reordered columns, naming them", () => {
    const headers = headersOf("articles");
    const result = read({
      "Lisez-moi": readme,
      Articles: [[...headers.filter((header) => header !== "Famille"), "Couleur"]],
      Kits: [[headers[1], headersOf("kits")[0], ...headersOf("kits").slice(2)]],
    });
    expect(result.format).toBe("mergeone");
    if (result.format !== "mergeone") return;
    expect(result.issues.map((issue) => issue.code)).toEqual(["INVALID_HEADERS", "INVALID_HEADERS"]);
    expect(result.issues[0].message).toContain("colonnes manquantes : Famille");
    expect(result.issues[0].message).toContain("colonnes inconnues : Couleur");
    expect(result.issues[1].message).toContain("Feuille « Kits »");
  });

  it("refuses an unknown sheet instead of guessing it was renamed", () => {
    const result = read({ "Lisez-moi": readme, Article: [headersOf("articles")], Articles: [headersOf("articles"), ["", "A"]] });
    expect(result.format === "mergeone" && result.issues.map((issue) => issue.message)).toEqual([
      expect.stringContaining("Feuilles inconnues : « Article »"),
    ]);
  });

  it("recognises the products and prices template v1–v3, and refuses any other workbook", () => {
    expect(read({ "Mode d'emploi": [], Produits: [], "Tarifs fournisseurs": [] })).toEqual({ format: "legacy-template" });
    const other = read({ Feuil1: [["a"]] });
    expect(other.format).toBe("unknown");
    expect(other.format === "unknown" && other.issues[0].message).toContain("n’est pas un classeur MergeOne");
  });

  it("refuses another version", () => {
    const result = read({ "Lisez-moi": [["Classeur"], ["Version du modèle", "5.0"]], Articles: [headersOf("articles")] });
    expect(result.format === "unknown" && result.issues[0].code).toBe("VERSION_UNSUPPORTED");
  });

  it("refuses a workbook without any row", () => {
    const result = read({ "Lisez-moi": readme, Articles: [headersOf("articles")] });
    expect(result.format === "mergeone" && result.issues.map((issue) => issue.code)).toEqual(["NO_ROWS"]);
  });
});

describe("readMergeOneWorkbook", () => {
  it("sends an error cell and a formula saved without its value as text, never blank", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(readme), "Lisez-moi");
    const headers = headersOf("kitLines");
    const line = ["", "KIT-1", 1, "Ligne libre", "", "Pose", 1, "u", 1, 2, "", 12, ""];
    const sheet = XLSX.utils.aoa_to_sheet([headers, line]);
    // Heures MO (J2) in error, Coût unitaire HT (L2) a formula without its cached value.
    sheet.J2 = { t: "e", v: 0x2a, w: "#N/A" };
    sheet.L2 = { t: "n", f: "B9*2" } as XLSX.CellObject;
    XLSX.utils.book_append_sheet(book, sheet, "Lignes de kit");
    const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    const result = await readMergeOneWorkbook(bytes);

    expect(result.format).toBe("mergeone");
    if (result.format !== "mergeone") return;
    const cells = result.sheets.kitLines[0]?.cells ?? [];
    expect(cells[headers.indexOf("Heures MO")]).toBe("#N/A");
    expect(cells[headers.indexOf("Coût unitaire HT")]).toBe("#ERREUR");
  });

  it("keeps a reference typed as a number formatted with zeros as the cell shows it, and quantities as numbers", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(readme), "Lisez-moi");
    const headers = headersOf("kitLines");
    const sheet = XLSX.utils.aoa_to_sheet([headers, ["", "KIT-1", 1, "Fourniture", 42, "", 1.5, "u", "", "", "", "", ""]]);
    const referenceColumn = XLSX.utils.encode_col(headers.indexOf("Référence article"));
    const quantityColumn = XLSX.utils.encode_col(headers.indexOf("Quantité par unité de kit"));
    sheet[`${referenceColumn}2`] = { t: "n", v: 42, z: "000000" };
    sheet[`${quantityColumn}2`] = { t: "n", v: 1.5, z: "0.000" };
    XLSX.utils.book_append_sheet(book, sheet, "Lignes de kit");
    const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    const result = await readMergeOneWorkbook(bytes);

    expect(result.format).toBe("mergeone");
    if (result.format !== "mergeone") return;
    const cells = result.sheets.kitLines[0]?.cells ?? [];
    expect(cells[headers.indexOf("Référence article")]).toBe("000042");
    expect(cells[headers.indexOf("Quantité par unité de kit")]).toBe(1.5);
  });
});
