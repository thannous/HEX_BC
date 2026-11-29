import { SSF } from "xlsx";
import { describe, expect, it } from "vitest";

import { numericReferenceFormat, workbookNumericReferenceText } from "./spreadsheet-number-format";

const read = (value: number, format: string | undefined) =>
  workbookNumericReferenceText(value, format, (pattern) => SSF.format(pattern, value), format ? SSF.format(format, value) : undefined);

describe("workbookNumericReferenceText", () => {
  // Invented codes. What SheetJS 0.20.3 shows for each is in the comment.
  it.each<[string | undefined, number, string]>([
    [undefined, 3250614312345, "3250614312345"], // « 3.25061E+12 »
    ["General", 3250614312345, "3250614312345"],
    ["0", 3250614312345, "3250614312345"],
    ["#,##0", 8199, "8199"], // « 8,199 »
    ["[$-40C]0", 3250614312345, "3250614312345"], // « $3250614312345 »
    ["[$-fr-FR]0", 3250614312345, "3250614312345"],
    ["[$-40C]General", 1002, "1002"],
    ["_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-", 3250614312345, "3250614312345"], // « 3,250,614,312,345 »
    ["_-* # ##0 _€_-;-* # ##0 _€_-;_-* \"-\" _€_-;_-@_-", 3250614312345, "3250614312345"], // « 3250614312 345 »
    ["_-* #,##0\\ _€_-;\\-* #,##0\\ _€_-;_-* \"-\"??\\ _€_-;_-@_-", 3250614312345, "3250614312345"],
    ["[$-40C]_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-", 8199, "8199"],
    ["0_);(0)", 8199, "8199"],
    ["000000", 1234, "001234"],
    ["[$-40C]000000", 1234, "001234"], // « $001234 »
    ["[$-40C]00000", 1001, "01001"],
    ["0.00E+00", 3250614312345, "3250614312345"], // « 3.25E+12 »
    ["0\" mm\"", 40, "40 mm"],
    ["[$-40C]0\" mm\"", 1004, "1004 mm"],
    ["\"EN \"0", 10242, "EN 10242"],
    ["[$€-40C]0", 1005, "€1005"],
    ["0\\ [$€-40C]", 1006, "1006 €"],
    ["General", 12.5, "12.5"],
  ])("under %s, %d reads %s", (format, value, expected) => {
    expect(read(value, format)).toBe(expected);
  });

  it("keeps what the file shows when the format cannot be rendered", () => {
    expect(workbookNumericReferenceText(12.5, "0.0\" u\"", () => { throw new Error("unreadable"); }, "12.5 u")).toBe("12.5 u");
  });
});

describe("numericReferenceFormat", () => {
  it.each([
    ["_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-", "#,##0"],
    ["_-* #,##0\\ _€_-;\\-* #,##0\\ _€_-", "#,##0"],
    ["[$-40C]000000", "000000"],
    ["\"\"0\"\"", "0"],
    ["[$-40C]", "General"],
    ["[Red]0", "[Red]0"],
  ])("reduces %s to %s", (format, expected) => {
    expect(numericReferenceFormat(format)).toBe(expected);
  });
});
