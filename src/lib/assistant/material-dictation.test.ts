import { describe, expect, it } from "vitest";

import { checkDictatedLines, matchDictatedTechnician } from "./material-dictation";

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
