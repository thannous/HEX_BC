import { writeFile } from "node:fs/promises";

import { Workbook } from "exceljs";
import { describe, expect, it } from "vitest";

import { headersOf, MERGEONE_SHEETS } from "@/lib/catalogue/mergeone-workbook-format";
import { readMergeOneWorkbook } from "@/lib/catalogue/mergeone-workbook-read";
import { writeMergeOneWorkbook } from "@/lib/catalogue/mergeone-workbook-write";
import { SAMPLE_IDS, sampleWorkbookContent } from "@/lib/catalogue/mergeone-workbook.test-fixtures";

async function load(bytes: Buffer) {
  const workbook = new Workbook();
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  return workbook;
}

const toArrayBuffer = (bytes: Buffer) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

describe("writeMergeOneWorkbook", () => {
  it("writes every sheet with its exact headers, the version in Lisez-moi!B2 and the lists", async () => {
    const workbook = await load(await writeMergeOneWorkbook(sampleWorkbookContent()));
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      "Lisez-moi", "Articles", "Tarifs fournisseurs", "Kits", "Lignes de kit", "Listes",
    ]);
    expect(workbook.getWorksheet("Lisez-moi")?.getCell("B2").value).toBe("4.0");
    const articles = workbook.getWorksheet("Articles")!;
    expect((articles.getRow(1).values as unknown[]).slice(1)).toEqual(headersOf("articles"));
    expect((workbook.getWorksheet("Lignes de kit")!.getRow(1).values as unknown[]).slice(1)).toEqual(headersOf("kitLines"));
    const lists = workbook.getWorksheet("Listes")!;
    expect(lists.getCell("B1").value).toBe("Familles");
    expect(lists.getCell("B2").value).toBe("Démo Tube");
    expect(lists.getCell("C3").value).toBe("Négoce Exemple");
  });

  it("writes cents as euros, dates as dates, yes/no as text, and greys the identifier", async () => {
    const workbook = await load(await writeMergeOneWorkbook(sampleWorkbookContent()));
    const articles = workbook.getWorksheet("Articles")!;
    expect(articles.getCell("A2").value).toBe(SAMPLE_IDS.article);
    expect(articles.getCell("K2").value).toBe(1.9);
    expect(articles.getCell("K3").value).toBeNull();
    expect(["L", "M", "N", "O", "P"].map((column) => articles.getCell(`${column}2`).value)).toEqual([
      0.3125, "Monteur démo", 999_999_999.999999, 0, "non",
    ]);
    expect(["L", "M", "N", "O", "P"].map((column) => articles.getCell(`${column}3`).value)).toEqual([
      null, null, null, null, "oui",
    ]);
    expect(articles.getCell("A1").fill).toMatchObject({ type: "pattern", fgColor: { argb: "FFE5E7EB" } });
    const tariffs = workbook.getWorksheet("Tarifs fournisseurs")!;
    expect(tariffs.getCell("J2").value).toEqual(new Date("2026-11-01T00:00:00.000Z"));
    expect(tariffs.getCell("F2").value).toBe(1.75);
  });

  it("escapes text that Excel would read as a formula", async () => {
    const workbook = await load(await writeMergeOneWorkbook(sampleWorkbookContent()));
    const articles = workbook.getWorksheet("Articles")!;
    expect(articles.getCell("B3").value).toBe("'-DEMO-NEG");
    expect(articles.getCell("C3").value).toBe("'=HYPERLINK(\"http://exemple.test\")");
    expect(articles.getCell("C3").type).not.toBe(6 /* ValueType.Formula */);
    expect(workbook.getWorksheet("Tarifs fournisseurs")!.getCell("L2").value).toBe("'@remise chantier");
  });

  it("offers the lists as dropdowns, strict for names and loose for units", async () => {
    const workbook = await load(await writeMergeOneWorkbook(sampleWorkbookContent()));
    const articles = workbook.getWorksheet("Articles")!;
    expect(articles.getCell("D2").dataValidation).toMatchObject({
      type: "list", formulae: ["'Listes'!$B$2:$B$3"], errorStyle: "stop",
    });
    expect(articles.getCell("J100").dataValidation).toMatchObject({ type: "list", errorStyle: "warning" });
    expect(articles.getCell("M2").dataValidation).toMatchObject({
      type: "list", formulae: ["'Listes'!$D$2:$D$2"], errorStyle: "stop", showErrorMessage: true,
    });
    expect(articles.getCell("P5000").dataValidation).toMatchObject({ formulae: ["'Listes'!$F$2:$F$3"] });
  });

  it("writes an empty template: headers, lists and instructions, no rows", async () => {
    const content = sampleWorkbookContent();
    const bytes = await writeMergeOneWorkbook({ ...content, rows: {}, scope: null });
    const workbook = await load(bytes);
    for (const name of ["Articles", "Tarifs fournisseurs", "Kits", "Lignes de kit"]) {
      expect(workbook.getWorksheet(name)!.actualRowCount).toBe(1);
    }
    const read = await readMergeOneWorkbook(toArrayBuffer(bytes));
    expect(read.format).toBe("mergeone");
    if (read.format === "mergeone") expect(read.issues.map((issue) => issue.code)).toEqual(["NO_ROWS"]);
  });

  it("is read back by the importer as written", async () => {
    const bytes = await writeMergeOneWorkbook(sampleWorkbookContent());
    if (process.env.MERGEONE_SAMPLE_OUT) await writeFile(process.env.MERGEONE_SAMPLE_OUT, bytes);
    const read = await readMergeOneWorkbook(toArrayBuffer(bytes));
    expect(read.format).toBe("mergeone");
    if (read.format !== "mergeone") return;
    expect(read.issues).toEqual([]);
    expect(read.present).toEqual(["articles", "tariffs", "kits", "kitLines"]);
    expect(read.sheets.articles).toHaveLength(2);
    expect(read.sheets.articles[0]).toEqual({
      row: 2,
      cells: [SAMPLE_IDS.article, "DEMO-TUBE-20", "Tube démo Ø20", "Démo Tube", "Tube", "Acier", null, "Ø20", null, "ml", 1.9,
        0.3125, "Monteur démo", 999_999_999.999999, 0, "non"],
    });
    // The apostrophe stays in the raw cell; the server reads the value without it.
    expect(read.sheets.articles[1].cells[2]).toBe("'=HYPERLINK(\"http://exemple.test\")");
    expect(read.sheets.tariffs[0].cells.slice(9, 11)).toEqual(["2026-11-01", "2027-04-30"]);
    expect(read.sheets.kitLines.map((line) => line.cells[2])).toEqual([1, 2]);
    expect(MERGEONE_SHEETS.kitLines).toBe("Lignes de kit");
  });
});
