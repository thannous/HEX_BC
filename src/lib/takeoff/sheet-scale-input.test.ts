import { describe, expect, it } from "vitest";

import { formatSheetScaleDenominator, sheetScaleDenominator } from "@/lib/takeoff/sheet-scale-input";

// Written before the fix: the field was a native number input, which drops « / » as it is typed. « 1/100 », the ratio
// the title block prints, became 1100 and was retained: every length of the sheet read eleven times too long.
describe("the denominator of a sheet's scale, as typed", () => {
  it("reads the denominator alone", () => {
    expect(sheetScaleDenominator("100")).toBe(100);
    expect(sheetScaleDenominator(" 50 ")).toBe(50);
    expect(sheetScaleDenominator("1 000")).toBe(1000);
    expect(sheetScaleDenominator("100,7")).toBe(100.7);
    expect(sheetScaleDenominator("100.7")).toBe(100.7);
    expect(sheetScaleDenominator("1")).toBe(1);
  });

  it("reads the ratio as the title block prints it", () => {
    for (const text of ["1/100", "1 / 100", "1:100", "1 : 100", "1/100e", "1/100è", "1/100ème", "1/100 eme", "1/100E"]) {
      expect(sheetScaleDenominator(text), text).toBe(100);
    }
    expect(sheetScaleDenominator("1/100,7")).toBe(100.7);
    expect(sheetScaleDenominator("1/1 000")).toBe(1000);
  });

  it("refuses what is not a reduction ratio 1/n within bounds, instead of guessing", () => {
    for (const text of ["", " ", "1/", "/100", "2/100", "100/1", "1/100/2", "1//100", "abc", "1/0", "0", "-100", "1/-100",
      "100000,1", "1e3", "100 m", "100e", "1e", "1/100°", "Ech 1/100"]) {
      expect(sheetScaleDenominator(text), text).toBeNull();
    }
    expect(sheetScaleDenominator("100000")).toBe(100000);
  });

  // « 1/2,500 » read as 1/2,5 would be retained and every length read a thousand times too short.
  it("refuses a comma or a dot before exactly three digits, which may be thousands or decimals", () => {
    for (const text of ["1/2,500", "1:1,250", "1,000", "2.500", "1/2.500", "100,125"]) {
      expect(sheetScaleDenominator(text), text).toBeNull();
    }
    expect(sheetScaleDenominator("1/2 500")).toBe(2500);
    expect(sheetScaleDenominator("100,12")).toBe(100.12);
    expect(sheetScaleDenominator("100,1250")).toBe(100.125);
  });

  it("shows a retained denominator in a form the field reads back to the same number", () => {
    for (const [value, text] of [[100, "100"], [100.7, "100,7"], [100.12, "100,12"], [100.125, "100,1250"], [2.5, "2,5"],
      [2.125, "2,1250"], [1250, "1250"], [100000, "100000"], [100.1255, "100,1255"]] as const) {
      expect(formatSheetScaleDenominator(value), String(value)).toBe(text);
      expect(sheetScaleDenominator(text), text).toBe(value);
    }
    expect(formatSheetScaleDenominator(null)).toBe("");
  });
});
