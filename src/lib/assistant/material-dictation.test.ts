import { describe, expect, it } from "vitest";

import { checkDictatedLines, matchDictatedTechnician } from "./material-dictation";
import { cpuNow } from "@/test/cpu-time.test-utils";

type Line = readonly [quantity: number | null, dimension: string | null];
/** Each line's check, as « quantity/dimension ». */
const check = (request: string, ...lines: Line[]) =>
  checkDictatedLines(lines.map(([quantity, dimension]) => ({ quantity, dimension })), request)
    .map(({ quantity, dimension }) => `${quantity}/${dimension}`);

const DICTATION = "12 coudes cuivre 42, 6 vannes DN 50, 30 mètres de tube 42×1,5";

describe("the values of one answer, checked against what was said", () => {
  it.each<[string, string, Line[], string[]]>([
    // TI-744, ticket: one number said vouches for one value, across the lines of the answer.
    ["one number for two quantities", "3 coudes et des vannes", [[3, null], [3, null]], ["not_found/none", "not_found/none"]],
    ["a number copied onto another article", "4 tés et 2 coudes", [[4, null], [4, null]], ["not_found/none", "not_found/none"]],
    ["a rank", "la 8e ligne, c’est huit", [[8, null]], ["not_found/none"]],
    ["a nominal size", "2 coudes DN 50", [[50, null]], ["not_found/none"]],
    ["the ranks « 2e » and « 1er »", "la 2e et le 1er, c’est quatre", [[2, null], [1, null]], ["not_found/none", "not_found/none"]],
    ["a diameter", "des coudes Ø 42", [[42, null]], ["not_found/none"]],
    ["a size in millimetres", "du tube 42 mm", [[42, null]], ["not_found/none"]],
    ["a part of a cross size, as a quantity or a size", "du tube 42×1,5", [[42, "42"]], ["not_found/not_found"]],
    ["a bound of a range", "10 à 12 coudes", [[10, null], [12, null]], ["not_found/none", "not_found/none"]],
    ["a part of a date", "des coudes pour le 12/03", [[12, null]], ["not_found/none"]],
    ["one of two alternatives", "10 ou 12 coudes", [[10, null]], ["not_found/none"]],
    ["a denied number, not the one after it", "pas 40 coudes, 30", [[40, null], [30, null]], ["not_found/none", "found/none"]],
    ["a signed number", "coudes -4", [[4, null]], ["not_found/none"]],
    ["digits grouped as thousands", "1 200 coudes", [[1200, null], [200, null]], ["not_found/none", "not_found/none"]],
    ["two numbers that only touch once spaces are dropped", "coudes 12 6 vannes", [[126, null]], ["not_found/none"]],
    ["a quantity and a size that compete for one number", "42 tés cuivre", [[42, "42"]], ["not_found/not_found"]],
    ["two sizes that compete for one number", "4 tés et 2 coudes cuivre 42", [[4, "42"], [2, "42"]], ["found/not_found", "found/not_found"]],
    // Review 1: forms still accepted.
    ["an alternative with a word in between", "40 ou bien 50 coudes", [[40, null], [50, null]], ["not_found/none", "not_found/none"]],
    ["an alternative after the article", "40 coudes ou 50", [[50, null]], ["not_found/none"]],
    ["a range with its units", "de 12 m à 15 m de tube", [[12, null]], ["not_found/none"]],
    ["a rank spelt « ième »", "la 8ième ligne, c’est huit", [[8, null]], ["not_found/none"]],
    ["a nominal size with a colon", "2 coudes DN : 50", [[50, null]], ["not_found/none"]],
    ["a cross size said « par »", "du tube 42 par 1,5", [[42, "42"]], ["not_found/not_found"]],
    ["a size in millimetres said in full", "du tube 42 millimètres", [[42, null]], ["not_found/none"]],
    ["a sign said in words", "moins 4 coudes", [[4, null]], ["not_found/none"]],
    ["thousands grouped by a thin space", "tube 1\u2009200 m", [[200, null], [1, null]], ["not_found/none", "not_found/none"]],
    ["a part of a date after « le »", "livraison le 12/03, 5 coudes DN 50", [[12, null], [5, "DN 50"]], ["not_found/none", "found/found"]],
    ["a number written as a size with a bar", "tube cuivre 12/14", [[12, null]], ["not_found/none"]],
    // What worked before still works.
    ["a whole dictation", DICTATION, [[12, "42"], [6, "DN 50"], [30, "42×1,5"]], ["found/found", "found/found", "found/found"]],
    ["a quantity said after a rank in words", "la deuxième, c’est 8", [[8, null]], ["found/none"]],
    ["a quantity said in words", "le premier, c’est quinze", [[15, null]], ["not_found/none"]],
    ["the same number said once per value", "3 coudes et 3 vannes", [[3, null], [3, null]], ["found/none", "found/none"]],
    ["a quantity and a size, each said", "4 tés cuivre 42", [[4, "42"]], ["found/found"]],
    ["a decimal with a comma", "30,5 mètres de tube", [[30.5, null]], ["found/none"]],
    ["a decimal with a point", "2.25 m de gaine", [[2.25, null]], ["found/none"]],
    ["a number glued to its unit", "tube de 30m", [[30, null]], ["found/none"]],
    ["a number before a non-breaking space", "6\u00a0vannes", [[6, null]], ["found/none"]],
    ["a size whose letters stand against its digits", "20 tiges M10", [[20, "M10"]], ["found/found"]],
    ["a size written as the model writes it", "6 vannes DN 50 et du tube 42 x 1,5", [[6, "dn50"], [null, "42x1,5"]], ["found/found", "missing/found"]],
    ["the number alone of a marked diameter", "des coudes Ø 42", [[null, "42"]], ["missing/found"]],
    ["a size in letters that is a whole word", "tube inox de 30 m", [[30, "inox"]], ["found/found"]],
    // Review 1: dictations main accepted, still accepted.
    ["sizes written with a bar", "6 mamelons 20/27 et 4 coudes laiton 15/21", [[6, "20/27"], [4, "15/21"]], ["found/found", "found/found"]],
    ["a size with a bar alone", "tube cuivre 12/14", [[null, "12/14"]], ["missing/found"]],
    ["fittings with a bar", "4 raccords 26/34 et 8 réductions 22/16", [[4, "26/34"], [8, "22/16"]], ["found/found", "found/found"]],
    ["sizes in inches", "2 vannes 3/4\" et 2 vannes 1/2\"", [[2, "3/4\""], [2, "1/2\""]], ["found/found", "found/found"]],
    ["a size in inches said in words", "une vanne d’arrêt 1/2 pouce", [[1, "1/2"]], ["not_found/found"]],
    ["a written bullet list", "- 12 coudes cuivre 42\n- 6 vannes DN 50", [[12, "42"], [6, "DN 50"]], ["found/found", "found/found"]],
    ["a line rank set to a quantity", "mets la ligne 3 à 25", [[25, null]], ["found/none"]],
    ["a line rank set to a quantity of an article", "ligne 4 à 12 coudes", [[12, null]], ["found/none"]],
    ["a negation that governs no number", "3 coudes sans soudure et 4 tés", [[3, null], [4, null]], ["found/none", "found/none"]],
    ["a reminder", "n’oublie pas 4 bouchons, sans oublier 2 vannes", [[4, null], [2, null]], ["found/none", "found/none"]],
    ["« ne … que »", "il ne me faut que 3 coudes", [[3, null]], ["found/none"]],
    ["a negation of another article", "pas de vannes et 4 tés", [[4, null]], ["found/none"]],
    ["« non » that corrects", "12 coudes, non 14", [[14, null]], ["found/none"]],
    ["« non » before the number said", "non c’est 4", [[4, null]], ["found/none"]],
    ["the number alone of a nominal size", "6 vannes DN 50", [[6, "50"]], ["found/found"]],
    ["words around a dash", "tube laiton - chromé", [[null, "laiton-chromé"]], ["missing/found"]],
    // Review 2: dictations main accepted, accepted again.
    ["a valve named « à sphère »", "2 vannes à sphère DN 50", [[2, "DN 50"]], ["found/found"]],
    ["a fitting named « à sertir »", "8 raccords à sertir 20", [[8, "20"]], ["found/found"]],
    ["fittings named « à souder » and « à visser »", "12 coudes à souder 22 et 4 tés à visser", [[12, "22"], [4, null]], ["found/found", "found/none"]],
    ["an angle after « à »", "12 coudes à 90 et 4 tés", [[12, null], [4, null]], ["found/none", "found/none"]],
    ["a total after « soit »", "3 couronnes soit 150 m", [[3, null]], ["found/none"]],
    ["a count after « soit »", "4 boîtes soit 400 vis", [[4, null]], ["found/none"]],
    ["a correction « par »", "remplace 4 par 6", [[6, null]], ["found/none"]],
    ["another correction « par »", "change 12 par 14", [[14, null]], ["found/none"]],
    ["a spacing « par »", "10 colliers par 2 mètres", [[10, null]], ["found/none"]],
    ["« le » before a quantity", "je prends le 40 coudes", [[40, null]], ["found/none"]],
    ["« le » before a quantity, short", "le 3 coudes", [[3, null]], ["found/none"]],
    ["a rank, then what is said of it", "mets-en 4, la 2 c’est 6", [[4, null], [6, null]], ["found/none", "found/none"]],
    ["a bullet list, dashes glued", "-12 coudes\n-6 vannes", [[12, null], [6, null]], ["found/none", "found/none"]],
    ["a numbered list", "1. 12 coudes\n2. 6 vannes", [[12, null], [6, null]], ["found/none", "found/none"]],
    ["a size with an upper-case letter", "4 boîtes de vis M3", [[4, "M3"]], ["found/found"]],
    ["a size with a bar after « du »", "6 mamelons du 20/27", [[6, "20/27"]], ["found/found"]],
    ["a reducer from one size to another", "4 réductions du 20/27 au 15/21", [[4, "20/27"]], ["found/found"]],
    ["a size in inches after « du »", "2 vannes du 3/4\"", [[2, "3/4\""]], ["found/found"]],
    ["a size with dots and a space", "2 vannes D.N. 50", [[2, "D.N. 50"]], ["found/found"]],
    ["a size with a whole and a fraction", "2 vannes 1 1/2\"", [[2, "1 1/2\""]], ["found/found"]],
    ["two sizes said, one value over both", "2 vannes DN50 PN16", [[2, "DN50 PN16"]], ["found/found"]],
    // Review 2: not said without ambiguity.
    ["the next number after « la N » that is no rank", "la ligne 2 à 10 et la 3 à 5", [[10, null], [5, null]], ["found/none", "not_found/none"]],
    ["the bound after a reference", "lot 8 à 10 coudes", [[10, null]], ["not_found/none"]],
    ["the bound after a number", "n° 12 à 15 coudes", [[15, null]], ["not_found/none"]],
    ["the bound after « le N »", "mets le 12 à 15", [[15, null]], ["not_found/none"]],
    ["the alternative after « la N »", "prends la 12 ou 15", [[15, null]], ["not_found/none"]],
    ["« soit » twice said", "soit 40 soit 50", [[40, null]], ["not_found/none"]],
    ["a single dash that opens a line", "12 coudes\n- 6 vannes", [[12, null], [6, null]], ["found/none", "not_found/none"]],
    ["the numbers of a numbered list", "1. 12 coudes\n2. 6 vannes", [[1, null], [2, null]], ["not_found/none", "not_found/none"]],
    ["a size over two numbers said apart", "coudes 12 6 vannes", [[null, "126"]], ["missing/not_found"]],
    ["a size whose last number is part of a longer one", "2 vannes DN50 PN16", [[2, "DN50 PN1"]], ["found/not_found"]],
    ["a size whose first number is part of a longer one", "2 vannes PN16 DN50", [[2, "6 DN50"]], ["found/not_found"]],
    ["a size that stops inside a decimal", "4 tubes 42x1,5", [[4, "42x1"]], ["found/not_found"]],
    ["a size that starts inside a decimal", "4 tubes 1,5x42", [[4, "5x42"]], ["found/not_found"]],
    // Not found, as before.
    ["a digit that only exists inside a larger number", DICTATION, [[2, null]], ["not_found/none"]],
    ["the integer part of a decimal", "30,5 mètres", [[30, null]], ["not_found/none"]],
    ["the decimal part of a decimal", "tube 1,5", [[5, null]], ["not_found/none"]],
    ["a number written in words", "douze coudes cuivre", [[12, null]], ["not_found/none"]],
    ["a size with another decimal separator", DICTATION, [[null, "42x1.5"]], ["missing/not_found"]],
    ["a size not said", "douze coudes DN 50", [[null, "DN 40"]], ["missing/not_found"]],
    ["an empty size", DICTATION, [[null, " "]], ["missing/not_found"]],
    ["a letter inside a word", "30 mètres de tube", [[null, "M"]], ["missing/not_found"]],
    ["the start of a word", "30 coudes cuivre", [[null, "Cu"]], ["missing/not_found"]],
    ["letters across two words", "12 coudes cuivre", [[null, "s c"]], ["missing/not_found"]],
    ["a line with neither quantity nor size", DICTATION, [[null, null]], ["missing/none"]],
    ["any value, with no words to check it against (WebMCP)", "", [[12, "42"]], ["not_found/not_found"]],
  ])("%s", (_case, request, lines, expected) => {
    expect(check(request, ...lines)).toEqual(expected);
  });

  it.each([
    ["dimension « 5 »", "5 ".repeat(2000), "5"],
    ["dimension « DN 5 »", "DN 5 ".repeat(800), "DN 5"],
    ["dimension « Ø 5 »", "Ø 5 ".repeat(1000), "5"],
  ])("checks 50 lines in a bounded time: %s", (_case, request, dimension) => {
    const lines = Array.from({ length: 50 }, () => ({ quantity: 5, dimension }));
    const started = cpuNow();
    checkDictatedLines(lines, request);
    // About 10 ms here, 60 ms on a busy CI runner; the first answer that looked up each line took 0.7 to 2 s.
    expect(cpuNow() - started).toBeLessThan(300);
  });

  it("checks 50 lines with as many writings of a size in a bounded time", () => {
    // Fifty writings of « 5 », each looked up on its own among the 8 000 numbers said: about 120 ms when each number
    // is looked up once among the writings, nearly 3 s when it is compared with every writing.
    const lines = Array.from({ length: 50 }, (_, index) => ({ quantity: null, dimension: `${" ".repeat(index)}5` }));
    const request = "5 ".repeat(8000);
    const started = cpuNow();
    checkDictatedLines(lines, request);
    expect(cpuNow() - started).toBeLessThan(1_000);
  });

  it("does not depend on the order of the lines", () => {
    const lines: Line[] = [[3, null], [12, "42"], [3, null], [6, "DN 50"], [4, "42"]];
    const request = "3 coudes, 12 tés cuivre 42, 6 vannes DN 50 et des manchons";
    const forward = check(request, ...lines);
    expect(forward).toEqual(["not_found/none", "found/not_found", "not_found/none", "found/found", "not_found/not_found"]);
    expect(check(request, ...lines.toReversed())).toEqual(forward.toReversed());
  });
});

