import { describe, expect, it } from "vitest";

import {
  describeItemGap, describeItemGapFigure, describeItemGapPercent, describeItemGapUnavailable, describeItemReference, hasItemGapToExamine, itemComparison, itemListOriginOf, itemProofObservation, itemProofPage,
} from "./item-comparison";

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
    expect(comparison.gap).toEqual({ quantity: 10, unit: "m", percent: 100 });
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

  it("compares the units the units referential codes alike, and only those", () => {
    // « mètre », « mètres linéaires » and « lm » are « m » in the referential: one gap.
    for (const unit of ["mètre", "mètres linéaires", "lm"]) expect(itemComparison(pvc({ expectedUnit: unit }), affaire).gap?.quantity).toBe(10);
    // A set or a lot is never a count: twelve units against one set is no « 11 u de plus ».
    const counted = (expectedUnit: string) => pvc({ observed: { quantity: 12, unit: "u", partial: false }, reference: { quantity: 1, dpgfReference: null }, expectedUnit });
    expect(itemComparison(counted("ens"), affaire).gap).toBeNull();
    expect(itemComparison(counted("lot"), affaire).gap).toBeNull();
    expect(itemComparison(counted("pce"), affaire).gap?.quantity).toBe(11);
  });

  it("says no gap below the precision shown, and never throws on a negative reading", () => {
    const tiny = itemComparison(pvc({ observed: { quantity: 10, unit: "m", partial: false }, reference: { quantity: 10.0004, dpgfReference: null } }), affaire);
    expect(describeItemGap(tiny.gap!)).toBe("Aucun écart");
    expect(describeItemGapPercent(tiny.gap!)).toBeNull();
    expect(hasItemGapToExamine({ gap: null }, tiny)).toBe(false);
    expect(hasItemGapToExamine({ gap: { quantity: 0.0004, unit: "m", percent: 0, requiresReview: false } }, tiny)).toBe(false);
    // Corrected to 10,05 m: under the 1 % the guard reads, so nothing on screen says it and nothing invites to examine it.
    expect(hasItemGapToExamine({ gap: { quantity: 0.05, unit: "m", percent: 0.5, requiresReview: false } }, tiny)).toBe(false);
    expect(hasItemGapToExamine({ gap: { quantity: 10, unit: "m", percent: 100, requiresReview: true } }, tiny)).toBe(true);
    expect(itemComparison(pvc({ observed: { quantity: -1, unit: "m", partial: false } }), affaire).gap).toBeNull();
  });

  it("compares nothing on a partial coverage, an uncertain reading or a single plan's perimeter", () => {
    expect(itemComparison(pvc({ coverage: { expected: 2, answered: 1, inFlight: 1, ended: 0 } }), affaire).gap).toBeNull();
    expect(itemComparison(pvc({ observed: { quantity: 20, unit: "m", partial: true } }), affaire).gap).toBeNull();
    expect(itemComparison(pvc(), { ...affaire, wholeAffaire: false }).gap).toBeNull();
    const uncertain = itemComparison(pvc({ state: "uncertain" }), affaire);
    expect(uncertain).toMatchObject({ measured: { kind: "to_verify" }, gap: null });
  });

  // TI-854: 10 m planned, 9 m measured, the same figure wherever the post is shown; and a reason wherever there is none.
  it("says the witness gap whole, and why a post has none: never « no gap » for « no comparison »", () => {
    const witness = itemComparison(pvc({ observed: { quantity: 9, unit: "m", partial: false } }), affaire);
    expect(witness.unavailable).toBeNull();
    expect(describeItemGapFigure(witness.gap!)).toBe("1 m de moins, soit -10 %");
    const reason = (line: Line, options = affaire) => {
      const { gap, unavailable } = itemComparison(line, options);
      expect(gap).toBeNull();
      return describeItemGapUnavailable(unavailable!);
    };
    expect(reason(pvc({ reference: null }))).toBe("DPGF sans quantité");
    expect(reason(pvc({ reference: null, origin: "manual" }))).toBe("Absent de la DPGF");
    expect(reason(pvc({ reference: null, origin: "template" }), { wholeAffaire: true, listOrigin: "template" as never })).toBe("Sans DPGF");
    expect(reason(pvc(), { ...affaire, wholeAffaire: false })).toBe("Sur l'affaire entière");
    expect(reason(pvc({ state: "uncertain" }))).toBe("Mesure à vérifier");
    expect(reason(pvc({ observed: null, state: "not_found" }))).toBe("Non mesuré");
    expect(reason(pvc({ coverage: { expected: 2, answered: 1, inFlight: 1, ended: 0 } }))).toBe("Mesure partielle");
    expect(reason(pvc({ expectedUnit: "m²" }))).toBe("Unités différentes");
    expect(reason(pvc({ observed: { quantity: -1, unit: "m", partial: false } }))).toBe("Non comparable");
    // A post measured exactly as planned is compared: it says « Aucun écart », with no reason.
    const even = itemComparison(pvc({ observed: { quantity: 10, unit: "m", partial: false } }), affaire);
    expect(even.unavailable).toBeNull();
    expect(describeItemGapFigure(even.gap!)).toBe("Aucun écart");
  });

  it("says why the DPGF has no quantity: missing on its own row, absent from a DPGF list, nothing for a template", () => {
    expect(describeItemReference(itemComparison(pvc({ reference: null }), affaire).reference)).toBe("Quantité DPGF non renseignée");
    expect(describeItemReference(itemComparison(pvc({ reference: null, origin: "manual" }), affaire).reference)).toBe("Poste absent de la DPGF");
    expect(itemComparison(pvc({ reference: null, origin: "template" }), { wholeAffaire: true, listOrigin: "template" }).reference)
      .toEqual({ kind: "none" });
    expect(itemComparison(pvc({ reference: null, origin: "template" }), { wholeAffaire: true }).reference).toEqual({ kind: "none" });
  });

  it("opens the page of a counted contribution of an answer kept, the same for the table and the detail", () => {
    const observation = (page: number | null, role: string, isExcluded = false) => ({ role, page, row: { isExcluded } });
    const answer = (...observations: ReturnType<typeof observation>[]) => ({ observations });
    const proof = itemProofObservation([
      { answer: answer(observation(9, "contribution")), decision: { kind: "set_aside" } },
      { answer: answer(observation(null, "contribution"), observation(3, "candidate"), observation(5, "contribution", true),
        observation(7, "contribution")), decision: null },
    ]);
    expect(proof?.observation.page).toBe(7);
    expect(itemProofObservation([{ answer: answer(observation(3, "candidate")), decision: null }])?.observation.page).toBe(3);
    expect(itemProofObservation([{ answer: answer(observation(9, "contribution")), decision: { kind: "set_aside" } }])).toBeNull();
  });

  it("opens a verified count's page only on an answer kept, unless a vector reference is there to show", () => {
    const answer = (page: number, vectorItemId: string | null = null) =>
      ({ observations: [{ role: "contribution", page, row: { isExcluded: false }, vectorItemId }] });
    const marks = (...pages: number[]) => ({ pages });
    // The count of an answer set aside opens nothing: the kept answer's own page does.
    expect(itemProofPage([{ answer: answer(1), decision: { kind: "set_aside" }, verifiedMarks: marks(4) },
      { answer: answer(6), decision: null, verifiedMarks: null }])).toMatchObject({ page: 6, observation: { page: 6 } });
    expect(itemProofPage([{ answer: answer(1), decision: null, verifiedMarks: marks(4, 5) }])).toMatchObject({ page: 4, observation: null });
    expect(itemProofPage([{ answer: answer(2, "vecteur-1"), decision: null, verifiedMarks: marks(4) }]))
      .toMatchObject({ page: 2, observation: { vectorItemId: "vecteur-1" } });
    expect(itemProofPage([{ answer: answer(1), decision: { kind: "set_aside" }, verifiedMarks: marks(4) }])).toBeNull();
  });

  it("reads the list's origin from its revision's recorded sources", () => {
    expect([{ kind: "dpgf", importId: "x" }, { kind: "template" }, { kind: "dossier" }, { kind: "pending" }, null, []]
      .map(itemListOriginOf)).toEqual(["dpgf", "template", "dossier", "other", "other", "other"]);
  });
});
