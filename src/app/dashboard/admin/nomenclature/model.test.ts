import { describe, expect, it } from "vitest";

import { codeSuggestions, defaults, namingInput, preview, suggestCode } from "./model";

const settings = {
  tenantId: "a9370000-0000-4000-8000-000000000101", revision: 0, issuer: "XYZ",
  options: defaults, codes: {}, amendments: {},
};

describe("Nomenclature", () => {
  it("uses separate yearly series and a distinct DEV for each amendment", () => {
    const counters = { DEV: 3, COM: 27 };
    expect(preview("order", settings, "2612", counters).filename).toBe("XYZ-COM-2612-28_ORION_TUBEX.pdf");
    expect(preview("quote", settings, "2612", counters).filename).toBe("XYZ-DEV-2612-4_ORION_BATI_PLOMBERIE_V2.pdf");
    expect(preview("amendment", settings, "2701", {}).filename).toBe("XYZ-DEV-2701-1_ORION_BATI_AVT_1_PLOMBERIE_V2.pdf");
    expect(counters).toEqual({ DEV: 3, COM: 27 });
  });
  it("reserves suggestions within a category even before applying them", () => {
    const { suggestions } = codeSuggestions(["Étalon", "Etalonnage", "Forges Générales"].map((name, i) =>
      ({ name, id: String(i), kind: "supplier" })), "supplier", { "supplier:7": "ETALON", "customer:8": "ETALO2" },
      { target: 6, maximum: 6, automatic: true });
    expect([...suggestions.values()]).toEqual(["ETALO2", "ETALO3", "FG2"]);
  });
  it("uses the full normalized name up to the maximum and prioritizes the project reference", () => {
    const rules = { automatic: true, target: 6, maximum: 10 };
    expect(suggestCode("SAS Azur Métal", rules)).toBe("AZURMETAL");
    expect(suggestCode("SAS Azur", { ...rules, ignoreLegal: false })).toBe("SASAZUR");
    expect(suggestCode("Richardson", rules)).toBe("RICHARDSON");
    expect(suggestCode("Point.P", rules)).toBe("POINTP");
    expect(suggestCode("Azur Métal", { ...rules, preferFull: false })).toBe("AM");
    expect(suggestCode("Chantier", rules, "SA-260001")).toBe("SA-260001");
    expect(suggestCode("Chantier", rules, "  ")).toBe("CHANTIER");
    expect(suggestCode("Frans Bonhomme", rules)).toBe("FB");
  });
  it("does not reserve unused suggestions of already coded records", () => {
    const { suggestions } = codeSuggestions([
      { id: "1", name: "Azur Métal", kind: "supplier" },
      { id: "2", name: "Azur Métal SAS", kind: "supplier" },
    ], "supplier", { "supplier:1": "FOUR1" }, { automatic: true, maximum: 10, target: 6 });
    expect(suggestions.get("supplier:2")).toBe("AZURMETAL");
  });
  it("normalizes names and keeps the company and entity formats separate", () => {
    expect(suggestCode("SAS Équipements du Centre 42")).toBe("EC42");
    expect(suggestCode("12B Ouest")).toBe("12BOUEST");
    expect(suggestCode("Peña")).toBe("PENA");
    expect(suggestCode("École 7")).toBe("ECOLE7");
    expect(namingInput.safeParse(settings).success).toBe(true);
    expect(namingInput.safeParse({ ...settings, issuer: "TOOLONG" }).success).toBe(false);
    for (const code of ["FG", "A--B", "CLIENT12345", "ABC/DEF"]) {
      expect(namingInput.safeParse({ ...settings, codes: { ["supplier:" + settings.tenantId]: code } }).success).toBe(false);
    }
  });
});
