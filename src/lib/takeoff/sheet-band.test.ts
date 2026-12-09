import { describe, expect, it } from "vitest";

import { anchorsReadable } from "@/lib/takeoff/rules/registration";
import {
  bandCounts,
  bandDuplicates,
  bandDuplicatesSentence,
  bandOnSheets,
  bandPairKey,
  bandSheetsLabel,
  bandState,
  levelDuplicates,
  sheetBand,
  SHEET_BAND,
} from "@/lib/takeoff/sheet-band";
import { BUBBLES, FIRST, firstSheet, markAt as mark, PAGE, ROOMS, SECOND, secondSheet, sheet, TITLE, VIEWS }
  from "@/lib/takeoff/sheet-band.test-fixtures";

describe("sheetBand", () => {
  it("finds the band two zone sheets both draw, and what brings the second onto the first", () => {
    const band = sheetBand(firstSheet([...ROOMS, ...BUBBLES]), secondSheet([...ROOMS, ...BUBBLES]));
    expect(band.status).toBe("registered");
    if (band.status !== "registered") return;
    expect(band.dx).toBeCloseTo(FIRST.x - SECOND.x, 3);
    expect(band.dy).toBeCloseTo(FIRST.y - SECOND.y, 3);
    // The band covers the building from 30 to 40 m, in the first sheet's metres.
    expect(band.band[0]).toBeGreaterThanOrEqual(30 + FIRST.x - 0.01);
    expect(band.band[2]).toBeLessThanOrEqual(40 + FIRST.x + 0.01);
    expect(band.band[2] - band.band[0]).toBeGreaterThan(8);
  });

  it("only proposes a band whose common texts lie off the building, for the member to confirm", () => {
    const band = sheetBand(firstSheet(BUBBLES), secondSheet(BUBBLES));
    expect(band.status).toBe("proposed");
    if (band.status !== "proposed") return;
    expect(band.dx).toBeCloseTo(FIRST.x - SECOND.x, 3);
  });

  it("finds no band when the sheets share no text of the drawing", () => {
    expect(sheetBand(firstSheet([]), secondSheet([])).status).toBe("unregistered");
  });

  it("never takes two views of one zone for a band", () => {
    const other = sheet(VIEWS.first, { x: FIRST.x + 6, y: FIRST.y }, ROOMS, TITLE);
    expect(sheetBand(firstSheet(ROOMS), other).status).toBe("same_view");
  });
});

describe("bandDuplicates", () => {
  const band: [number, number, number, number] = [30 + FIRST.x, 2 + FIRST.y, 40 + FIRST.x, 30 + FIRST.y];
  const input = (referenceMarks: ReturnType<typeof mark>[], otherMarks: ReturnType<typeof mark>[], distinct: string[] = []) => ({
    band, dx: FIRST.x - SECOND.x, dy: FIRST.y - SECOND.y, reference: PAGE, other: PAGE, referenceMarks, otherMarks,
    distinct: new Set(distinct),
  });

  it("links a mark of the second sheet to the first sheet's mark on the same object in the band", () => {
    const pairs = bandDuplicates(input([mark("z1-wc", [34, 8], FIRST)], [mark("z2-wc", [34.1, 8.05], SECOND)]));
    expect(pairs).toEqual([{ reference: "z1-wc", other: "z2-wc", distance_m: expect.any(Number), distinct: false }]);
    expect(pairs[0].distance_m).toBeLessThan(SHEET_BAND.duplicate_m);
  });

  it("keeps two fixtures side by side, and what lies outside the band, apart", () => {
    const pairs = bandDuplicates(input(
      [mark("z1-left", [34, 8], FIRST), mark("z1-only", [20, 8], FIRST)],
      [mark("z2-right", [34.8, 8], SECOND), mark("z2-only", [50, 8], SECOND)],
    ));
    expect(pairs).toEqual([]);
  });

  it("pairs one to one, nearest first", () => {
    const pairs = bandDuplicates(input(
      [mark("z1-a", [34, 8], FIRST), mark("z1-b", [34.25, 8], FIRST)],
      [mark("z2-a", [34.2, 8], SECOND)],
    ));
    expect(pairs.map(({ reference, other }) => [reference, other])).toEqual([["z1-b", "z2-a"]]);
  });

  it("lists apart a pair the member called two different elements, and counts it twice", () => {
    const pairs = bandDuplicates(input([mark("z1-wc", [34, 8], FIRST)], [mark("z2-wc", [34.05, 8], SECOND)],
      [bandPairKey("z2-wc", "z1-wc")]));
    expect(pairs).toEqual([{ reference: "z1-wc", other: "z2-wc", distance_m: expect.any(Number), distinct: true }]);
    expect(pairs.filter((pair) => !pair.distinct)).toHaveLength(0);
  });
});

