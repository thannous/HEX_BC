import { describe, expect, it } from "vitest";

import { readDxf } from "./dxf";
import { dxfBytes, insert, layer, line, rec, type DxfFixture } from "./dxf.test-utils";
import { readIfc, type IfcModel } from "./ifc";
import { boilerRoomIfc } from "./ifc.test-utils";
import { drawingSurvey, ifcSurvey, surveyCsv, surveyVerdict } from "./survey";

const survey = (fixture: DxfFixture, limits?: { maxEntities: number }) => drawingSurvey(readDxf(dxfBytes(fixture), { limits }));
const said = ({ checks }: ReturnType<typeof drawingSurvey>) => checks.map(({ level, text }) => `${level} · ${text}`);

const PLAN: DxfFixture = {
  layers: [layer("Tuyau EU Ø100"), layer("Appareils")],
  blocks: [{ name: "LAVABO", entities: [line("0", 0, 0, 500, 0)] }],
  entities: [line("Tuyau EU Ø100", 0, 0, 6000, 0), insert("Appareils", "LAVABO", 1000, 0), insert("Appareils", "LAVABO", 3000, 0)],
};

describe("drawingSurvey", () => {
  it("gives the objects and the runs of a sound plan, and says it is one", () => {
    const result = survey(PLAN);
    expect(result.objects).toEqual([{ name: "LAVABO", kind: "object", nature: "", count: 2 }]);
    expect(result.runs).toEqual([{ network: "EU Ø100", nature: "Canalisation", size: "Ø 100 mm", length: 6, approximate: false }]);
    expect(surveyVerdict(result.checks)).toEqual({ level: "note", title: "Fichier exploitable" });
  });

  it("does not let a plan read in part be used", () => {
    expect(surveyVerdict(survey(PLAN, { maxEntities: 1 }).checks)).toMatchObject({ level: "stop" });
  });

  it("asks for the unit, and doubts one that makes a plan of ten kilometres", () => {
    expect(said(survey({ ...PLAN, header: [[9, "$ACADVER"], [1, "AC1027"]] }))).toEqual(["warn · Unité inconnue : choisissez-la pour lire les longueurs en mètres."]);
    expect(said(survey({ ...PLAN, header: [[9, "$ACADVER"], [1, "AC1027"], [9, "$INSUNITS"], [70, 6]] }))).toEqual([expect.stringMatching(/^warn · Le dessin mesure 6.000 m : vérifiez l’unité\.$/)]);
  });

  it("says what an export lost: names, networks, trade objects, diameters", () => {
    expect(said(survey({ layers: [layer("0")], entities: [line("0", 0, 0, 6000, 0)] }))).toEqual(["warn · Aucun objet nommé : le plan a sans doute été éclaté.", "warn · Aucun calque ne nomme un réseau."]);
    expect(said(survey({ ...PLAN, entities: [...PLAN.entities!, rec("ACAD_PROXY_ENTITY", [8, "0"])] }))).toEqual(["warn · 1 objet métier illisible : demandez un export AutoCAD standard."]);
    expect(said(survey({ ...PLAN, layers: [layer("EU"), layer("Appareils")], entities: [line("EU", 0, 0, 6000, 0), PLAN.entities![1]] }))).toEqual(["warn · Diamètre illisible sur 100 % des longueurs."]);
  });
});

describe("ifcSurvey", () => {
  const all = (model: IfcModel) => ({ storey: null, shown: model.classes.map(() => true) });

  it("gives the runs by network, type and size, the rest as objects, and what is missing", async () => {
    const model = await readIfc(boilerRoomIfc()), result = ifcSurvey(model, all(model));
    expect(result.objects.map(({ name, kind, count }) => [name, kind, count])).toEqual([["Coude PVC:87°", "fitting", 2], ["Lavabo:Standard", "object", 1], ["Murs", "object", 1]]);
    expect(result.runs.find(({ nature }) => nature.startsWith("Tuyau PVC"))).toEqual({ network: "Sans réseau", nature: "Tuyau PVC:Évacuation", size: "Ø 110 mm", length: expect.closeTo(6.06, 6), approximate: false });
    expect(said(result)).toEqual(["warn · Diamètre absent sur 13 % des tuyaux et gaines.", "warn · Réseau absent sur 100 % des tuyaux et gaines.", "note · Longueur mesurée sur la forme pour 13 % des tuyaux et gaines (≈)."]);
  });

  it("says how much of the runs has no length", async () => {
    const model = await readIfc(boilerRoomIfc());
    const short = { ...model, rows: model.rows.map((row) => (row.type.startsWith("Tuyau PVC") ? { ...row, length: 0, lengths: 0, approximate: 0 } : row)) };
    expect(said(ifcSurvey(short, all(short)))[0]).toBe("warn · Longueur absente sur 38 % des tuyaux et gaines.");
  });

  it("follows what is shown", async () => {
    const model = await readIfc(boilerRoomIfc());
    expect(ifcSurvey(model, { storey: 0, shown: model.classes.map((name) => name === "IfcDuctSegment") })).toMatchObject({ objects: [], runs: [{ size: "400 × 350 mm" }] });
  });
});

describe("surveyCsv", () => {
  it("writes a quantity and its unit on each line, nothing a spreadsheet would run", () => {
    expect(surveyCsv({
      objects: [{ name: "=Vanne;DN 20", kind: "object", nature: "", count: 3 }],
      runs: [{ network: "EU", nature: "Canalisation", size: "Ø 100 mm", length: 12.3446, approximate: false }, { network: "EU", nature: "Canalisation", size: "Ø 50 mm", length: 0.0001, approximate: false }],
    }).slice(1).trim().split("\r\n")).toEqual(["Désignation;Nature;Réseau;Taille;Quantité;Unité;Mesure", "Canalisation;;EU;Ø 100 mm;12,3446;m;", "\"'=Vanne;DN 20\";;;;3;u;"]);
  });
});
