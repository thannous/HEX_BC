// Ways a typed page entry could retain pages the estimator did not mean, each checked below:
// 1. a range (« 1-2 ») read as an invalid page, then written as page -1 (N26);
// 2. an entry that names no page standing for some other pages, or for every page;
// 3. a page past the end of the piece, a number no piece reaches (the server refuses it past the safe integers), or a
//    range so wide it cannot be retained.
import { describe, expect, it } from "vitest";

import { formatPageSelection, MAX_SELECTED_PAGES, parsePageSelection } from "@/lib/takeoff/page-selection";

describe("parsePageSelection", () => {
  it("reads pages and ranges, however they are separated and written", () => {
    expect(parsePageSelection("1-2")).toEqual({ pages: [1, 2] });
    expect(parsePageSelection("1, 3")).toEqual({ pages: [1, 3] });
    expect(parsePageSelection(" 2 à 4 ; 7 ")).toEqual({ pages: [2, 3, 4, 7] });
    expect(parsePageSelection("1 – 3, 5")).toEqual({ pages: [1, 2, 3, 5] });
    expect(parsePageSelection("4—6 8")).toEqual({ pages: [4, 5, 6, 8] });
    expect(parsePageSelection("12")).toEqual({ pages: [12] });
  });

  it("retains each page once, in order, and a range written backwards", () => {
    expect(parsePageSelection("5, 1-3, 2")).toEqual({ pages: [1, 2, 3, 5] });
    expect(parsePageSelection("6-4")).toEqual({ pages: [4, 5, 6] });
  });

  it("reads an empty entry as every page, and separators alone as no entry at all", () => {
    expect(parsePageSelection("")).toEqual({ pages: [] });
    expect(parsePageSelection("   ")).toEqual({ pages: [] });
    for (const text of [",", ";", " , ; "]) {
      expect(parsePageSelection(text)).toEqual({ error: "Indiquez des pages, ou videz le champ pour lire toutes les pages." });
    }
  });

  it("refuses an entry that names no page, and says which part", () => {
    expect(parsePageSelection("1, invalid")).toEqual({ error: "« invalid » n’est ni une page ni une plage de pages." });
    expect(parsePageSelection("1-")).toEqual({ error: "« 1- » n’est ni une page ni une plage de pages." });
    expect(parsePageSelection("1.5")).toEqual({ error: "« 1.5 » n’est ni une page ni une plage de pages." });
    expect(parsePageSelection("-2")).toEqual({ error: "« -2 » n’est ni une page ni une plage de pages." });
    expect(parsePageSelection("0")).toEqual({ error: "« 0 » : la première page est la page 1." });
    expect(parsePageSelection("0-2")).toEqual({ error: "« 0-2 » : la première page est la page 1." });
  });

  it("refuses a page past the end of the piece, and a range wider than a piece may retain", () => {
    expect(parsePageSelection("1-4", 3)).toEqual({ error: "« 1-4 » dépasse la dernière page de la pièce (3)." });
    expect(parsePageSelection("1-3", 3)).toEqual({ pages: [1, 2, 3] });
    expect(parsePageSelection("99999999999999999")).toEqual({ error: "« 99999999999999999 » : aucune pièce n’a autant de pages." });
    expect(parsePageSelection("100000")).toEqual({ error: "« 100000 » : aucune pièce n’a autant de pages." });
    expect(parsePageSelection("99999")).toEqual({ pages: [99999] });
    expect(parsePageSelection("1-99999999")).toEqual({ error: expect.stringMatching(/^Au plus 2\s000 pages par pièce\.$/u) });
    expect(parsePageSelection(`1-${MAX_SELECTED_PAGES}`)).toEqual({ pages: Array.from({ length: MAX_SELECTED_PAGES }, (_, index) => index + 1) });
    expect(parsePageSelection(`1-${MAX_SELECTED_PAGES}, ${MAX_SELECTED_PAGES + 1}`)).toEqual({ error: expect.stringMatching(/^Au plus 2\s000 pages par pièce\.$/u) });
  });
});

describe("formatPageSelection", () => {
  it("writes runs as ranges, and reads back as the same pages", () => {
    expect(formatPageSelection([])).toBe("");
    expect(formatPageSelection([1, 2, 3, 5])).toBe("1-3, 5");
    expect(formatPageSelection([7, 1, 2])).toBe("1-2, 7");
    expect(formatPageSelection([4])).toBe("4");
    for (const pages of [[1, 2, 3, 5], [2, 4, 6], [10, 11]]) expect(parsePageSelection(formatPageSelection(pages))).toEqual({ pages });
  });
});
