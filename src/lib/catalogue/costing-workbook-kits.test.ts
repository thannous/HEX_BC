import { describe, expect, it } from "vitest";

import { matchWorkbookLaborRole, readWorkbookKits } from "@/lib/catalogue/costing-workbook-kits";

/**
 * Failure modes guarded here (kits of the costing workbook read as ouvrages):
 *  1. a line's hours are stored per unit where an ouvrage line holds them for its quantity, or a float leaks into
 *     the three decimals of the column (0.24200000000000002);
 *  2. a line whose hours for its quantity do not fit three decimals is rounded silently, and an engine 3 estimate
 *     refuses the ouvrage later without the office knowing why;
 *  3. a kit without lines, a line of a kit the sheet does not list, or a duplicate kit is dropped silently;
 *  4. a dimension is lost from a line's title, or repeated when the designation already has it;
 *  5. a labour type is paid at the wrong role, or at one of two roles it could name.
 */

const KITS = [
  ["Fiab", "ID_kit", "ID_comp_ref", "Désignation", "U", "Famille", "Matériau", "Note kit", "Statut", "État chiffrage"],
  [0, "K_TUB_15", "TUB.F.15", "Tuyauterie fictive DN15", "ml", "Tuyauterie", "Inox fictif", "Kit d’essai", "Actif", "A_VALIDER"],
  [0, "K_VIDE", null, "Kit sans ligne", "U", null, null, null, "Brouillon", "BLOQUANT_KIT_VIDE"],
  [0, "K_TUB_15", null, "Doublon", "ml", null, null, null, "Actif", null],
];

const LINES = [
  ["Fiab", "ID_kit", "ID_comp", "Désignation", "Dimension", "Qte", "U", "PR. FO", "Type FO", "K FO", "PRT FO", "h MO", "Type MO", "K MO"],
  [9, "K_TUB_15", "TUB.F.15", "Tube - Inox fictif", "DN15", 1.1, "ml", 1.97, "I4L", 1, 2.17, 0.22, "MON", 1],
  [0, "K_TUB_15", "MAN.F.15", "Manchon DN15 - Inox fictif", "DN15", 0.15, "U", 0, "I6L", 1.05, 0, 0.1, "SOU", 1],
  [0, "K_TUB_15", "COU.F.15", "Coude - Inox fictif", "DN15", 1.1, 0, 0.005, null, 1, 0, 0.495, "MON", 1],
  [0, "K_ABSENT", "X.1", "Ligne orpheline", null, 1, "U", 1, null, 1, 1, 0, null, 1],
];

