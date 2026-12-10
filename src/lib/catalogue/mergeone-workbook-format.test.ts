import { describe, expect, it } from "vitest";

import {
  headersOf,
  neutralizeFormulaText,
  parseWorkbookCents,
  parseWorkbookDate,
  parseWorkbookNumber,
  parseYesNo,
  restoreNeutralizedText,
} from "@/lib/catalogue/mergeone-workbook-format";

describe("MergeOne workbook values", () => {
  it("reads French and English decimals, and number cells", () => {
    expect(parseWorkbookNumber("1,90", 2)).toEqual({ ok: true, value: 1.9 });
    expect(parseWorkbookNumber("1 250,5", 3)).toEqual({ ok: true, value: 1250.5 });
    expect(parseWorkbookNumber("1.250,50 €", 2)).toEqual({ ok: true, value: 1250.5 });
    expect(parseWorkbookNumber("1,250.50", 2)).toEqual({ ok: true, value: 1250.5 });
    expect(parseWorkbookNumber("1.9", 2)).toEqual({ ok: true, value: 1.9 });
    expect(parseWorkbookNumber(1.9, 2)).toEqual({ ok: true, value: 1.9 });
    expect(parseWorkbookNumber("", 2)).toEqual({ ok: true, value: null });
    expect(parseWorkbookNumber(null, 2)).toEqual({ ok: true, value: null });
  });

  it("refuses unreadable numbers and more decimals than the column stores, without rounding", () => {
    expect(parseWorkbookNumber("1,2,3", 2)).toEqual({ ok: false });
    expect(parseWorkbookNumber("douze", 2)).toEqual({ ok: false });
    expect(parseWorkbookNumber("1,234", 2)).toEqual({ ok: false });
    expect(parseWorkbookNumber("0,1250", 3)).toEqual({ ok: true, value: 0.125 });
    expect(parseWorkbookNumber(0.0001, 3)).toEqual({ ok: false });
  });

  it("turns euros into exact integer cents", () => {
    expect(parseWorkbookCents("1,90")).toEqual({ ok: true, value: 190 });
    expect(parseWorkbookCents(1.9)).toEqual({ ok: true, value: 190 });
    expect(parseWorkbookCents(0.29)).toEqual({ ok: true, value: 29 });
    expect(parseWorkbookCents("1,999")).toEqual({ ok: false });
    expect(parseWorkbookCents("")).toEqual({ ok: true, value: null });
  });

  it("reads yes and no", () => {
    expect(parseYesNo("Oui")).toEqual({ ok: true, value: true });
    expect(parseYesNo("non")).toEqual({ ok: true, value: false });
    expect(parseYesNo("")).toEqual({ ok: true, value: null });
    expect(parseYesNo("peut-être")).toEqual({ ok: false });
  });

  it("reads date cells, Excel serial days, ISO and French dates", () => {
    expect(parseWorkbookDate(new Date("2026-11-01T00:00:00Z"))).toEqual({ ok: true, value: "2026-11-01" });
    expect(parseWorkbookDate(46327)).toEqual({ ok: true, value: "2026-11-01" });
    expect(parseWorkbookDate("2026-11-01")).toEqual({ ok: true, value: "2026-11-01" });
    expect(parseWorkbookDate("1/11/2026")).toEqual({ ok: true, value: "2026-11-01" });
    expect(parseWorkbookDate("31/02/2026")).toEqual({ ok: false });
    expect(parseWorkbookDate("bientôt")).toEqual({ ok: false });
  });

  it("writes formula-like text behind an apostrophe and restores it on import", () => {
    for (const text of ["=1+1", "+33 1 00", "-REF", "@SOMME(A1)", " =A1", "\t=A1"]) {
      expect(neutralizeFormulaText(text)).toBe(`'${text}`);
      expect(restoreNeutralizedText(neutralizeFormulaText(text))).toBe(text);
    }
    expect(neutralizeFormulaText("Tube Ø20")).toBe("Tube Ø20");
    expect(restoreNeutralizedText("'apostrophe gardée")).toBe("'apostrophe gardée");
  });

  it("keeps fixed headers, the identifier first", () => {
    expect(headersOf("articles")[0]).toBe("ID MergeOne");
    expect(headersOf("tariffs")[0]).toBe("ID MergeOne");
    expect(headersOf("kits")[0]).toBe("ID MergeOne");
    expect(headersOf("kitLines")[0]).toBe("ID kit MergeOne");
    expect(headersOf("articles").slice(-6)).toEqual([
      "Prix de référence HT", "Temps de pose (h par unité)", "Rôle de main-d’œuvre", "K FO", "K MO", "Archiver",
    ]);
    expect(headersOf("tariffs")).toEqual(expect.arrayContaining(["Fournisseur", "Référence article", "Valide du", "Archiver"]));
  });
});
