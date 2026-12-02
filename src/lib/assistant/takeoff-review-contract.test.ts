import { describe, expect, it } from "vitest";

import { takeoffReviewPrepareAction } from "./takeoff-review-contract";

// TI-745, review: a reason or a quantity the member did not say opens no dialog filled with it. Ways it could mislead:
// « 12,5 » read as 125, « 1 200,5 » as 1200, a reference « 5.2.1 » as 521, « pas un doublon » as a doublon.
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
  ])("prefills nothing from a number with a decimal part, a negative one or a reference: « %s » is not %d", (question, proposed) => {
    expect(quantity(question, proposed)).toEqual({});
  });

  it.each([
    ["Ce n’est pas un doublon, écarte-le.", "doublon"],
    ["Écarte-le, ce n’est pas une erreur de lecture.", "erreur_lecture"],
    ["Pas de doublon ici.", "doublon"],
  ] as const)("chooses no reason the member denied: « %s »", (question, motif) => {
    expect(reason(question, motif)).toEqual({});
  });

  it("chooses the reason the member said, even beside one denied", () => {
    expect(reason("Ce n’est pas une erreur de lecture : c’est un doublon.", "doublon")).toEqual({ reason: "duplicate" });
    expect(reason("Écarte-le, hors périmètre.", "hors_perimetre")).toEqual({ reason: "out_of_scope" });
  });
});
