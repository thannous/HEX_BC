import { describe, expect, it } from "vitest";

import { withConfirmedSheetScale } from "@/lib/takeoff/sheet-scale-retained";

const SHA = "a".repeat(64);
const OTHER_SHA = "b".repeat(64);

describe("withConfirmedSheetScale", () => {
  it("starts a file's retained ratios with the sheet the cote confirms", () => {
    expect(withConfirmedSheetScale(undefined, { sha256: SHA, page: 2, denominator: 100 })).toEqual({
      sha256: SHA,
      pages: [{ page: 2, denominator: 100, basis: "confirmed" }],
    });
  });

  it("keeps the ratios the other sheets of the same file already have, in page order", () => {
    const current = { sha256: SHA, pages: [
      { page: 1, denominator: 50, basis: "cartouche_format" as const },
      { page: 3, denominator: 200, basis: "confirmed" as const },
    ] };

    expect(withConfirmedSheetScale(current, { sha256: SHA, page: 2, denominator: 100 })).toEqual({
      sha256: SHA,
      pages: [
        { page: 1, denominator: 50, basis: "cartouche_format" },
        { page: 2, denominator: 100, basis: "confirmed" },
        { page: 3, denominator: 200, basis: "confirmed" },
      ],
    });
    // The retained ratios are replaced, never changed in place.
    expect(current.pages).toHaveLength(2);
  });

  it("replaces the ratio the sheet had, read or confirmed", () => {
    const current = { sha256: SHA, pages: [{ page: 2, denominator: 50, basis: "cartouche_format" as const }] };

    expect(withConfirmedSheetScale(current, { sha256: SHA, page: 2, denominator: 100 }).pages).toEqual([
      { page: 2, denominator: 100, basis: "confirmed" },
    ]);
  });

  it("drops the ratios retained on another revision of the file: they do not hold for this one", () => {
    const current = { sha256: OTHER_SHA, pages: [{ page: 1, denominator: 50, basis: "confirmed" as const }] };

    expect(withConfirmedSheetScale(current, { sha256: SHA, page: 2, denominator: 100 })).toEqual({
      sha256: SHA,
      pages: [{ page: 2, denominator: 100, basis: "confirmed" }],
    });
  });
});
