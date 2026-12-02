import { describe, expect, it } from "vitest";

import {
  CONFIDENCE_DOUBT_CODES, CONFIDENCE_DOUBT_LABELS, confidenceMetadata, confidenceReasons, readConfidenceDoubts,
} from "@/lib/takeoff/confidence-doubts";
import { quantityConfidence } from "@/lib/takeoff/quantity-review-policy";

// Reading back the doubts a vector line records (TI-749), as the review will. Ways it could mislead the user:
// - a line whose metadata holds no readable `confidence` (absent, without version, doubts not a list) is read as one
//   with no doubt, at high confidence;
// - a code of a later version breaks the reading instead of being left out;
// - the reasons of a line list the doubts the rule does not retain, or none for a vector line read before the rule;
// - a reason reads to the review as an unreadable quantity (« illisible »), which makes it « faible ».

describe("the doubts a line records", () => {
  it("reads back what the worker writes, unknown codes left out", () => {
    const metadata = { vector: { kind: "network" }, confidence: confidenceMetadata(["DN_FROM_NEIGHBOUR_ONLY", "PARALLEL_TWIN_RUNS"]) };
    expect(readConfidenceDoubts(metadata)).toEqual({ rule_version: 1, doubts: ["DN_FROM_NEIGHBOUR_ONLY", "PARALLEL_TWIN_RUNS"] });
    expect(readConfidenceDoubts({ confidence: { rule_version: 2, doubts: ["LENGTH_IN_FRAGMENTS", "A_LATER_DOUBT"] } }))
      .toEqual({ rule_version: 2, doubts: ["LENGTH_IN_FRAGMENTS"] });
  });

  it("reads nothing from metadata without a confidence it can read", () => {
    for (const metadata of [null, "x", {}, { confidence: null }, { confidence: { doubts: [] } }, { confidence: { rule_version: 1.5, doubts: [] } },
      { confidence: { rule_version: 1, doubts: "DN_NOT_READ" } }, { confidence: [] }]) {
      expect(readConfidenceDoubts(metadata), JSON.stringify(metadata)).toBeNull();
    }
  });

  it("gives as reasons the labels of the retained doubts only", () => {
    const metadata = { vector: {}, confidence: confidenceMetadata(["DN_FROM_NEIGHBOUR_ONLY", "NETWORK_PARTLY_UNSIZED", "DASHED_STROKE"]) };
    expect(confidenceReasons(metadata)).toEqual([CONFIDENCE_DOUBT_LABELS.NETWORK_PARTLY_UNSIZED]);
    expect(confidenceReasons({ vector: {}, confidence: confidenceMetadata([]) })).toEqual([]);
  });

  it("says a vector line written before the rule must be read again, and gives no reason to any other line", () => {
    const before = ["Lecture antérieure à la règle de confiance : relisez le plan pour établir son niveau."];
    expect(confidenceReasons({ vector: { schema_version: 1, kind: "network" } })).toEqual(before);
    expect(confidenceReasons({ vector: { kind: "network" }, confidence: { rule_version: "1" } })).toEqual(before);
    // A room surface has no doubt in version 1: read again it would stay as it is, so it is never asked to be.
    expect(confidenceReasons({ vector: { schema_version: 1, kind: "surface" } })).toEqual([]);
    expect(confidenceReasons({ vector: { schema_version: 1, kind: "insulation" } })).toEqual(before);
    expect(confidenceReasons({ category: "réseau" })).toEqual([]);
    expect(confidenceReasons(null)).toEqual([]);
  });

  it("never words a doubt so that the review takes the quantity for unreadable", () => {
    for (const code of [...CONFIDENCE_DOUBT_CODES, "RULE_NOT_APPLIED" as const]) {
      expect(quantityConfidence(0.9, [CONFIDENCE_DOUBT_LABELS[code]]), code).toBe("medium");
    }
  });
});
