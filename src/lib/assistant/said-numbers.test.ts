import { describe, expect, it } from "vitest";

import { prepareSentence, saidNumbers, saysNegation } from "./said-numbers";

/** Each occurrence as written, with its kind and its value. */
const read = (sentence: string) => saidNumbers(sentence).map(({ kind, start, end, value }) =>
  [prepareSentence(sentence).slice(start, end), kind, value] as const);
const kinds = (sentence: string) => saidNumbers(sentence).map(({ kind }) => kind);

describe("the numbers a sentence says", () => {
  it.each([
    ["saisis 12", [["12", "plain", 12]]],
    ["30,5 mètres et 2.25 m", [["30,5", "plain", 30.5], ["2.25", "plain", 2.25]]],
    ["saisis 1 200 mètres", [["1 200", "plain", 1200]]],
    ["un tube de 30m", [["30", "plain", 30]]],
    ["coudes 12 6 vannes", [["12", "plain", 12], ["6", "plain", 6]]],
    ["12 coudes, 6 vannes", [["12", "plain", 12], ["6", "plain", 6]]],
    ["Saisis 120 m2", [["120", "plain", 120]]],
    ["Saisis 35 m³", [["35", "plain", 35]]],
    ["saisis 1 200 m2", [["1 200", "plain", 1200]]],
    ["tube 1\u2009200 m", [["1 200", "plain", 1200]]],
    ["1’200 coudes", [["1’200", "plain", 1200]]],
    ["4\u200b2 coudes", [["42", "plain", 42]]],
    ["mets la ligne 3 à 25", [["3", "rank", 3], ["25", "plain", 25]]],
    ["la ligne 2 à 10 et la 3 à 5", [["2", "rank", 2], ["10", "plain", 10], ["3", "rank", 3], ["5", "plain", 5]]],
    ["ligne 4 à 12 coudes", [["4", "rank", 4], ["12", "plain", 12]]],
    ["3 coudes sans soudure et 4 tés", [["3", "plain", 3], ["4", "plain", 4]]],
    ["n’oublie pas 4 bouchons, sans oublier 2 vannes", [["4", "plain", 4], ["2", "plain", 2]]],
    ["il ne me faut que 3 coudes", [["3", "plain", 3]]],
    ["pas de vannes et 4 tés", [["4", "plain", 4]]],
    ["non c’est 4", [["4", "plain", 4]]],
    ["12 coudes, non 14", [["12", "plain", 12], ["14", "plain", 14]]],
    ["au moins 40", [["40", "plain", 40]]],
    ["- 12 coudes cuivre 42\n- 6 vannes DN 50", [["12", "plain", 12], ["42", "plain", 42], ["6", "plain", 6], ["DN 50", "dimension", 50]]],
    // A limit: a dash between two items written on one line reads as a sign.
    ["12 coudes - 6 vannes", [["12", "plain", 12], ["6", "signed", 6]]],
  ] as const)("a plain number: « %s »", (sentence, expected) => {
    expect(read(sentence)).toEqual(expected);
  });

  it.each([
    ["8e ligne", "8"], ["2e", "2"], ["1er", "1"], ["1re", "1"], ["3ème", "3"], ["2nd", "2"], ["8ième", "8"], ["8ieme", "8"],
    ["8 ème", "8"], ["8 e", "8"], ["8em", "8"], ["8me", "8"], ["8°", "8"], ["la ligne 3", "3"], ["la 3", "3"],
  ])("a rank: « %s »", (sentence, rank) => {
    const [number] = saidNumbers(sentence);
    expect([number.kind, sentence.slice(number.start, number.end)]).toEqual(["rank", rank.replace(/\D+$/u, "")]);
  });

  it("not a rank: a number before a word that is no rank suffix", () => {
    expect(kinds("8 en tout")).toEqual(["plain"]);
  });

  it.each([
    ["saisis -1 200", 1200], ["saisis - 1 200", 1200], ["saisis −5", 5], ["saisis − 5", 5], ["saisis +5", 5],
    ["saisis moins 5", 5], ["moins 4 coudes", 4], ["saisis \uff0d5", 5], ["saisis \u20125", 5], ["saisis \ufe635", 5],
    ["saisis \u207b5", 5], ["saisis \u208b5", 5]
  ])("a signed number, its sign glued or not: « %s »", (sentence, value) => {
    expect(saidNumbers(sentence).map(({ kind, value: said }) => [kind, said])).toEqual([["signed", value]]);
  });

  it.each([
    ["12 à 15"], ["de 12 à 15"], ["entre 12 et 15"], ["12-15"], ["12 – 15"], ["de 12 m à 15 m de tube"], ["entre 12 m et 15 m"],
    ["12 mètres jusqu’à 15 mètres"], ["12 jusqu’au 15"], ["12 ~ 15"], ["12 \u2012 15"], ["12\uff0d15"],
  ])("both bounds of a range: « %s »", (sentence) => {
    expect(kinds(sentence)).toEqual(["range", "range"]);
  });

  it("no range over a line break", () => {
    expect(kinds("12 coudes cuivre 42\n- 6 vannes")).toEqual(["plain", "plain", "plain"]);
  });

  it.each([
    ["le 12/03", 1], ["12/03/2026", 1], ["pour le 3 décembre", 1], ["le 1er décembre 2026", 2], ["le 2026-12-03", 3], ["à 14h30", 1],
    ["livraison le 12/03, 5 coudes DN 50", 1],
  ])("each part of a date: « %s »", (sentence, parts) => {
    expect(kinds(sentence).slice(0, parts)).toEqual(Array(parts).fill("date"));
  });

  it.each([
    ["40 ou 50"], ["40 ou bien 50 coudes"], ["40 ou alors 50"], ["40 voire 50"], ["40 sinon 50"], ["40 coudes ou 50"], ["40, ou 50 coudes"],
    ["soit 40 soit 50"],
  ])("both numbers of an alternative: « %s »", (sentence) => {
    expect(kinds(sentence)).toEqual(["alternative", "alternative"]);
  });

  it.each([
    ["6 vannes DN 50", "DN 50", "50"],
    ["6 vannes dn.50", "dn.50", "50"],
    ["6 vannes D.N. 50", "D.N. 50", "50"],
    ["6 vannes DN : 50", "DN : 50", "50"],
    ["des coudes ø  42", "ø  42", "42"],
    ["un diamètre de 42", "diamètre de 42", "42"],
    ["un tube 42 millimètres", "42 millimètres", "42"],
    ["un tube 42 millimetres", "42 millimetres", "42"],
    ["un tube 42 milli", "42 milli", "42"],
    ["un tube 42  mm", "42  mm", "42"],
    ["un tube 42 par 1,5", "42 par 1,5", null],
    ["un tube 42 sur 1,5", "42 sur 1,5", null],
    ["un tube 42 fois 1,5", "42 fois 1,5", null],
    ["6 mamelons 20/27", "20/27", "20/27"],
    ["tube cuivre 12/14", "12/14", "12/14"],
    ["2 vannes 3/4\"", "3/4\"", "3/4"],
    ["une vanne d’arrêt 1/2 pouce", "1/2 pouce", "1/2"],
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
    ["pas de 40", [["40", "negated", 40]]],
    ["non pas 40", [["40", "negated", 40]]],
    ["jamais 40", [["40", "negated", 40]]],
    ["je ne veux pas 12 coudes, mais 6", [["12", "negated", 12], ["6", "plain", 6]]],
    ["je ne sais pas, mets 40", [["40", "plain", 40]]],
    ["pas 12 coudes et 6 vannes", [["12", "negated", 12], ["6", "plain", 6]]],
  ] as const)("a number a negation governs, not the next one: « %s »", (sentence, expected) => {
    expect(read(sentence)).toEqual(expected);
  });

  it.each([
    ["la référence 5.2.1"], ["n° 12"], ["numéro 12"], ["Pour le poste 12, saisis quatre"], ["article 12 : saisis quatre"], ["lot 12"],
    ["page 12"], ["poste #12"], ["réf. 12"], ["code 12"],
  ])("a reference: « %s »", (sentence) => {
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

  it("reads a long request in a bounded time", () => {
    // A long word, then many numbers: each one looks back a few characters only.
    const request = "a".repeat(2000) + " 1".repeat(1000);
    const started = performance.now();
    expect(saidNumbers(request)).toHaveLength(1000);
    expect(performance.now() - started).toBeLessThan(50);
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
