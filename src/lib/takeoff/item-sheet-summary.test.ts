import { describe, expect, it } from "vitest";

import { describeSheetAlternatives, describeSheetCounted, itemSheetSummary } from "./item-sheet-summary";
import { fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading, FIXTURE_MEMBER } from "./item-table.test-fixtures";
import type { ItemObservationView } from "./item-table";

// Fictional postes of a fictional affaire.
const proof = (id: string, role: ItemObservationView["role"], quantity: number, page: number,
  row: ItemObservationView["row"] = role === "contribution" ? { quantity, unit: "m", isVerified: false, isExcluded: false } : null): ItemObservationView =>
  ({ observationId: id, role, quantity, unit: "m", page, evidence: null, confidence: 0.9, method: "vector_length",
    takeoffItemId: role === "contribution" ? "44444444-4444-4444-8444-444444444444" : null, row });

function lineOf(...readings: Parameters<typeof fixtureReading>[]) {
  return fixtureItemTable({ items: [fixturePoste(1, "Calorifuge EF", { expectedUnit: "m", referenceQuantity: 10, origin: "dpgf" })],
    readings: readings.map((reading) => fixtureReading(...reading)), listOrigin: "dpgf" }).page.lines[0];
}

describe("the sheet of a poste", () => {
  it("counts the proof and shows the variant of the same pipe beside it, never their sum (TI-854)", () => {
    const answer = fixtureAnswer("measured", 9, { quantity: { quantity: 9, unit: "m" },
      observations: [proof("p1", "contribution", 9, 2), proof("p2", "alternative", 9, 2)] });
    const line = lineOf([1, "plan-rdc", answer]);
    const sheet = itemSheetSummary(line, answer.answerId, 2)!;
    expect(sheet.counted).toEqual([{ quantity: 9, unit: "m" }]);
    expect(sheet.alternatives).toEqual([{ quantity: 9, unit: "m" }]);
    expect(describeSheetCounted(sheet)).toBe("9 m · à décider");
    expect(describeSheetAlternatives(sheet)).toBe("9 m");
    // The affaire observes the counted proof alone.
    expect(line.observed).toEqual({ quantity: 9, unit: "m", partial: false });
  });

  it("shows a sheet's part of the affaire's total, apart from it", () => {
    const first = fixtureAnswer("measured", 14, { quantity: { quantity: 14, unit: "m" }, observations: [proof("a1", "contribution", 14, 1)] });
    const second = fixtureAnswer("measured", 4, { quantity: { quantity: 4, unit: "m" },
      // An acceptance holds on verified rows only (the table's own rule).
      observations: [proof("b1", "contribution", 2.5, 3, { quantity: 2.5, unit: "m", isVerified: true, isExcluded: false }),
        proof("b2", "contribution", 1.5, 3, { quantity: 1.5, unit: "m", isVerified: true, isExcluded: false }), proof("b3", "contribution", 7, 4,
        { quantity: 7, unit: "m", isVerified: true, isExcluded: true })] });
    const line = lineOf([1, "plan-rdc", first], [1, "plan-r1", second, { kind: "accepted", revision: 1, actorId: FIXTURE_MEMBER, at: "2026-11-22T09:00:00.000Z" }]);
    expect(line.observed?.quantity).toBe(18);
    expect(describeSheetCounted(itemSheetSummary(line, second.answerId, 3)!)).toBe("4 m · acceptée");
    // A proof a member excluded since counts no more; a page the answer did not read holds nothing.
    expect(describeSheetCounted(itemSheetSummary(line, second.answerId, 4)!)).toBe("Acceptée");
    expect(describeSheetCounted(itemSheetSummary(line, first.answerId, 1)!)).toBe("14 m · à décider");
    expect(itemSheetSummary(line, "00000000-0000-4000-b000-999999999999", 1)).toBeNull();
  });

  it("counts a proof a member corrected as it now is, never as first read", () => {
    const answer = fixtureAnswer("measured", 9, { quantity: { quantity: 9, unit: "m" },
      observations: [proof("c1", "contribution", 9, 2, { quantity: 6, unit: "m", isVerified: true, isExcluded: false })] });
    const line = lineOf([1, "plan-rdc", answer, { kind: "accepted", revision: 1, actorId: FIXTURE_MEMBER, at: "2026-11-22T09:00:00.000Z" }]);
    expect(describeSheetCounted(itemSheetSummary(line, answer.answerId, 2)!)).toBe("6 m · acceptée");
  });

  it("says an uncertain answer's value as a proposal, never as a measure", () => {
    const answer = fixtureAnswer("uncertain", null, { candidate: { quantity: 4, unit: "u" } });
    const sheet = itemSheetSummary(lineOf([1, "plan-rdc", answer]), answer.answerId, 1)!;
    expect(sheet.counted).toEqual([]);
    expect(describeSheetCounted(sheet)).toBe("4 u en proposition · à décider");
    expect(describeSheetAlternatives(sheet)).toBeNull();
  });
});
