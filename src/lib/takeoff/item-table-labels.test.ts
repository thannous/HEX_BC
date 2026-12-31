import { describe, expect, it } from "vitest";

import { describeDpgfGap, describeDpgfGapBetween, describeItemRetainedGap, itemGapToVerify } from "./item-table-labels";

// N60: the per-poste review said one gap three ways (« Écart DPGF +12 % », « 12 u de plus (+12 %) », « (+12 u, +12 %) »).
describe("the gap to the DPGF in words", () => {
  it("says the quantity first, its direction, then its share", () => {
    expect(describeDpgfGap(13.7, "ml", 100)).toBe("13,7 ml de plus, soit +100 %");
    expect(describeDpgfGap(-4, "u", -50)).toBe("4 u de moins, soit -50 %");
    expect(describeDpgfGap(2, "u", null)).toBe("2 u de plus");
    expect(describeDpgfGap(0, "u", 0)).toBe("Aucun écart");
  });

  it("computes the gap of a quantity to its reference at the precision shown", () => {
    expect(describeDpgfGapBetween(112.1, 100, "m")).toBe("12,1 m de plus, soit +12,1 %");
    expect(describeDpgfGapBetween(4, 0, "u")).toBe("4 u de plus");
    expect(describeDpgfGapBetween(3, 3, "u")).toBe("Aucun écart");
  });

  it("says the gap of the quantity to retain in the same words, and no figure between two units", () => {
    expect(describeItemRetainedGap({ quantity: 6, unit: "ml", percent: 20, requiresReview: true }, "ml")).toBe("6 ml de plus, soit +20 %");
    expect(describeItemRetainedGap({ quantity: 6, unit: "u", percent: 20, requiresReview: true }, "m2")).toBeNull();
  });
});

describe("itemGapToVerify", () => {
  const gap = { quantity: 12, unit: "u", percent: 12, requiresReview: true };
  it("asks to verify a gap above 1 % only while the poste waits for a decision", () => {
    expect(itemGapToVerify({ decision: "pending", gap })).toBe(true);
    expect(itemGapToVerify({ decision: "accepted", gap })).toBe(false);
    expect(itemGapToVerify({ decision: "entered", gap })).toBe(false);
    expect(itemGapToVerify({ decision: "pending", gap: { ...gap, requiresReview: false } })).toBe(false);
    expect(itemGapToVerify({ decision: "pending", gap: null })).toBe(false);
  });
});
