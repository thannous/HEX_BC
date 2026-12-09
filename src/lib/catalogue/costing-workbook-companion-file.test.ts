import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import { projectWorkbookColumns, readWorkbookCompanionSheets } from "@/lib/catalogue/costing-workbook-companion-file";

/**
 * The other sheets of the costing workbook, read in the browser:
 *  1. a row is no longer where the spreadsheet numbers it once the sheet is projected, so the server names the
 *     wrong row;
 *  2. a column the reader does not read is sent (the body grows past the limit), or one it reads is lost;
 *  3. a date is sent as a local Date (shifted by the time zone) rather than the serial the cell holds;
 *  4. a sheet named with other capitals is not found.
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
});
