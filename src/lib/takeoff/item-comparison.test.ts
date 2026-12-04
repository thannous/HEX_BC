import { describe, expect, it } from "vitest";

import { describeItemGap, describeItemGapPercent, describeItemReference, itemComparison, itemListOriginOf } from "./item-comparison";

type Line = Parameters<typeof itemComparison>[0];

const full = { expected: 1, answered: 1, inFlight: 0, ended: 0 };
const pvc = (overrides: Partial<Line> = {}): Line => ({
  state: "measured", observed: { quantity: 20, unit: "m", partial: false }, coverage: full,
  reference: { quantity: 10, dpgfReference: "C6.1" }, expectedUnit: "m", origin: "dpgf", ...overrides,
});
const affaire = { wholeAffaire: true, listOrigin: "dpgf" as const };

describe("itemComparison", () => {
  it("gives the reading minus the DPGF, in quantity first and in percent after", () => {
    const comparison = itemComparison(pvc(), affaire);
    expect(comparison.gap).toEqual({ quantity: 10, unit: "m", percent: 100, requiresReview: true });
    expect(describeItemGap(comparison.gap!)).toBe("10 m de plus");
    expect(describeItemGapPercent(comparison.gap!)).toBe("+100 %");
    const less = itemComparison(pvc({ observed: { quantity: 80, unit: "m", partial: false }, reference: { quantity: 100, dpgfReference: null } }), affaire);
    expect(describeItemGap(less.gap!)).toBe("20 m de moins");
    expect(describeItemGapPercent(less.gap!)).toBe("-20 %");
  });

  it("compares nothing between units that measure differently, or when one is missing", () => {
    expect(itemComparison(pvc({ expectedUnit: "m²" }), affaire).gap).toBeNull();
    expect(itemComparison(pvc({ expectedUnit: null }), affaire).gap).toBeNull();
    expect(itemComparison(pvc({ expectedUnit: "ml" }), affaire).gap?.quantity).toBe(10);
  });

  it("compares nothing on a partial coverage, an uncertain reading or a single plan's perimeter", () => {
    expect(itemComparison(pvc({ coverage: { expected: 2, answered: 1, inFlight: 1, ended: 0 } }), affaire).gap).toBeNull();
    expect(itemComparison(pvc({ observed: { quantity: 20, unit: "m", partial: true } }), affaire).gap).toBeNull();
    expect(itemComparison(pvc(), { ...affaire, wholeAffaire: false }).gap).toBeNull();
    const uncertain = itemComparison(pvc({ state: "uncertain" }), affaire);
    expect(uncertain).toMatchObject({ measured: { kind: "to_verify" }, gap: null });
  });

  it("says why the DPGF has no quantity: missing on its own row, absent from a DPGF list, nothing for a template", () => {
    expect(describeItemReference(itemComparison(pvc({ reference: null }), affaire).reference)).toBe("Quantité DPGF non renseignée");
    expect(describeItemReference(itemComparison(pvc({ reference: null, origin: "manual" }), affaire).reference)).toBe("Poste absent de la DPGF");
    expect(itemComparison(pvc({ reference: null, origin: "template" }), { wholeAffaire: true, listOrigin: "template" }).reference)
      .toEqual({ kind: "none" });
    expect(itemComparison(pvc({ reference: null, origin: "template" }), { wholeAffaire: true }).reference).toEqual({ kind: "none" });
  });

  it("reads the list's origin from its revision's recorded sources", () => {
    expect([{ kind: "dpgf", importId: "x" }, { kind: "template" }, { kind: "dossier" }, { kind: "pending" }, null, []]
      .map(itemListOriginOf)).toEqual(["dpgf", "template", "dossier", "other", "other", "other"]);
  });
});
