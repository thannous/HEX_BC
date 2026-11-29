import { SSF } from "xlsx";
import { describe, expect, it } from "vitest";

import { numberFormatWithout, workbookNumericReferenceText } from "./spreadsheet-number-format";

/** As the readers call it: SheetJS renders, and what SheetJS shows under the file's own format is `shown`. */
const read = (value: number, format: string | undefined) =>
  workbookNumericReferenceText(value, format, (pattern) => SSF.format(pattern, value), SSF.format(format ?? "General", value));

describe("workbookNumericReferenceText", () => {
  // Invented codes. What SheetJS 0.20.3 shows for each is in the comment when it differs.
  it.each<[string | undefined, number, string]>([
    [undefined, 3250614312345, "3250614312345"], // « 3.25061E+12 »
    ["General", 3250614312345, "3250614312345"],
    ["General", 12.5, "12.5"],
    ["0", 3250614312345, "3250614312345"],
    ["#,##0", 8199, "8199"], // « 8,199 »
    ["#,##0.00", 8199, "8199"], // « 8,199.00 »
    ["[$-40C]0", 3250614312345, "3250614312345"], // « $3250614312345 »
    ["[$-fr-FR]0", 3250614312345, "3250614312345"],
    ["[$-40C]General", 1002, "1002"],
    ["_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-", 3250614312345, "3250614312345"], // « 3,250,614,312,345 »
    ["_-* # ##0 _€_-;-* # ##0 _€_-;_-* \"-\" _€_-;_-@_-", 3250614312345, "3250614312345"], // « 3250614312 345 »
    ["_-* #,##0\\ _€_-;\\-* #,##0\\ _€_-;_-* \"-\"??\\ _€_-;_-@_-", 3250614312345, "3250614312345"],
    ["[$-40C]_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-", 8199, "8199"],
    ["0_);(0)", 8199, "8199"],
    // Colour tags colour the number, they add nothing to it.
    ["[Red]#,##0", 1234, "1234"],
    ["[Blue]#,##0", 1234, "1234"],
    ["[Color10]#,##0", 1234, "1234"],
    // The zeros a padded format shows are part of the code.
    ["000000", 1234, "001234"],
    ["[$-40C]000000", 1234, "001234"], // « $001234 »
    ["[$-40C]00000", 1001, "01001"],
    ["0#########", 12, "012"],
    // Each section and condition is the one Excel uses for the value.
    ["000000;000000;00000000", 0, "00000000"],
    ["[<=99999]00000;00000-0000", 1234567, "00123-4567"],
    ["[<=99999]00000;00000-0000", 123456, "00012-3456"],
    ["[>=100000]0;000", 12, "012"],
    // Groups the format writes the code with are part of what the cell shows; spaces every three digits group thousands.
    ["0# ## ## ## ##", 612345678, "06 12 34 56 78"],
    ["00 00 00 00 00", 1234567890, "12 34 56 78 90"],
    ["00 00 00 00 00", 3250614312345, "32506 14 31 23 45"],
    ["0000 0000", 12345678, "1234 5678"],
    ["000 00", 12345, "123 45"],
    ["0 000", 1234, "1234"], // « 1 234 »
    ["# ##0", 3250614312345, "3250614312345"], // « 3250614312 345 »
    ["#\\ ##0", 8199, "8199"], // « 8 199 »
    // A scaling comma shows fewer digits than the code has: its digits, never a truncated code.
    ["0,", 3250614312345, "3250614312345"], // « 3250614312 »
    ["#,##0,", 3250614312345, "3250614312345"], // « 3,250,614,312 »
    ["#,##0,", 1234, "1234"], // « 1 »
    ["0,", -5, "-5"], // « 0 »
    ["#,##0,", -5, "-5"], // « -0 »
    // A decimal point with no digit after it (« 0.### ») shows no decimals.
    ["0.###", 1234, "1234"], // « 1234. »
    ["0.###", 3250614312345, "3250614312345"],
    ["0.###", 0, "0"],
    ["0.###", 123456789, "123456789"],
    ["0.###", 12.5, "12.5"],
    ["0.0", 12.25, "12.3"],
    ["0.00E+00", 3250614312345, "3250614312345"], // « 3.25E+12 »
    // Text the format adds is what the cell shows.
    ["0\" mm\"", 40, "40 mm"],
    ["[$-40C]0\" mm\"", 1004, "1004 mm"],
    ["\"EN \"0", 10242, "EN 10242"],
    ["\"REF-\"0", 1234, "REF-1234"],
    ["00000-000", 12345678, "12345-678"],
    ["[$€-40C]0", 1005, "€1005"],
    ["0\\ [$€-40C]", 1006, "1006 €"],
    // A format that shows nothing of the number (a date out of range, « ? » for zero): its digits.
    ["dd/mm/yyyy", 123456789, "123456789"],
    ["?", 0, "0"],
    // A date shown in digits only is no scaled number: what it shows is kept (round 3).
    ["yyyy", 46000, "2025"],
    ["ddmm", 46000, "0912"],
    // A dot, comma or space written as text licenses nothing: the shown text is kept (round 5).
    ["0\".00\"", 1234, "1234.00"],
    ["0\\.00", 1234, "12.34"], // an escaped dot is text between placeholders: Excel shows « 12.34 »
    ["0\" 000\"", 1234, "1234 000"],
    ["0\",\"000", 1234, "1,234"],
    ["\"1E+\"0", 5, "1E+5"],
    // Sections that disagree on separators or scaling: the shown text is kept (round 4).
    ["[>=100000]#,##0;00\",\"00", 1234, "12,34"],
    ["[>=100000]0,;yyyy", 46000, "2025"],
    // A number under the Text format shows as under General (« 3.25061E+12 »): its digits (round 6).
    ["@", 3250614312345, "3250614312345"],
    ["@", 9007199254740992, "9007199254740992"],
    ["@", 1234, "1234"],
    // An accounting format: both number sections group with a comma, « "-" » and « @ » show no number.
    ["_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-", 8199, "8199"],
  ])("under %s, %d reads %s", (format, value, expected) => {
    expect(read(value, format)).toBe(expected);
  });

  it("keeps what the file shows when the format cannot be rendered", () => {
    expect(workbookNumericReferenceText(12.5, "[$-40C]0.0\" u\"", () => { throw new Error("unreadable"); }, "12.5 u")).toBe("12.5 u");
  });

  it("reads what the file shows when its format has nothing to drop, without rendering it again", () => {
    const render = () => { throw new Error("not called"); };
    expect(workbookNumericReferenceText(45000, "dd/mm/yyyy", render, "15/03/2027")).toBe("15/03/2027");
    expect(workbookNumericReferenceText(12.5, "General", render, "12.5")).toBe("12.5");
  });
});

describe("numberFormatWithout", () => {
  it.each<[string, Parameters<typeof numberFormatWithout>[1], string]>([
    ["[$-40C]#,##0\" mm\"", {}, "#,##0\" mm\""],
    ["[$-40C]#,##0\" mm\"", { grouping: true }, "###0\" mm\""],
    ["0, \"k\"", { grouping: true }, "0, \"k\""],
    ["_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-", { decoration: true }, "#,##0;-#,##0;\"-\";@"],
    ["[Red]0_);[Blue](0)", { decoration: true }, "0;(0)"],
    ["[Red]0_)", {}, "[Red]0_)"],
    ["[$€-40C]0\\ ", { decoration: true }, "[$€-40C]0\\ "],
  ])("reduces %s with %o to %s", (format, parts, expected) => {
    expect(numberFormatWithout(format, parts)).toBe(expected);
  });
});
