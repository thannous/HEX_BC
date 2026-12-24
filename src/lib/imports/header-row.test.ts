import * as XLSX from "xlsx";
import { describe, expect, it, vi } from "vitest";

import {
  detectHeaderRowIndex,
  normalizeHeaderRowNumber,
  resolveHeaderRowIndex,
} from "./header-row";
import { parseImportFile, parseWorkbookMatrixWithTimeout } from "./parser";

function createWorkbookFile(matrix: unknown[][]): File {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(matrix);
  XLSX.utils.book_append_sheet(workbook, sheet, "Sheet1");
  const content = XLSX.write(workbook, { bookType: "xlsx", type: "array" });

  return new File([content], "sample.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

describe("header-row detection", () => {
  it("detects a real header row after title and blank lines", () => {
    const matrix = [
      ["COLT PAR2 LOT05 - DPGF TUYAUTERIE LOT 04"],
      [],
      ["Description", "Famille Achat", "FO / MO", "QtE Atelier", "PU FO", "TOTAL HT"],
      ["Tube DN15", "Tube", "FOURNITURE", "", "", "0.00 EUR"],
    ];

    expect(detectHeaderRowIndex(matrix)).toBe(2);
  });

  // The second line holds more header words than the first: the detection picks it.
  it.each([
    ["the supplier, one article column and the price", ["raw_supplier", "raw_designation", "raw_price"], 0],
    ["the names of the former export", ["raw_supplier", "raw_product", "raw_price"], 0],
    ["no article column", ["raw_supplier", "raw_price", "raw_unit", "raw_currency", "error_code", "suggested_fix"], 1],
    ["no price", ["raw_supplier", "raw_reference", "raw_designation", "raw_product", "raw_unit"], 1],
    ["no supplier", ["raw_reference", "raw_designation", "raw_product", "raw_price", "line_number"], 1],
    ["a name that only starts alike", ["raw_supplier_name", "raw_reference", "raw_price"], 1],
    ["none of the names", ["fournisseur", "article", "tarif"], 1],
  ])("recognises the header of a price corrections file by its needed columns alone: %s", (_case, names, expected) => {
    const matrix = [names, ["Référence", "Désignation", "Unité", "Quantité", "Prix", "Montant"], ["A", "B", "u", "1", "2", "2"]];
    expect(detectHeaderRowIndex(matrix)).toBe(1);
    expect(resolveHeaderRowIndex(matrix)).toBe(expected);
  });

  it("does not let dense data rows outrank sparse generic headers", () => {
    const matrix = [
      ["Export chantier"],
      ["Column A", "", "Column C"],
      ["alpha", "beta", "gamma"],
      ["delta", "epsilon", "zeta"],
    ];

    expect(detectHeaderRowIndex(matrix)).toBe(1);
  });

  it("detects headers beyond long non-empty preambles", () => {
    const preamble = Array.from({ length: 60 }, (_, index) => [
      `Ligne meta ${index + 1}`,
    ]);

    const matrix = [
      ...preamble,
      ["Description", "Famille Achat", "QtE Atelier", "PU FO"],
      ["Tube DN15", "Tube", 2, 10],
    ];

    expect(detectHeaderRowIndex(matrix)).toBe(60);
  });

  it("resolves a manual header row when provided", () => {
    // Row 3 is a data row the detection would never choose: only the manual number explains the answer.
    const matrix = [["Titre"], ["Description", "PU HT"], ["Tube DN15", "10"]];
    expect(detectHeaderRowIndex(matrix)).toBe(1);
    expect(resolveHeaderRowIndex(matrix, { headerRowNumber: 3 })).toBe(2);
  });

  it("rejects an out-of-range manual header row", () => {
    const matrix = [["Description", "PU HT"], ["Tube DN15", "10"]];
    expect(() =>
      resolveHeaderRowIndex(matrix, { headerRowNumber: 7 })
    ).toThrow("hors limites");
  });
});

describe("header-row input normalization", () => {
  it("normalizes valid values and rejects invalid ones", () => {
    expect(normalizeHeaderRowNumber(1)).toBe(1);
    expect(normalizeHeaderRowNumber("3")).toBe(3);
    expect(normalizeHeaderRowNumber("  5 ")).toBe(5);

    expect(normalizeHeaderRowNumber(0)).toBeNull();
    expect(normalizeHeaderRowNumber(-1)).toBeNull();
    expect(normalizeHeaderRowNumber("abc")).toBeNull();
    expect(normalizeHeaderRowNumber("1.5")).toBeNull();
    expect(normalizeHeaderRowNumber("")).toBeNull();
  });
});

describe("parseImportFile with header-row options", () => {
  it("respects a manual header row override", async () => {
    const file = createWorkbookFile([
      ["COLT PAR2 LOT05 - DPGF TUYAUTERIE LOT 04"],
      [],
      ["Description", "Famille Achat", "PU FO"],
      ["Tube DN15", "Tube", 10],
      ["Tube DN20", "Tube", 12],
    ]);

    // Row 4 is a data row: the detection alone picks row 3, so these headers prove the override was honoured.
    const parsed = await parseImportFile(file, { headerRowNumber: 4 });
    expect(parsed.headers).toEqual(["Tube_DN15", "Tube", "10"]);
    expect(parsed.rows).toHaveLength(1);
  });

  it("times out when workbook parsing does not complete in time", async () => {
    vi.useFakeTimers();

    const parsingPromise = parseWorkbookMatrixWithTimeout(
      new ArrayBuffer(16),
      250,
      async () =>
        new Promise(() => {
          // keep pending on purpose
        })
    );

    const rejection = expect(parsingPromise).rejects.toThrow("Délai de traitement dépassé");
    await vi.advanceTimersByTimeAsync(250);

    await rejection;
    vi.useRealTimers();
  });
});
