import { describe, expect, it } from "vitest";
import { checkDurationMs, checkResult, checkSubject, currentItemCheck, singleControlPrompt, unconfirmedCharge } from "./item-recheck";

const doc = { plan_file_id: "zone-1" };
const measured = { designation: "Siphon de sol", unit: "u", quantity: 173, source_page: 1,
  metadata: { source_document: doc, interrupted_control: "Repère caché" } };
const running = { state: "running", started: 100, source: "key", model: "fixture",
  actor: "00000000-0000-4000-8000-000000000001", attempt: "00000000-0000-4000-8000-000000000002",
  subject: checkSubject(measured) };
const item = { ...measured, metadata: { ...measured.metadata, item_check: running } };

describe("Independent control of one suspended item", () => {
  it("only identifies the target, without the prior amount, reason or result", () => {
    const prompt = singleControlPrompt(item, "Plan R+8");
    expect(prompt).toContain("Siphon de sol");
    expect(prompt).not.toMatch(/173|Repère caché|zone-1|running/);
  });
  it("never treats a different unit, amount or missing evidence of a quantity as a match", () => {
    const read = (measure: null | { quantity: number; unit: string }) =>
      checkResult(measured, { measure, evidence: "Sur la feuille" }).state;
    expect(read({ quantity: 173, unit: "u" })).toBe("matched");
    expect(read({ quantity: 173, unit: "ml" })).toBe("different");
    expect(read({ quantity: 1, unit: "u" })).toBe("different");
    expect(read(null)).toBe("uncertain");
  });
  it("expires without an update and warns about uncertain billing", () => {
    expect(currentItemCheck(item, 99 + checkDurationMs)).toEqual(running);
    expect(currentItemCheck(item, 100 + checkDurationMs)).toMatchObject({ state: "failed", evidence: unconfirmedCharge });
  });
  it("discards a verdict on a different document, page, designation, unit or measurement", () => {
    for (const change of [{ quantity: 2 }, { designation: "Autre" }, { unit: "m" }, { source_page: 2 },
      { metadata: { ...item.metadata, source_document: { plan_file_id: "zone-2" } } }]) {
      expect(currentItemCheck({ ...item, ...change })).toBeNull();
    }
  });
});
