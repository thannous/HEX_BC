import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import { projectWorkbookColumns, readWorkbookCompanionSheets } from "@/lib/catalogue/costing-workbook-companion-file";

/**
 * The other sheets of the costing workbook, read in the browser:
 *  1. a row is no longer where the spreadsheet numbers it once the sheet is projected, so the server names the
 *     wrong row;
 *  2. a column the reader does not read is sent (the body grows past the limit), or one it reads is lost;
 *  3. a date is sent as a local Date (shifted by the time zone) rather than the serial the cell holds;
 *  4. a sheet named with other capitals is not found;
 *  5. an error cell (#N/A) or a formula saved without its value is sent blank, and read as 0 h or 0 €;
 *  6. a sheet past the import's limit is cut, and a kit across the limit is imported incomplete;
 *  7. a code formatted « 000042 » is sent as 42, and links another article (or none).
 */

describe("projectWorkbookColumns", () => {
  it("keeps the read columns in the reader's order and every row in its place (1, 2)", () => {
    const rows = [
      ["Titre du tableau"],
      [],
      ["Remarque", "Prix unitaire", "ID (nous)", "Fichier source"],
      ["à voir", 4.31, "TUB.F.20", "C:\\fictif\\devis.pdf"],
    ];
    expect(projectWorkbookColumns(rows, ["ID (nous)", "Prix unitaire", "Date du prix"])).toEqual([
      [], [], ["ID (nous)", "Prix unitaire"], ["TUB.F.20", 4.31],
    ]);
  });
});

describe("readWorkbookCompanionSheets", () => {
  it("reads the wanted sheets of a file, dates as their serial (3, 4)", async () => {
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([["ID (nous)", "Fournisseur", "Prix unitaire", "Date du prix"], ["TUB.F.20", "Tubes Fictifs", 4.31, 46277]]);
    sheet.D2.z = "dd/mm/yyyy";
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["ID"]]), "All_data");
    XLSX.utils.book_append_sheet(book, sheet, "ACHATS");
    const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    const read = await readWorkbookCompanionSheets(bytes, [
      { sheet: "Achats", headers: ["ID (nous)", "Fournisseur", "Prix unitaire", "Date du prix"] },
      { sheet: "Kits", headers: ["ID_kit"] },
    ]);

    expect([...read.sheets.keys()]).toEqual(["Achats"]);
    expect(read.sheets.get("Achats")).toEqual([
      ["ID (nous)", "Fournisseur", "Prix unitaire", "Date du prix"], ["TUB.F.20", "Tubes Fictifs", 4.31, 46277],
    ]);
    expect(read.date1904).toBe(false);
  });

  it("sends an error cell and a formula without its value as text, never blank (5)", async () => {
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([["ID_kit", "ID_comp", "Qte", "PR. FO", "h MO"], ["K_FICTIF", "TUB.F.20", 1, null, null]]);
    sheet.D2 = { t: "e", v: 0x2a, w: "#N/A" };
    sheet.E2 = { t: "n", f: "B9*2" } as XLSX.CellObject;
    XLSX.utils.book_append_sheet(book, sheet, "Kits_Lignes");
    const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    const read = await readWorkbookCompanionSheets(bytes, [{ sheet: "Kits_Lignes", headers: ["ID_kit", "ID_comp", "Qte", "PR. FO", "h MO"] }]);

    expect(read.sheets.get("Kits_Lignes")?.[1]).toEqual(["K_FICTIF", "TUB.F.20", 1, "#N/A", "#ERREUR"]);
  });

  it("sends a code formatted with zeros as the cell shows it, and leaves quantities as numbers (7)", async () => {
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([["ID_kit", "ID_comp", "Qte"], ["K_FICTIF", 42, 1.5]]);
    sheet.B2 = { t: "n", v: 42, z: "000000" };
    sheet.C2 = { t: "n", v: 1.5, z: "0.000" };
    XLSX.utils.book_append_sheet(book, sheet, "Kits_Lignes");
    const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const headers = ["ID_kit", "ID_comp", "Qte"];

    const read = await readWorkbookCompanionSheets(bytes, [{ sheet: "Kits_Lignes", headers, codes: ["ID_kit", "ID_comp"] }]);
    const plain = await readWorkbookCompanionSheets(bytes, [{ sheet: "Kits_Lignes", headers }]);

    expect(read.sheets.get("Kits_Lignes")?.[1]).toEqual(["K_FICTIF", "000042", 1.5]);
    expect(plain.sheets.get("Kits_Lignes")?.[1]).toEqual(["K_FICTIF", 42, 1.5]);
  });

  it("refuses a sheet past the import's limit instead of cutting it (6)", async () => {
    const book = XLSX.utils.book_new();
    const rows: unknown[][] = [["ID_kit", "ID_comp", "Qte"]];
    for (let index = 0; index < 6001; index += 1) rows.push(["K_FICTIF", `COMP.${index}`, 1]);
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Kits_Lignes");
    const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    await expect(readWorkbookCompanionSheets(bytes, [{ sheet: "Kits_Lignes", headers: ["ID_kit", "ID_comp", "Qte"] }]))
      .rejects.toThrow(/^L’onglet « Kits_Lignes » compte 6\s002 lignes : l’import en accepte 6\s000 au plus\.$/u);
  });
});