describe("the technician named in a dictation", () => {
  const PROJECT = "7a3e0000-0000-4000-8000-000000000001";
  const technician = (id: string, name: string, extra: { is_active?: boolean; current_project_id?: string | null } = {}) => ({
    id, name, is_active: extra.is_active ?? true, current_project_id: extra.current_project_id ?? null,
  });

  it("is the only active technician whose name matches, whatever the case, accents and spaces", () => {
    const technicians = [technician("a", "Léa Martin"), technician("b", "Léa Morel", { current_project_id: PROJECT })];
    expect(matchDictatedTechnician(" lea  MARTIN ", technicians, PROJECT)).toBe("a");
  });

  it("is nobody when two active technicians match the name, even with one on this affaire", () => {
    const technicians = [technician("a", "René Duval"), technician("b", "Rene Duval", { current_project_id: PROJECT })];
    expect(matchDictatedTechnician("rene duval", technicians, PROJECT)).toBeNull();
  });

  it("is nobody when the name said matches no active technician, even with one on this affaire", () => {
    const technicians = [technician("a", "Léa Martin", { is_active: false }), technician("b", "Hugo Petit", { current_project_id: PROJECT })];
    expect(matchDictatedTechnician("Léa Martin", technicians, PROJECT)).toBeNull();
  });

  it("is the only active technician on this affaire when no name was said", () => {
    const technicians = [
      technician("a", "Léa Martin", { current_project_id: PROJECT }), technician("b", "Hugo Petit", { current_project_id: PROJECT, is_active: false }),
    ];
    expect(matchDictatedTechnician(undefined, technicians, PROJECT)).toBe("a");
  });

  it("is nobody when no name was said and several technicians are on this affaire", () => {
    const technicians = [technician("a", "Léa Martin", { current_project_id: PROJECT }), technician("b", "Hugo Petit", { current_project_id: PROJECT })];
    expect(matchDictatedTechnician("", technicians, PROJECT)).toBeNull();
  });
});
