import { describe, expect, it } from "vitest";

import { readIfc } from "./ifc";
import { ifcFile, ifcSystemProperties, networksIfc } from "./ifc.test-utils";
import { ifcQuantities, ifcQuantitiesCsv } from "./ifc-quantities";
import { ifcShownBounds, ifcShownGroups } from "./ifc-view";

describe("périmètre du relevé IFC", () => {
  it.each(["IFC4", "IFC2X3"] as const)("isole les réseaux, les absents et les affectations multiples en %s", async (schema) => {
    const model = await readIfc(networksIfc({ schema }));
    expect(model.counted).toBe(5);
    const { items, byElement } = model.networks!;
    expect(items).toHaveLength(5);
    expect(items.find(row => row.name === "Eau froide du jardin")).toMatchObject({ abbreviation: "JAR", source: "IfcSystem" });
    expect(items.find(row => row.name === "Boucle test")).toMatchObject({ abbreviation: "BCL", source: "Nom du système" });
    if (schema === "IFC4") expect(items.find(row => row.name === "Sprinkler atelier")).toMatchObject({
      source: "IfcDistributionSystem", predefined: "FIREPROTECTION",
    });
    expect([...byElement.values()].map(ids => ids.length).sort()).toEqual([0, 1, 1, 1, 2]);
    expect(model.rows.map(row => [items[row.network!].name, row.count, row.length])).toEqual(expect.arrayContaining([
      ["Eau froide du jardin", 1, 1], ["Sprinkler atelier", 1, 2],
      ["Sans réseau", 1, 3], ["Plusieurs réseaux", 1, 4], ["Boucle test", 1, 5],
    ]));
    expect(ifcQuantities(model, { storey: null, shown: [] }).totals).toEqual({ elements: 5, length: 15 });
  });

  it("filtre ensemble le dessin, les types, les totaux et le CSV même au-delà de la limite des types", async () => {
    const model = await readIfc(networksIfc(), { limits: { maxRows: 1 } });
    expect(model.truncated.rows).toBe(true);
    const filter = { networks: model.networks!.items.map(row => row.name === "Sprinkler atelier"), storey: 0, shown: [] };
    const kept = ifcQuantities(model, filter);
    expect(kept.totals).toEqual({ elements: 1, length: 2 });
    expect(kept.classes[0].count).toBe(1);
    expect(ifcQuantities(model, { ...filter, shown: [false] }).rows).toEqual([]);
    expect(ifcQuantities(model, { ...filter, storey: -1 }).rows).toEqual([]);
    const mesh = model.mesh!;
    const drawn = ifcShownGroups(mesh, filter);
    expect(drawn.filter(Boolean)).toHaveLength(1);
    const box = ifcShownBounds(mesh, drawn)!;
    expect(box.max[1] - box.min[1]).toBeCloseTo(2);
    const csv = ifcQuantitiesCsv(model, filter);
    expect(csv).toContain("Sprinkler atelier");
    expect(csv).not.toMatch(/jardin|Boucle|Plusieurs|Sans réseau/);
    expect(csv.trim().split("\n")).toHaveLength(2);
  });

  it.each(["IFC4", "IFC2X3"] as const)("suit les appartenances des ports ou du type sans compter les ports en %s", async schema => {
    const model = await readIfc(ifcFile(ifc => {
      const place = ifc.placement([0, 0, 0]), four = schema === "IFC4";
      const pipe = () => ifc.element(four ? "IFCPIPESEGMENT" : "IFCFLOWSEGMENT", { name: "Tube", placement: place, more: four ? ["$"] : [] });
      const direct = pipe(), indirect = pipe(), byType = pipe(), mixed = pipe();
      const ports = ifc.ports(indirect, place, [[0, 0, 0], [0, 0, 1000]]);
      const shared = ifc.ports(mixed, place, [[0, 0, 0], [0, 0, 1000]]);
      const type = ifc.type("IFCPIPESEGMENTTYPE", "Tube atelier", [byType]);
      const link = (name: string, members: string[]) => {
        const system = ifc.add(`IFCSYSTEM(${ifc.guid()},${ifc.owner},'${name}',$,$)`);
        ifc.add(`IFCRELASSIGNSTOGROUP(${ifc.guid()},${ifc.owner},$,$,(${members.join(",")}),$,${system})`);
      };
      link("Incendie", [direct, ...ports, shared[0], type]);
      link("Remplissage", [shared[1]]);
    }, { schema }));
    expect(model.counted).toBe(4);
    const kept = (name: string) => ifcQuantities(model, { storey: null, shown: [], networks: model.networks!.items.map(n => n.name === name) }).totals.elements;
    expect(kept("Incendie")).toBe(3);
    expect(kept("Plusieurs réseaux")).toBe(1);
    expect(kept("Sans réseau")).toBe(0);
  });

  it("distingue deux réseaux homonymes et les longues propriétés avant toute troncature", async () => {
    const name = "a".repeat(200);
    const model = await readIfc(ifcFile(ifc => {
      for (const [label, code] of [["Circuit 1", "BLE"], ["Circuit 1", "ROU"], [name + "A", "A"], [name + "B", "A"]]) {
        const id = ifc.element("IFCPIPESEGMENT", { name: "Tube", placement: ifc.placement([0, 0, 0]) });
        ifcSystemProperties(ifc, [id], { "System Name": label, "System Abbreviation": code });
      }
    }));
    expect(model.networks!.items).toHaveLength(4);
    expect(model.networks!.items.filter(item => item.name === "Circuit 1").map(row => row.abbreviation)).toEqual(["BLE", "ROU"]);
    expect(model.networks!.items.some(item => item.name === name + "B")).toBe(true);
  });

  it("lit les champs explicites, sans déduire un réseau du nom d’un objet ni d’un groupe quelconque", async () => {
    const model = await readIfc(ifcFile(ifc => {
      const pipe = (objectType: string) => ifc.element("IFCPIPESEGMENT", { name: "Arrosage", objectType, placement: ifc.placement([0, 0, 0]), more: ["$"] });
      const plain = pipe("Tube de drainage");
      const group = ifc.add(`IFCGROUP(${ifc.guid()},${ifc.owner},'Lot test',$,$)`);
      ifc.add(`IFCRELASSIGNSTOGROUP(${ifc.guid()},${ifc.owner},$,$,(${plain}),$,${group})`);
      ifcSystemProperties(ifc, [pipe("Tube")], { "Nom du système": "=Circuit", "Classification du système": "Autre" });
      ifcSystemProperties(ifc, [pipe("Tube")], { "Abréviation du système": "ABL" });
      ifcSystemProperties(ifc, [pipe("Tube")], { "System Type": "Alimentation" });
      ifcSystemProperties(ifc, [pipe("Tube")], { "Classification du système": "Air neuf" });
      pipe("System Name: Eau de ville");
    }));
    expect(model.networks!.items.map(row => row.name).sort()).toEqual(["=Circuit", "ABL", "Air neuf", "Alimentation", "Eau de ville", "Sans réseau"]);
    expect(ifcQuantitiesCsv(model, { storey: null, shown: [] })).toContain("'=Circuit");
  });
});
