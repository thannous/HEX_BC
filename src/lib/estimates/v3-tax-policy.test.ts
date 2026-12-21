import { describe, expect, it } from "vitest";
import { findV3TaxRateIssues } from "./v3-tax-policy";

const allowed = [2000, 550];
const version = { contractor_role: "subcontractor", tax_rate_bp: 0 };
const line = { item_type: "line", pricing_status: "priced", title: "Essais", id: "a", tax_rate_bp: 0 };

describe("Taux enregistrés du moteur 3", () => {
  it("accepte les taux mixtes en autoliquidation et conserve la liste de l’entreprise", () => {
    const lines = [line, { ...line, id: "b", tax_rate_bp: 2000 }, { ...line, id: "c", tax_rate_bp: null }];
    expect(findV3TaxRateIssues(version, lines, allowed)).toEqual([]);
    expect(allowed).toEqual([2000, 550]);
    expect(lines.map(l => l.tax_rate_bp)).toEqual([0, 2000, null]);
  });

  it("identifie seulement les lignes chiffrées à un taux retiré, même en autoliquidation", () => {
    const retired = { ...line, tax_rate_bp: 1960 };
    expect(findV3TaxRateIssues(version, [
      retired, { ...retired, id: "b", pricing_status: "not_priced" },
      { ...retired, id: "c", item_type: "section" }, { ...line, id: "d" },
    ], allowed)).toEqual([{ id: "a", title: "Essais", rateBp: 1960 }]);
  });

  it.each(["principal", null, undefined])("exige un zéro autorisé hors autoliquidation (%s)", (role) => {
    const ordinary = { ...version, contractor_role: role };
    expect(findV3TaxRateIssues(ordinary, [line], allowed)).toHaveLength(1);
    expect(findV3TaxRateIssues(ordinary, [line], [0, ...allowed])).toEqual([]);
  });
});
