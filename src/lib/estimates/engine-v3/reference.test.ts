import { describe, expect, it } from "vitest";

import calculationReference from "@/test/fixtures/engine-v3-calculation.json";
import documentReference from "@/test/fixtures/engine-v3-documents.json";
import {
  buildCalculationReference, compareCalculationReference, type CalculationReference,
} from "../../../../scripts/engine-v3/calculation-reference";
import { V3_FAMILIES } from "../../../../scripts/engine-v3/document-fingerprints-corpus";
import { compareFingerprints } from "../../../../scripts/engine-v3/document-fingerprints-format";
import { computeDocumentReference } from "../../../../scripts/engine-v3/document-reference";

// The amounts engine 3 gave when these references were recorded. A red test names the estimate or the family, and the
// amount: explain the move first. Only a decided change of rule is recorded again (scripts/engine-v3/reference.ts).
const recordedCalculation = calculationReference as unknown as CalculationReference;
const recordedDocuments = documentReference as Record<string, unknown>;

describe("engine 3 reference", () => {
  const computed = buildCalculationReference();

  it("gives the recorded amounts on the 300 seeded estimates", () => {
    expect(Object.keys(recordedCalculation.estimates)).toHaveLength(300);
    expect(compareCalculationReference(recordedCalculation, computed)).toEqual([]);
  });

  it("names the estimate, the amount and the line when one of them moves", () => {
    const moved = structuredClone(computed);
    const estimate = moved.estimates["estimate 7"];
    if ("refused" in estimate) throw new Error("estimate 7 must be computed");
    const total = Number(estimate.totals.total_ht_cents);
    estimate.totals.total_ht_cents = total + 1;
    estimate.amounts.line_total_ht_cents = "changed!";
    estimate.lines = `${estimate.lines.slice(0, 8)}zzzz${estimate.lines.slice(12)}`;
    expect(compareCalculationReference(computed, moved)).toEqual([
      `estimate 7: total_ht_cents ${total} -> ${total + 1}; line_total_ht_cents on line 3`,
    ]);
  });

  it("names the line whose id or place moves, and the estimate on which the engine breaks", () => {
    const moved = structuredClone(computed);
    const estimate = moved.estimates["estimate 7"];
    if ("refused" in estimate) throw new Error("estimate 7 must be computed");
    estimate.lines = `${estimate.lines.slice(0, 8)}zzzz${estimate.lines.slice(12)}`;
    moved.estimates["estimate 9"] = { refused: "engine exception: broken" };
    expect(compareCalculationReference(computed, moved)).toEqual([
      "estimate 7: id or order on line 3", "estimate 9: computed -> refused (engine exception: broken)",
    ]);
  });

  it.each(V3_FAMILIES.map((family) => [family.key, family] as const))("%s: documents and exports carry the recorded figures", async (key, family) => {
    const after = await computeDocumentReference(family);
    const { grossHtCents, discount, commercialRoundingCents, netHtCents, taxByRate, taxCents, payableTtcCents } =
      after.totals as { discount: { appliedCents: number } } & Record<string, unknown>;
    // Worked out by hand in the corpus: the reference below cannot record a wrong footer unnoticed.
    expect.soft({ grossHtCents, discountCents: discount.appliedCents, commercialRoundingCents, netHtCents, taxByRate, taxCents, payableTtcCents })
      .toEqual(family.expected);
    expect(compareFingerprints(recordedDocuments[key], after)
      .map((move) => `${move.path.replace("$", key)}: ${JSON.stringify(move.before)} -> ${JSON.stringify(move.after)}`)).toEqual([]);
  });
});
