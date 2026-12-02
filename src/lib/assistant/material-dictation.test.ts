import { describe, expect, it } from "vitest";

import { checkDictatedLine, foundInRequest, matchDictatedTechnician } from "./material-dictation";

const REQUEST = "12 coudes cuivre 42, 6 vannes DN 50, 30,5 mètres de tube 42 x 1,5 pour jeudi, urgent, pour L. Martin";

describe("a value proposed by the model is found in what was said", () => {
  it.each([
    ["a number glued to its unit", "30", "tube de 30m"],
    ["a decimal with a comma", "30,5", REQUEST],
    ["a size with its letters, whatever the case and spaces", "dn50", REQUEST],
    ["a size whose cross the model wrote without spaces", "42x1,5", REQUEST],
    ["a size written with the multiplication sign", "42 x 1,5", "tube 42×1,5"],
    ["a number at the very start", "12", REQUEST],
    ["a number before a non-breaking space", "6", "6 vannes"],
    ["a size in letters that is a whole word", "inox", "tube inox de 30 m"],
    ["a size whose letters stand against its digits", "M10", "20 tiges M10"],
  ])("%s", (_case, value, request) => {
    expect(foundInRequest(value, request)).toBe(true);
  });

  it.each([
    ["a digit that only exists inside a larger number", "2", REQUEST],
    ["the integer part of a decimal", "30", REQUEST],
    ["the decimal part of a decimal", "5", "tube 1,5"],
    ["a number written in words", "12", "douze coudes cuivre"],
    ["two numbers that only touch once spaces are dropped", "126", "coudes 12 6 vannes"],
    ["a size with another decimal separator", "42x1.5", REQUEST],
    ["an empty value", " ", REQUEST],
    ["a letter inside a word", "M", "30 mètres de tube"],
    ["the start of a word", "Cu", "30 coudes cuivre"],
    ["letters across two words", "s c", "12 coudes cuivre"],
  ])("not %s", (_case, value, request) => {
    expect(foundInRequest(value, request)).toBe(false);
  });
});

describe("a dictated line", () => {
  it("is sure when its quantity and its size are both found", () => {
    expect(checkDictatedLine({ quantity: 30.5, dimension: "42×1,5" }, REQUEST)).toEqual({ quantity: "found", dimension: "found" });
  });

  it("asks to check a quantity said in words and a size that was not said", () => {
    expect(checkDictatedLine({ quantity: 12, dimension: "DN 40" }, "douze coudes DN 50"))
      .toEqual({ quantity: "not_found", dimension: "not_found" });
  });

  it("says when the quantity is missing and the line has no size", () => {
    expect(checkDictatedLine({ quantity: null, dimension: null }, REQUEST)).toEqual({ quantity: "missing", dimension: "none" });
  });

  it("finds a decimal quantity written with a point", () => {
    expect(checkDictatedLine({ quantity: 2.25, dimension: null }, "2.25 m de gaine")).toEqual({ quantity: "found", dimension: "none" });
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