describe("bandOnSheets", () => {
  it("shows the band on each sheet, in shares of its page", () => {
    const { reference, other } = bandOnSheets([33, 3, 43, 31], 28, -1, PAGE, PAGE);
    expect(reference?.[0]).toBeCloseTo(0.33, 3);
    expect(reference?.[2]).toBeCloseTo(0.43, 3);
    expect(other?.[0]).toBeCloseTo(0.05, 3);
    expect(other?.[1]).toBeCloseTo(4 / 42.5, 3);
  });
});

describe("bandState", () => {
  const registered = { status: "registered" as const, dx: 28, dy: -1, residual_m: 0.002, lines: 40, band: [33, 3, 43, 31] as [number, number, number, number] };
  const proposed = { ...registered, status: "proposed" as const };
  const word = (decision: "confirmed" | "rejected", dx = 28, exact = true) => ({ decision, dx, dy: -1, exact });

  it("counts an unambiguous band once at once, and a proposed one only once confirmed", () => {
    expect(bandState(registered, null)).toBe("automatic");
    expect(bandState(proposed, null)).toBe("to_confirm");
    expect(bandState(proposed, word("confirmed", 28.01))).toBe("confirmed");
    expect(bandCounts("automatic") && bandCounts("confirmed")).toBe(true);
    expect(bandCounts("to_confirm")).toBe(false);
  });

  it("only proposes a registered band whose sheets are not known to be two zones of one building", () => {
    expect(bandState(registered, null, { ambiguous: true })).toBe("to_confirm");
    expect(bandState(registered, word("confirmed"), { ambiguous: true })).toBe("confirmed");
  });

  it("never counts a refused band once, whatever translation or copy the refusal was given for", () => {
    expect(bandState(registered, word("rejected"))).toBe("rejected");
    expect(bandCounts("rejected")).toBe(false);
    // The sheets were read again (another translation) or replaced (another digest): the refusal still holds the count.
    expect(bandState(registered, word("rejected", 30))).toBe("to_confirm_again");
    expect(bandState(registered, word("rejected", 28, false))).toBe("to_confirm_again");
    expect(bandCounts("to_confirm_again")).toBe(false);
  });

  it("asks again when the sheets changed since the confirmation", () => {
    expect(bandState(proposed, word("confirmed", 30))).toBe("to_confirm_again");
    expect(bandState(proposed, word("confirmed", 28, false))).toBe("to_confirm_again");
    expect(bandState({ status: "unregistered", reason: "no_candidate" }, null)).toBe("none");
  });
});

describe("levelDuplicates", () => {
  it("deducts an object drawn on three sheets twice, never three times, nearest pairs first", () => {
    const counted = levelDuplicates([
      { reference: "z1", other: "z2", distance_m: 0.05 },
      { reference: "z2", other: "z3", distance_m: 0.1 },
      { reference: "z1", other: "z3", distance_m: 0.12 },
    ]);
    expect([...counted].sort()).toEqual([bandPairKey("z1", "z2"), bandPairKey("z2", "z3")].sort());
  });

  it("deducts a mark at most once across two bands", () => {
    const counted = levelDuplicates([{ reference: "z1", other: "z2", distance_m: 0.05 }, { reference: "z1", other: "z2-bis", distance_m: 0.2 }]);
    // z1 is one object with z2; z2-bis is another mark of the same object only through z1: still one more sheet drawing it.
    expect(counted.size).toBe(2);
  });
});

describe("words", () => {
  it("names the sheets by their zones and says what is to count once, never a total already deducted", () => {
    const label = bandSheetsLabel({ zone: "Z2", name: "R+1 Z2" }, { zone: "Z1", name: "R+1 Z1" });
    expect(label).toBe("Z1/Z2");
    expect(bandDuplicatesSentence(2, label)).toBe("dont 2 à compter une fois sur la bande commune Z1/Z2 : 2 à déduire");
    expect(bandDuplicatesSentence(0, label)).toBeNull();
    expect(bandSheetsLabel({ zone: "Z1", name: "A" }, { zone: "Z1", name: "B" })).toBe("A / B");
  });
});

describe("anchorsReadable", () => {
  it("reads the anchors of a page laid on a background image that keeps its text layer, never of a scan", () => {
    expect(anchorsReadable("raster", { texts: [{ str: "Bureau 12" }] as never })).toBe(true);
    expect(anchorsReadable("raster", { texts: [{ str: "  " }] as never })).toBe(false);
    expect(anchorsReadable("colours", { texts: [] })).toBe(true);
  });
});
