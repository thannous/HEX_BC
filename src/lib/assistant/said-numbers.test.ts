import { describe, expect, it } from "vitest";

import { saidNumbers, saysNegation } from "./said-numbers";

/** Each occurrence as written, with its kind and its value. */
const read = (sentence: string) => saidNumbers(sentence).map(({ kind, start, end, value }) =>
  [sentence.normalize("NFC").slice(start, end), kind, value] as const);

describe("the numbers a sentence says", () => {
  it.each([
    ["saisis 12", [["12", "plain", 12]]],
    ["30,5 mètres et 2.25 m", [["30,5", "plain", 30.5], ["2.25", "plain", 2.25]]],
    ["saisis 1 200 mètres", [["1 200", "plain", 1200]]],
    ["un tube de 30m", [["30", "plain", 30]]],
    ["coudes 12 6 vannes", [["12", "plain", 12], ["6", "plain", 6]]],
    ["12 coudes, 6 vannes", [["12", "plain", 12], ["6", "plain", 6]]],
  ] as const)("a plain number: « %s »", (sentence, expected) => {
    expect(read(sentence)).toEqual(expected);
  });

  it.each([
    ["la 8e ligne", "8e"], ["la 2e", "2e"], ["le 1er", "1er"], ["la 1re", "1re"], ["la 3ème", "3ème"], ["le 2nd", "2nd"],
    ["la ligne 3", "3"],
  ])("a rank: « %s »", (sentence, rank) => {
    const [number] = saidNumbers(sentence);
    expect(number.kind).toBe("rank");
    expect(sentence.slice(number.start, number.end)).toBe(rank.replace(/\D+$/u, ""));
  });

  it.each([
    ["saisis -1 200", 1200], ["saisis - 1 200", 1200], ["saisis −5", 5], ["saisis − 5", 5], ["saisis +5", 5],
  ])("a signed number, its sign glued or not: « %s »", (sentence, value) => {
    expect(saidNumbers(sentence).map(({ kind, value: said }) => [kind, said])).toEqual([["signed", value]]);
  });

  it.each([
    ["12 à 15"], ["de 12 à 15"], ["entre 12 et 15"], ["12-15"], ["12 – 15"],
  ])("both bounds of a range: « %s »", (sentence) => {
    expect(saidNumbers(sentence).map(({ kind }) => kind)).toEqual(["range", "range"]);
  });

  it.each([
    ["le 12/03", 2], ["le 12/03/2026", 3], ["pour le 3 décembre", 1], ["le 1er décembre 2026", 2], ["le 2026-12-03", 3], ["à 14h30", 1],
  ])("each part of a date: « %s »", (sentence, parts) => {
    expect(saidNumbers(sentence).map(({ kind }) => kind)).toEqual(Array(parts).fill("date"));
  });

  it("both numbers of an alternative", () => {
    expect(saidNumbers("40 ou 50").map(({ kind }) => kind)).toEqual(["alternative", "alternative"]);
  });

  it.each([
    ["6 vannes DN 50", "DN 50", null],
    ["des coudes Ø 42", "Ø 42", "42"],
    ["un diamètre 42", "diamètre 42", "42"],
    ["un tube 42 mm", "42 mm", "42"],
    ["un tube 42mm", "42mm", "42"],
    ["un tube 42×1,5", "42×1,5", null],
    ["un tube 42 x 1,5", "42 x 1,5", null],
    ["20 tiges M10", "M10", null],
  ])("a marked size, whole: « %s »", (sentence, size, alone) => {
    const number = saidNumbers(sentence).at(-1)!;
    expect([number.kind, sentence.slice(number.start, number.end)]).toEqual(["dimension", size]);
    expect(number.size && sentence.slice(number.size.start, number.size.end)).toBe(alone);
  });

  it.each([
    ["pas 40, attends", [["40", "negated", 40]]],
    ["je ne veux pas 12 coudes, mais 6", [["12", "negated", 12], ["6", "plain", 6]]],
    ["je ne sais pas, mets 40", [["40", "plain", 40]]],
    ["pas 12 coudes et 6 vannes", [["12", "negated", 12], ["6", "plain", 6]]],
  ] as const)("a denied number, until the clause or the number after it: « %s »", (sentence, expected) => {
    expect(read(sentence)).toEqual(expected);
  });

  it.each([["la référence 5.2.1"], ["le n° 12"], ["le numéro 12"]])("a reference: « %s »", (sentence) => {
    expect(saidNumbers(sentence).map(({ kind, value }) => [kind, value])).toEqual([["reference", sentence.includes("5.2.1") ? null : 12]]);
  });

  it("finds every occurrence of a dictation, in order", () => {
    expect(read("12 coudes cuivre 42, 6 vannes DN 50, 30 mètres de tube 42×1,5")).toEqual([
      ["12", "plain", 12], ["42", "plain", 42], ["6", "plain", 6], ["DN 50", "dimension", 50], ["30", "plain", 30],
      ["42×1,5", "dimension", null],
    ]);
  });

  it("says when digits are grouped as thousands", () => {
    expect(saidNumbers("1 200 et 12").map(({ grouped }) => grouped)).toEqual([true, false]);
  });

  it("finds no number written in words", () => {
    expect(saidNumbers("douze coudes, c’est quinze")).toEqual([]);
  });
});

describe("a negation", () => {
  it.each([["ce n’est pas"], ["je ne pense"], ["aucun"], ["jamais"], ["non"], ["sans"]])("is said in « %s »", (words) => {
    expect(saysNegation(words)).toBe(true);
  });

  it.each([["c’est un"], ["passe la"], ["le n°"], ["une"]])("is not said in « %s »", (words) => {
    expect(saysNegation(words)).toBe(false);
  });
});
