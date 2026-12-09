import { describe, expect, it } from "vitest";

import { maxPdfTextLines } from "@/lib/estimates/pdf-height-bound";

describe("PDF text line bound", () => {
  // 100 pt at 10 pt: at most 10 characters per line.
  it("packs words greedily at one em per character", () => {
    expect(maxPdfTextLines("", 100, 10)).toBe(1);
    expect(maxPdfTextLines("abcd efghi", 100, 10)).toBe(1);
    expect(maxPdfTextLines("abcd efghij", 100, 10)).toBe(2);
    expect(maxPdfTextLines("a b c d e f g h i j k", 100, 10)).toBe(3);
  });

  it("counts every line break and the lines of a word longer than a line", () => {
    expect(maxPdfTextLines("un\ndeux\r\ntrois\rquatre", 100, 10)).toBe(4);
    expect(maxPdfTextLines("\n\n", 100, 10)).toBe(3);
    expect(maxPdfTextLines("x".repeat(25), 100, 10)).toBe(3);
    expect(maxPdfTextLines(`ab ${"x".repeat(25)} cd`, 100, 10)).toBe(4);
  });

  it("never breaks at a non-breaking space", () => {
    expect(maxPdfTextLines("12 345 678 €", 100, 10)).toBe(2);
  });

  it("bounds the real rendering: a 35-line title stays far above half an A4 page", () => {
    const title = Array.from({ length: 35 }, (_, index) => `SECTION-${index + 1}`).join("\n");
    // Rows inherit the page's line height in points (1.35 × 9.5 pt), whatever their 8.5 pt font.
    expect(maxPdfTextLines(title, 300, 8.5) * 9.5 * 1.35).toBeGreaterThan(371);
  });
});
