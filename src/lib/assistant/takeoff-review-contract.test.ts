import { describe, expect, it } from "vitest";

import { takeoffReviewPrepareAction } from "./takeoff-review-contract";

// TI-745, review: a reason or a quantity the member did not say opens no dialog filled with it. Ways it could mislead:
// « 12,5 » read as 125, « 1 200,5 » as 1200, a reference « 5.2.1 » as 521, « pas un doublon » as a doublon, and those of
// the follow-up: a sign set apart, a bound of a range, a part of a date, an alternative, a denied number, a negation far
// before the reason.
const ITEM = "6b1d0000-0000-4000-8000-000000000001";
const quantity = (question: string, quantite: number) =>
  takeoffReviewPrepareAction({ geste: "saisir_quantite", quantite }, ITEM, question).prefill;
const reason = (question: string, motif: "doublon" | "erreur_lecture" | "hors_perimetre") =>
  takeoffReviewPrepareAction({ geste: "ecarter", motif }, ITEM, question).prefill;

describe("the values a spoken or written request starts a confirmation with", () => {
  it.each([
    ["Saisis 1200.", 1200],
    ["Saisis 1 200 mètres.", 1200],
    ["Saisis 1 200.", 1200],
    ["Saisis 12 pour ce poste.", 12],
    ["saisis 1 200", 1200],
  ])("prefills a whole quantity said without ambiguity: « %s »", (question, said) => {
    expect(quantity(question, said)).toEqual({ quantity: said });
  });

  it.each([
    ["Saisis 12.5.", 125],
    ["Saisis 12,5.", 125],
    ["Saisis 12,5.", 12],
    ["Saisis 1 200,5.", 1200],
    ["Saisis 1 200,5.", 1],
    ["La référence 5.2.1, saisis la quantité.", 521],
    ["La référence 5.2.1, saisis la quantité.", 1],
    ["Saisis -5.", 5],
    ["Saisis \u22125.", 5],
    ["saisis -1 200", 200],
    ["saisis -1 200", 1200],
    ["saisis - 1 200", 1200],
    ["saisis \u2212 1 200", 1200],
    ["entre 12 et 15", 12],
    ["entre 12 et 15", 15],
    ["12 à 15", 12],
    ["12 à 15", 15],
    ["12-15", 12],
    ["12-15", 15],
    ["12 – 15", 15],
    ["le 12/03", 12],
    ["le 12/03", 3],
    ["40 ou 50", 40],
    ["40 ou 50", 50],
    ["pas 40, attends", 40],
    ["Saisis 12 sur la 3e ligne.", 12],
    ["Saisis 12 pour le poste 4.", 12],
  ])("prefills nothing from a number that is not the only one said, plain and whole: « %s » is not %d", (question, proposed) => {
    expect(quantity(question, proposed)).toEqual({});
  });

  it.each([
    ["Ce n’est pas un doublon, écarte-le.", "doublon"],
    ["Écarte-le, ce n’est pas une erreur de lecture.", "erreur_lecture"],
    ["Pas de doublon ici.", "doublon"],
    ["ce n’est pas du tout un doublon", "doublon"],
    ["je ne pense pas que ce soit un doublon", "doublon"],
    ["Ce n’est pas une erreur de lecture : c’est un doublon.", "doublon"],
  ] as const)("chooses no reason after a negation anywhere before it: « %s »", (question, motif) => {
    expect(reason(question, motif)).toEqual({});
  });

  it.each([
    ["c’est un doublon", "doublon", "duplicate"],
    ["Écarte-le, hors périmètre.", "hors_perimetre", "out_of_scope"],
    ["C’est un doublon, pas une erreur de lecture.", "doublon", "duplicate"],
  ] as const)("chooses the reason the member said: « %s »", (question, motif, said) => {
    expect(reason(question, motif)).toEqual({ reason: said });
  });

  it("prefills what WebMCP passes, with no question to compare", () => {
    expect(takeoffReviewPrepareAction({ geste: "saisir_quantite", quantite: 40 }, ITEM).prefill).toEqual({ quantity: 40 });
    expect(takeoffReviewPrepareAction({ geste: "ecarter", motif: "doublon" }, ITEM).prefill).toEqual({ reason: "duplicate" });
  });
});
