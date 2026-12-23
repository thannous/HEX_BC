import { describe, expect, it } from "vitest";

import { isSurveyedModel, modelSurveySheet } from "./model-survey";

const SURVEY = {
  objects: [
    { name: "Coude acier", kind: "fitting", nature: "", count: 64 },
    { name: "Té acier", kind: "fitting", nature: "", count: 21 },
    { name: "Bouche soufflage", kind: "object", nature: "", count: 40 },
    { name: "Radiateur panneau - 600x900", kind: "object", nature: "", count: 12 },
  ],
  runs: [
    { network: "Eau chaude", nature: "Canalisation", size: "Ø 26,9 mm", length: 30, approximate: false },
    { network: "Eau froide", nature: "Canalisation", size: "Ø 26,9 mm", length: 20, approximate: false },
  ],
} satisfies Parameters<typeof modelSurveySheet>[0];
const names = (label: string, unit: string | null) => modelSurveySheet(SURVEY, { label, unit }).csv.trim().split("\r\n").slice(1).map((line) => line.split(";").slice(0, 3).join(" ").replace(/\s+/g, " ").trim());

describe("modelSurveySheet", () => {
  it("keeps the lines in the poste's unit, the closest to its name first", () => {
    expect(names("Fourniture de radiateurs acier", "U")).toEqual(["Radiateur panneau - 600x900", "Coude acier", "Té acier", "Bouche soufflage"]);
    expect(names("Distribution eau froide", "ml")).toEqual(["Canalisation Eau froide", "Canalisation Eau chaude"]);
  });

  it("keeps them all for a poste without a unit, none for one it cannot measure", () => {
    expect(modelSurveySheet(SURVEY, { label: "", unit: null }).lines).toBe(6);
    expect(modelSurveySheet(SURVEY, { label: "Isolation", unit: "m²" }).lines).toBe(0);
  });
});

it("knows the originals whose quantities are read", () => {
  expect(["Plan.DWG", "a.dxf", "b.ifc", "c.rvt", "d.pdf", "e.dwg.pdf"].map(isSurveyedModel)).toEqual([true, true, true, false, false, false]);
});
