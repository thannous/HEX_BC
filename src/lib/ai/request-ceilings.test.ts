import { describe, expect, it } from "vitest";

import {
  aiCeiling, aiCeilingsSchema, DEFAULT_AI_CEILINGS, formatAiCeiling,
  MAX_CEILING_CENTS, parseCeilingCents, usdCentsForEuros, type AiCeilingKind,
} from "./request-ceilings";

describe("personal ceilings in EUR", () => {
  it("uses €5 for every new or legacy profile and rounds each call down before adding them", () => {
    const kinds: AiCeilingKind[] = ["shortQuestion", "generationOrDocument", "assistantMessage", "documentBatch", "takeoff", "lab"];
    for (const kind of kinds) {
      expect(DEFAULT_AI_CEILINGS[kind]).toBe(500);
      expect(aiCeiling(kind)).toBe(5_410_000_000);
      expect(formatAiCeiling(aiCeiling(kind))).toBe("5,00 € (5,41 $ US)");
    }
    const custom = { ceilings: { ...DEFAULT_AI_CEILINGS, shortQuestion: 250 } };
    expect(aiCeiling("assistantMessage", custom)).toBe(5_410_000_000);
    expect(formatAiCeiling(aiCeiling("shortQuestion", custom), 2)).toBe("5,00 € (5,40 $ US)");
    expect(usdCentsForEuros(1)).toBe(1);
    expect(usdCentsForEuros(93)).toBe(100);
    expect(Number.isSafeInteger(aiCeiling("lab", { ceilings: { ...DEFAULT_AI_CEILINGS, lab: MAX_CEILING_CENTS } }))).toBe(true);
  });

  it("parses cents without floating point or silent rounding and rejects unsafe amounts", () => {
    expect(parseCeilingCents(" 5,01 ")).toBe(501);
    expect(parseCeilingCents("2.5")).toBe(250);
    expect(parseCeilingCents("5")).toBe(500);
    for (const text of ["", "0", "0,00", "-1", "1.001", "0,009", "1e2", "9999999", "5 €"]) {
      expect(parseCeilingCents(text)).toBeNull();
    }
    for (const lab of [0, -1, 0.9, "5", Infinity, MAX_CEILING_CENTS + 1]) {
      expect(aiCeilingsSchema.safeParse({ ...DEFAULT_AI_CEILINGS, lab }).success).toBe(false);
    }
  });
});
