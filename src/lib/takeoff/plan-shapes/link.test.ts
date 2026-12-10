import { describe, expect, it } from "vitest";

import { PLAN_SHAPE_POSTE_UNITS, planShapeLinkPostes, type PlanShapeLinkPoste } from "./link";

// Fictional postes of a list: two counted in pieces, one in metres, one in m².
const POSTES: PlanShapeLinkPoste[] = [
  { itemId: "A0000000-0000-4000-8000-000000000001", label: "Regard EU 40 × 40", sectionPath: ["Réseaux extérieurs"], expectedUnit: "u" },
  { itemId: "a0000000-0000-4000-8000-000000000002", label: "Canalisation PVC Ø100", sectionPath: ["Réseaux extérieurs"], expectedUnit: "ml" },
  { itemId: "a0000000-0000-4000-8000-000000000003", label: "Siphon de sol", sectionPath: ["Sanitaires", "Étage"], expectedUnit: "u" },
  { itemId: "a0000000-0000-4000-8000-000000000004", label: "Carrelage", sectionPath: ["Revêtements"], expectedUnit: "m²" },
];
const ids = (postes: PlanShapeLinkPoste[]) => postes.map((poste) => poste.label);

describe("the postes a shape may be linked to", () => {
  it("offers every poste whatever its unit, the poste shown first, then the list's order", () => {
    expect(ids(planShapeLinkPostes(POSTES, { shown: "a0000000-0000-4000-8000-000000000003" })))
      .toEqual(["Siphon de sol", "Regard EU 40 × 40", "Canalisation PVC Ø100", "Carrelage"]);
  });

  it("leaves out the postes whose plan was sent to the estimate, whatever the case of their identity", () => {
    expect(ids(planShapeLinkPostes(POSTES, { shown: null, sent: ["a0000000-0000-4000-8000-000000000001"] })))
      .toEqual(["Canalisation PVC Ø100", "Siphon de sol", "Carrelage"]);
  });

  it("narrows to every word typed, on the designation and the sections, without case or accents", () => {
    expect(ids(planShapeLinkPostes(POSTES, { shown: null, query: "reseaux  REGARD" }))).toEqual(["Regard EU 40 × 40"]);
    expect(ids(planShapeLinkPostes(POSTES, { shown: null, query: "etage" }))).toEqual(["Siphon de sol"]);
    expect(planShapeLinkPostes(POSTES, { shown: null, query: "toiture" })).toEqual([]);
  });

  it("offers the counted units first for a poste created from a shape, then a length and m²", () => {
    expect(PLAN_SHAPE_POSTE_UNITS).toEqual(["u", "pce", "ens", "lot", "m", "m²"]);
  });
});
