import { describe, expect, it } from "vitest";
import { observeSiteCatalogue } from "../../e2e/army/local/site-cost-catalogue";

const yesterday = "2026-12-13";
const today = "2026-12-14";
const first = {
  tables: { offers: [1000, 1200], suppliers: ["A", "B"], validations: 0 },
  proposal: { as_of: yesterday, fingerprint: "a".repeat(32), current_price_cents: 1000 },
};
const next = { ...first, proposal: { ...first.proposal, as_of: today, fingerprint: "b".repeat(32) } };

describe("SC54101 catalogue comparison across midnight UTC", () => {
  it("accepts only a confirmed date change, including across a read, and retains the actual evidence", async () => {
    let day = yesterday;
    const readings = [first, next, next, next];
    const observe = observeSiteCatalogue(async () => {
      const result = readings.shift()!;
      day = result.proposal.as_of;
      return structuredClone(result);
    }, () => day);
    expect(await observe()).toEqual(first);
    expect(await observe()).toEqual(next);
    expect(await observe()).toEqual(next);
    expect(readings).toHaveLength(0);
  });

  it.each([
    ["changed offer", { ...next, tables: { ...first.tables, offers: [900, 1200] } }],
    ["changed reference", { ...next, proposal: { ...next.proposal, current_price_cents: 900 } }],
    ["unchanged digest", { ...next, proposal: { ...next.proposal, fingerprint: first.proposal.fingerprint } }],
    ["malformed digest", { ...next, proposal: { ...next.proposal, fingerprint: "bad" } }],
    ["stale date", first],
    ["unrelated date", { ...next, proposal: { ...next.proposal, as_of: "2026-12-15" } }],
  ] as const)("rejects %s on the new day", async (_, changed) => {
    let day = yesterday;
    const observe = observeSiteCatalogue(async () => day === today ? changed : first, () => day);
    await observe();
    day = today;
    await expect(observe()).rejects.toThrow();
  });

  it("rejects a changed same-day digest, including on the confirmation read", async () => {
    const different = { ...next, proposal: { ...next.proposal, fingerprint: "c".repeat(32) } };
    for (const sequence of [[next, different], [first, next, different], [first, next, next, different]]) {
      let day = sequence[0].proposal.as_of;
      const observe = observeSiteCatalogue(async () => sequence.shift()!, () => day);
      await observe();
      day = today;
      if (sequence.length === 3) await observe();
      await expect(observe()).rejects.toThrow();
    }
  });
});
