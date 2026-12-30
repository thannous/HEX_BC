import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SHEET_LOOK_FAILURES, SHEET_LOOK_REFUSALS, sheetLookRefusal, sheetLookRequestSchema } from "./contracts";

const SQL = readFileSync("supabase/migrations/20261224155000_takeoff_sheet_looks.sql", "utf8");
const codes = (pattern: RegExp) => new Set([...SQL.matchAll(pattern)].map(([, code]) => code));

describe("what is said to the person", () => {
  it("has a sentence for each refusal and each end the database decides", () => {
    const raised = codes(/raise exception '(TAKEOFF_LOOKS_\w+)'/g), ends = codes(/then '([A-Z_]+)'/g);
    expect([raised.size, ends.size]).toEqual([7, 7]);
    expect([...raised].filter((code) => sheetLookRefusal(code) !== code)).toEqual([]);
    expect([...ends].filter((code) => !Object.hasOwn(SHEET_LOOK_FAILURES, code))).toEqual([]);
  });

  it("does not say that Claude refused a key it may never have received", () => {
    expect(SHEET_LOOK_FAILURES.KEY).not.toMatch(/Claude a refusé/);
  });

  it("takes no other error for one of its own", () => {
    for (const message of ["TypeError: fetch failed", "constructor", "", null, undefined]) expect(sheetLookRefusal(message)).toBeNull();
    expect(sheetLookRefusal(" TAKEOFF_LOOKS_RUNNING\n")).toBe("TAKEOFF_LOOKS_RUNNING");
    expect(new Set(Object.values(SHEET_LOOK_REFUSALS)).size).toBe(Object.keys(SHEET_LOOK_REFUSALS).length);
  });
});

describe("what may be asked", () => {
  const id = "11111111-1111-4111-8111-111111111111", at = { planFileId: id, page: 1 };
  const launch = { action: "launch", ...at, intentKey: id, expectedConnectionId: id, ceilingEuroCents: 80, lastCardId: id };
  const accepts = (value: unknown) => sheetLookRequestSchema.safeParse(value).success;

  it("is the price of three sheets at most, or the card of one", () => {
    expect([1, 3].map((count) => accepts({ action: "preview", sheets: Array(count).fill(at) }))).toEqual([true, true]);
    expect([accepts(launch), accepts({ ...launch, lastCardId: null })]).toEqual([true, true]);
    for (const wrong of [{ action: "preview", sheets: [] }, { action: "preview", sheets: Array(4).fill(at) }, { action: "preview", sheets: [{ ...at, page: 0 }] }, { ...launch, page: 1.5 },
      { ...launch, ceilingEuroCents: 0 }, { ...launch, ceilingEuroCents: 1e15 }, { ...launch, expectedConnectionId: null }, { ...launch, lastCardId: undefined }, { ...launch, lastCardId: true }, { ...launch, force: true }, { ...launch, action: "resend" }]) {
      expect(accepts(wrong), JSON.stringify(wrong)).toBe(false);
    }
  });
});