describe("readWorkbookKits", () => {
  it("distinguishes an explicit K FO from the default for an empty cell", () => {
    const header = ["ID_kit", "ID_comp", "Désignation", "Qte", "K FO"];
    const lines = [1, null, " ", "1,05", 0].map((cell) => ["K_TUB_15", "TUB.F.15", "Tube fictif", 1, cell]);
    const { kits } = readWorkbookKits({ kits: KITS, kitLines: [header, ...lines] });
    expect(kits[0].lines.map((line) => [line.k_fo, line.k_fo_manual])).toEqual([
      [1, true], [1, false], [1, false], [1.05, true], [0, true],
    ]);
  });

  it("reads a kit and its lines as an ouvrage holds them (1, 4)", () => {
    const { kits } = readWorkbookKits({ kits: KITS, kitLines: LINES });
    expect(kits).toHaveLength(1);
    expect(kits[0]).toMatchObject({
      row: 2, code: "K_TUB_15", name: "Tuyauterie fictive DN15", unit: "ml", description: "Tuyauterie · Inox fictif · Kit d’essai",
      status: "Actif", state: "A_VALIDER",
    });
    expect(kits[0].lines.map(({ row, component_code, title, unit, quantity, unit_cost_cents, rounded_from, k_fo, labor_type, hours_per_unit, h_mo, hours_inexact }) =>
      ({ row, component_code, title, unit, quantity, unit_cost_cents, rounded_from, k_fo, labor_type, hours_per_unit, h_mo, hours_inexact }))).toEqual([
      { row: 2, component_code: "TUB.F.15", title: "Tube - Inox fictif DN15", unit: "ml", quantity: 1.1, unit_cost_cents: 197, rounded_from: null,
        k_fo: 1, labor_type: "MON", hours_per_unit: 0.22, h_mo: 0.242, hours_inexact: false },
      { row: 3, component_code: "MAN.F.15", title: "Manchon DN15 - Inox fictif", unit: "u", quantity: 0.15, unit_cost_cents: 0, rounded_from: null,
        k_fo: 1.05, labor_type: "SOU", hours_per_unit: 0.1, h_mo: 0.015, hours_inexact: false },
      // 1.1 × 0.495 h = 0.5445 h: rounded to 0.545 h, which an engine 3 estimate cannot divide back exactly (2).
      { row: 4, component_code: "COU.F.15", title: "Coude - Inox fictif DN15", unit: null, quantity: 1.1, unit_cost_cents: 1, rounded_from: 0.005,
        k_fo: 1, labor_type: "MON", hours_per_unit: 0.495, h_mo: 0.545, hours_inexact: true },
    ]);
  });

  it("lists the kits and lines it cannot read as an ouvrage (3)", () => {
    const { issues } = readWorkbookKits({ kits: KITS, kitLines: LINES });
    expect(issues.map(({ sheet, row, kit_code, reason }) => [sheet, row, kit_code, reason])).toEqual([
      ["Kits", 4, "K_TUB_15", "duplicate_kit"],
      ["Kits_Lignes", 5, "K_ABSENT", "line_without_kit"],
      ["Kits", 3, "K_VIDE", "kit_without_lines"],
    ]);
  });

  it("leaves out a kit one of whose lines it cannot read, never imports it shortened", () => {
    const header = ["ID_kit", "ID_comp", "Désignation", "Qte", "h MO"];
    const kits = [["ID_kit", "Désignation"], ["K_TUB_15", "Tuyauterie fictive"], ["K_TUB_20", "Tuyauterie fictive 20"]];
    const lines = [header, ["K_TUB_15", "TUB.F.15", "Tube", 1, 0.2], ["K_TUB_15", "MAN.F.15", "Manchon", "#N/A", 0.1],
      ["K_TUB_20", "TUB.F.20", "Tube", 1, 0.2], ["K_TUB_20", "COU.F.20", "Coude", 1, "#N/A"],
      ["K_TUB_25", "TUB.F.25", "Tube", 1, 0.2]];
    const reading = readWorkbookKits({ kits: [...kits, ["K_TUB_25", "Tuyauterie fictive 25"]], kitLines: lines });
    expect(reading.kits.map((kit) => kit.code)).toEqual(["K_TUB_25"]);
    expect(reading.issues.map(({ sheet, row, kit_code, reason }) => [sheet, row, kit_code, reason])).toEqual([
      ["Kits_Lignes", 3, "K_TUB_15", "quantity_unreadable"],
      ["Kits_Lignes", 5, "K_TUB_20", "number_unreadable"],
      ["Kits", 2, "K_TUB_15", "kit_with_unreadable_lines"],
      ["Kits", 3, "K_TUB_20", "kit_with_unreadable_lines"],
    ]);
  });

  it("says which sheet lacks its headers", () => {
    expect(readWorkbookKits({ kits: [["Kit"]], kitLines: LINES }).missing_headers).toEqual([{ sheet: "Kits", headers: ["ID_kit", "Désignation"] }]);
  });
});

describe("matchWorkbookLaborRole", () => {
  const roles = [{ id: "r1", name: "Monteur" }, { id: "r2", name: "Soudeur" }, { id: "r3", name: "Plombier" }, { id: "r4", name: "Calorifugeur" }];

  it("finds the role a labour type names or abbreviates, and none when two could be meant (5)", () => {
    expect(matchWorkbookLaborRole("MON", roles)?.id).toBe("r1");
    expect(matchWorkbookLaborRole("SOU", roles)?.id).toBe("r2");
    expect(matchWorkbookLaborRole("PLB", roles)?.id).toBe("r3");
    expect(matchWorkbookLaborRole("CAL", roles)?.id).toBe("r4");
    expect(matchWorkbookLaborRole("ENC", roles)).toBeNull();
    expect(matchWorkbookLaborRole("MON", [...roles, { id: "r5", name: "Monteur-levageur" }])).toBeNull();
    expect(matchWorkbookLaborRole("monteur", [...roles, { id: "r5", name: "Monteur-levageur" }])?.id).toBe("r1");
  });
});
