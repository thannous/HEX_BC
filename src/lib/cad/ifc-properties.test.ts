import { describe, expect, it } from "vitest";

import { readIfc } from "./ifc";
import { ifcSizeOfText, ifcTubeOfText, numberedTypes, withoutElementNumber } from "./ifc-properties";
import { ifcFile, ifcText, type IfcWriter } from "./ifc.test-utils";

/** Properties written as they stand: « IFCREAL(125.) », with or without a unit. */
function properties(ifc: IfcWriter, element: string, fields: Record<string, string>) {
  const members = Object.entries(fields).map(([name, value]) => ifc.add(`IFCPROPERTYSINGLEVALUE(${ifcText(name)},$,${value})`));
  const set = ifc.add(`IFCPROPERTYSET(${ifc.guid()},${ifc.owner},'Atelier',$,(${members.join(",")}))`);
  ifc.add(`IFCRELDEFINESBYPROPERTIES(${ifc.guid()},${ifc.owner},$,$,(${element}),${set})`);
}
const box = (ifc: IfcWriter, x: number, y: number, z: number) => ifc.shape([ifc.box(x, y, z)], "Brep");
const pipe = (ifc: IfcWriter, objectType: string, shape?: string) => ifc.element("IFCPIPESEGMENT", { name: "Tronçon", objectType, placement: ifc.placement([0, 0, 0]), shape });
const rowsOf = async (build: (ifc: IfcWriter) => void) => (await readIfc(ifcFile(build))).rows.map(({ type, section, nominal, count, length, lengths, stated, approximate, repeated }) =>
  ({ type, section, nominal, count, length: Math.round(length * 1000) / 1000, lengths, stated, approximate, repeated }));

describe("ifcSizeOfText", () => {
  it.each([
    ["25 mmø", [25], true], ["DN 25", [25], true], ["ø125", [125], true], ["400x200", [400, 200], false], ["200 mm x 400 mm", [400, 200], false], ["2,5 cm", [25], true],
  ])("reads « %s »", (text, section, nominal) => expect(ifcSizeOfText(text)).toEqual({ section, nominal }));

  it("reads nothing in a number alone, an inch or a transition", () => {
    for (const text of ["25", "1\"", "25 mmø-20 mmø", "Grande", ""]) expect(ifcSizeOfText(text)).toBeUndefined();
  });

  it("reads a tube by its diameter and its wall, never two sides", () => {
    expect(ifcTubeOfText("16 x 1.5")).toEqual({ section: [16], nominal: false });
    expect(ifcTubeOfText("60 x 60")).toBeUndefined();
  });
});

describe("the names of types", () => {
  it("drops the number of the element an older export adds", () => {
    expect(withoutElementNumber("Tuyaux:Cuivre:540160")).toBe("Tuyaux:Cuivre");
    expect(withoutElementNumber("Radiateur:600x900")).toBe("Radiateur:600x900");
    expect(withoutElementNumber("Radiateur:12345")).toBe("Radiateur:12345");
  });

  it("puts together elements numbered one by one, not models told apart by their size", () => {
    const numbered = Array.from({ length: 10 }, (_, index) => `Élément personnalisé ${40 + index}`), models = [300, 400, 500, 600, 700, 800, 900, 1000].map((size) => `Radiateur ${size}`);
    const names = numberedTypes([...numbered, ...models]);
    expect(new Set(numbered.map((name) => names.get(name)))).toEqual(new Set(["Élément personnalisé"]));
    expect(models.some((name) => names.has(name))).toBe(false);
    expect(numberedTypes(Array.from({ length: 60 }, (_, index) => `Radiateur ${300 + 50 * index}`)).size).toBe(0);
    expect(numberedTypes(Array.from({ length: 60 }, (_, index) => `Élément ${1000 + 37 * index}`)).size).toBe(60);
    expect(numberedTypes(Array.from({ length: 150_000 }, (_, index) => `Élément ${index + 1}`)).size).toBe(150_000);
  });
});

describe("readIfc and the properties", () => {
  it("reads the size and the run a file only writes, in the unit it gives", async () => {
    const rows = await rowsOf((ifc) => {
      const millimetre = ifc.add("IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)");
      properties(ifc, pipe(ifc, "A"), { Size: "IFCLABEL('25 mm\\X2\\00F8\\X0\\'),$", Length: "IFCLENGTHMEASURE(1830.),$" });
      properties(ifc, pipe(ifc, "B"), { D: `IFCREAL(125.),${millimetre}`, Longueur: `IFCREAL(500.),${millimetre}` });
      // Neither number says its unit: it may be in feet.
      properties(ifc, pipe(ifc, "C"), { Diameter: "IFCREAL(0.082),$", Length: "IFCREAL(6.),$" });
    });
    expect(rows).toMatchObject([
      { type: "A", section: [25], nominal: true, length: 1.83, lengths: 1, stated: 1 },
      { type: "B", section: [125], length: 0.5, lengths: 1, stated: 1 },
      { type: "C", section: null, length: 0, lengths: 0 },
    ]);
  });

  it("believes a run it can check on the shape, and measures it otherwise", async () => {
    const rows = await rowsOf((ifc) => {
      properties(ifc, pipe(ifc, "Juste", box(ifc, 1200, 50, 50)), { Length: "IFCLENGTHMEASURE(1201.),$" });
      properties(ifc, pipe(ifc, "Côté", box(ifc, 1200, 50, 50)), { Length: "IFCLENGTHMEASURE(50.),$" });
    });
    expect(rows).toMatchObject([{ type: "Côté", length: 1.2, stated: 0, approximate: 1 }, { type: "Juste", length: 1.201, stated: 1, approximate: 0 }]);
  });

  it("names numbered elements by what their properties call them", async () => {
    const rows = await rowsOf((ifc) => {
      for (let index = 0; index < 8; index += 1) properties(ifc, pipe(ifc, `Élément ${index + 1}`), { Nom: `IFCLABEL('${index < 6 ? "Tube" : "Manchon"}'),$` });
    });
    expect(rows.map(({ type, count }) => [type, count])).toEqual([["Manchon", 2], ["Tube", 6]]);
  });

  it("says when an element is drawn over the same one", async () => {
    const rows = await rowsOf((ifc) => { for (let index = 0; index < 2; index += 1) pipe(ifc, "Double", box(ifc, 1200, 50, 50)); });
    expect(rows).toMatchObject([{ count: 2, repeated: 1 }]);
  });
});
