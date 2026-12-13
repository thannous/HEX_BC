import { describe, expect, it } from "vitest";
import { buildTriage, identify } from "@/lib/affaires/dce-triage";
import { presentRow } from "./dce-presentation";
import { planReadingOrder } from "./dce-plan-reading";

const scope = ["Lot 21 · Plomberie"];
function present(paths: string[]) {
  const files = paths.map((path, i) => ({ path, parts: [String(i).padStart(64, "0")], size: 12 }));
  return buildTriage(
    files,
    paths.map((path) => identify(path)),
  ).rows.map((row) => presentRow(row, scope));
}

describe("Ordre de lecture des plans", () => {
  it("places general and schematic drawings before sheets, parts, details and ambiguous drawings", () => {
    const rows = present([
      "Lot 21 Plomberie/SLD/Skid Details.dwg",
      "Lot 21 Plomberie/Plans généraux/Level 1 Layout Sheet 10 of 12.pdf",
      "Lot 21 Plomberie/Plans généraux/Level 1 Layout Sheet 2 of 12.pdf",
      "Lot 21 Plomberie/Plans généraux/101.pdf",
      "Lot 21 Plomberie/Eau froide - synoptique.pdf",
      "Lot 21 Plomberie/Coupe A-A.pdf",
      "Lot 21 Plomberie/Plans/Repère.pdf",
      "Lot 21 Plomberie/Plan partie B.pdf",
      "Lot 21 Plomberie/Plans généraux/Plan partiel.pdf",
    ]);
    const result = planReadingOrder(
      rows,
      scope,
      rows.map((r) => r.decision),
    );
    expect(result.map((r) => r.index)).toEqual([3, 4, 2, 1, 7, 8, 5, 0, 6]);
    expect(result.map((r) => r.group)).toEqual([
      "Plans d’ensemble",
      "Schémas de principe",
      "Plans par niveau ou zone",
      "Plans par niveau ou zone",
      "Plans par niveau ou zone",
      "Plans par niveau ou zone",
      "Détails et coupes",
      "Détails et coupes",
      "Plans à situer",
    ]);
    expect(rows[0].group).toBe("Pièces des lots sélectionnés");
  });

  it("keeps context and chosen plans, skips written pieces, other lots, rejected plans and linked images", () => {
    const rows = present([
      "Lot 21 Plomberie/Water Services General Layout.dwg",
      "Lot 21 Plomberie/Water Services General Layout.pdf",
      "Lot 22 Ventilation/Plan général.pdf",
      "Lot 21 Plomberie/Plans/Planning général.pdf",
      "Lot 21 Plomberie/Plans/DCE - Note de calcul.pdf",
      "Lot 21 Plomberie/Plans/Logo.png",
      "Lot 21 Plomberie/SLD/Schéma.pdf",
      "Lot 21 Plomberie/Plans/Plan général.xlsx",
      "Archi/GA - FIRST FLOOR PLAN.pdf",
      "Lot 21 Plomberie/Plans/WTR_L2_N.pdf",
      "Lot 21 Plomberie/Drain SLD.pdf",
    ]);
    const values = rows.map((r) => r.decision);
    values[6] = "skip";
    const plans = planReadingOrder(rows, scope, values);
    expect(plans.map((p) => p.index)).toEqual([1, 0, 10, 8, 9]);
    expect(plans[3].group).toBe("Repères du projet");
    values[2] = "keep";
    expect(planReadingOrder(rows, scope, values).some((r) => r.index === 2)).toBe(true);
    expect(
      planReadingOrder(
        rows,
        ["Lot 22 · Ventilation"],
        rows.map(() => "reference"),
      ).map((p) => p.index),
    ).toEqual([2, 8]);
  });

  it("shows a single non-excluded representative per fingerprint and retains distinct revisions", () => {
    const rows = present(["Plan de masse rev A.pdf", "Copie plan de masse.pdf", "Plan de masse rev B.pdf"]);
    rows[1].copy = 0;
    expect(planReadingOrder(rows, [], ["review", "review", "review"]).map((r) => r.index)).toEqual([0, 2]);
    expect(planReadingOrder(rows, [], ["skip", "keep", "review"]).map((r) => r.index)).toEqual([1, 2]);
  });
});
