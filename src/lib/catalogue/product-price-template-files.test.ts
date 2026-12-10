// The templates under public/templates are opened by the chiffreurs in Excel and by other tools (ExcelJS among
// them), not only by MergeOne's importer: each must be a well-formed package.
import { readFile } from "node:fs/promises";
import path from "node:path";

import { Workbook } from "exceljs";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

const TEMPLATES = ["v1", "v2", "v3"].map((version) => `hex-bc-produits-tarifs-${version}.xlsx`);

const templatePath = (name: string) => path.join(process.cwd(), "public/templates", name);

describe.each(TEMPLATES)("%s", (name) => {
  it("opens in ExcelJS with its four sheets and three tables", async () => {
    const workbook = new Workbook();
    await workbook.xlsx.readFile(templatePath(name));

    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      "Mode d'emploi",
      "Produits",
      "Tarifs fournisseurs",
      "Listes",
    ]);
    expect(workbook.worksheets.map((sheet) => sheet.getTables().length)).toEqual([0, 1, 1, 1]);
    expect(workbook.getWorksheet("Produits")?.getTable("HexBcProducts")).toBeDefined();
    expect(workbook.getWorksheet("Tarifs fournisseurs")?.getTable("HexBcSupplierPrices")).toBeDefined();
    expect(workbook.getWorksheet("Listes")?.getTable("HexBcValidationLists")).toBeDefined();
  });

  it("writes each cell inside its own row, rows in ascending order, [Content_Types].xml first", async () => {
    const file = await readFile(templatePath(name));
    const entries = unzipSync(new Uint8Array(file));
    const names = Object.keys(entries);
    expect(names[0]).toBe("[Content_Types].xml");

    const misplaced: string[] = [];
    for (const entry of names.filter((part) => /^xl\/worksheets\/sheet\d+\.xml$/.test(part))) {
      const xml = strFromU8(entries[entry]);
      let previousRow = 0;
      for (const [, rowAttributes, body = ""] of xml.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
        const rowNumber = Number(/\br="(\d+)"/.exec(rowAttributes)?.[1]);
        if (!(rowNumber > previousRow)) misplaced.push(`${entry} row ${rowNumber} after ${previousRow}`);
        previousRow = rowNumber;
        for (const [, reference, cellRow] of body.matchAll(/<(?:\w+:)?c\b[^>]*?\br="([A-Z]+(\d+))"/g)) {
          if (Number(cellRow) !== rowNumber) misplaced.push(`${entry} ${reference} in row ${rowNumber}`);
        }
      }
    }
    expect(misplaced).toEqual([]);
  });
});
