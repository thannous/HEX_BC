import { describe, expect, it } from "vitest";

import { CONFIDENCE_DOUBT_LABELS, RETAINED_DOUBTS } from "@/lib/takeoff/confidence-doubts";
import { financialReviewRecommended, isQuantityWarning, lineConfidence, quantityConfidence } from "@/lib/takeoff/quantity-review-policy";

describe("TI-681 quantity review policy", () => {
  it.each([
    [49_999, 5_000_000, false], [50_000, 5_000_000, true],
    [99_999, 20_000_000, false], [100_000, 20_000_000, true],
    [60_000, 5_000_000, true], [0, 5_000_000, false],
  ])("recommends the first financial threshold, including equality (%s / %s)", (post, lot, expected) => {
    expect(financialReviewRecommended(post, lot)).toBe(expected);
  });

  it("keeps an unavailable amount unknown, while a known 1000 EUR post always qualifies", () => {
    expect(financialReviewRecommended(null, 5_000_000)).toBeNull();
    expect(financialReviewRecommended(60_000, null)).toBeNull();
    expect(financialReviewRecommended(100_000, null)).toBe(true);
  });

  it("reports explained confidence without claiming measured reliability", () => {
    expect(quantityConfidence(0.95, [])).toBe("high");
    expect(quantityConfidence(0.6, [])).toBe("medium");
    expect(quantityConfidence(null, [])).toBe("low");
    expect(quantityConfidence(0.95, ["Texte illisible"])).toBe("low");
    expect(quantityConfidence(0.95, ["Écart entre deux lectures"])).toBe("medium");
  });

  it("separates quantity uncertainty from technical protections and unknown rules", () => {
    expect(isQuantityWarning("ZONE_OVERLAP_DUPLICATE")).toBe(true);
    expect(isQuantityWarning("ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN")).toBe(true);
    expect(isQuantityWarning("NON_OBSERVABLE_TO_ENTER")).toBe(true);
    expect(isQuantityWarning("DN_NETWORK_MATERIAL_BLOCKED")).toBe(false);
    expect(isQuantityWarning("DN_NETWORK_GAS_PE_REQUIRES_JUSTIFICATION")).toBe(false);
    expect(isQuantityWarning("UNKNOWN_FUTURE_RULE")).toBe(false);
  });

  describe("TI-749 the confidence of a line, as every screen shows it", () => {
    const vector = { group_id: "g-1" };
    const rule = (status: "pass" | "fail", reason: string) => ({ status, reason });

    it("puts a vector line with a retained doubt at medium, never low, and lists its doubt", () => {
      for (const code of RETAINED_DOUBTS) {
        expect(lineConfidence({ confidence: 0.5, metadata: { vector, confidence: { rule_version: 1, doubts: [code] } } }), code)
          .toEqual({ level: "medium", reasons: [CONFIDENCE_DOUBT_LABELS[code]] });
      }
    });

    it("puts a vector line read before the rule at medium, with the reason to read it again", () => {
      expect(lineConfidence({ confidence: 0.9, metadata: { vector } }))
        .toEqual({ level: "medium", reasons: [CONFIDENCE_DOUBT_LABELS.RULE_NOT_APPLIED] });
    });

    it("keeps a line at 0.9 without any reason high", () => {
      expect(lineConfidence({ confidence: 0.9, metadata: { vector, confidence: { rule_version: 1, doubts: ["SCALE_NOT_CHECKED"] } } }))
        .toEqual({ level: "high", reasons: [] });
    });

    it("reads a model line on its failed rules alone, as before", () => {
      expect(lineConfidence({ confidence: 0.95, metadata: { category: "réseau" }, rule_results: [rule("pass", "Échelle vérifiée"), rule("fail", "Texte illisible")] }))
        .toEqual({ level: "low", reasons: ["Texte illisible"] });
      expect(lineConfidence({ confidence: 0.95, rule_results: null })).toEqual({ level: "high", reasons: [] });
    });

    it("gives the failed rules first, then the doubts, each once", () => {
      const doubt = CONFIDENCE_DOUBT_LABELS.DN_NOT_READ;
      expect(lineConfidence({ confidence: 0.5, rule_results: [rule("fail", "Réseau non lu"), rule("fail", doubt)],
        metadata: { vector, confidence: { rule_version: 1, doubts: ["MATERIAL_NOT_READ", "DN_NOT_READ"] } } }).reasons)
        .toEqual(["Réseau non lu", doubt, CONFIDENCE_DOUBT_LABELS.MATERIAL_NOT_READ]);
    });
  });
});
