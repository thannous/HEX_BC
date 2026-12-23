import { describe, expect, it } from "vitest";

import { blockFamilyNames, cadFamilies, withoutXrefPrefix } from "./block-families";
import { readDxf } from "./dxf";
import { circle, dxfBytes, insert, layer, line, type DxfFixture } from "./dxf.test-utils";

const families = (fixture: DxfFixture) => cadFamilies(readDxf(dxfBytes(fixture)));

describe("blockFamilyNames", () => {
  it("takes off the number and the view an export adds, whatever the type is made of", () => {
    expect(blockFamilyNames([
      "Bouche - Ø125-412233-RDC Services", "Bouche - Ø125-V12-RDC Services", "Nourrice - DN20-6 départs-412240-RDC Services",
      "Évaporateur - 47-69-59-84-13104383-RDC Services", "Attente - Attente-412244-RDC Services",
    ])).toEqual(["Bouche - Ø125", "Bouche - Ø125", "Nourrice - DN20-6 départs", "Évaporateur - 47-69-59-84", "Attente"]);
  });

  it("reads a view whose own name has numbers and dashes", () => {
    expect(blockFamilyNames(["Siphon - 200x200-412233-R-1 - Zone 2", "Siphon - 200x200-412234-R-1 - Zone 2"])).toEqual(["Siphon - 200x200", "Siphon - 200x200"]);
  });

  it("keeps the names of a draughtsman as they are", () => {
    const names = ["VANNE-100-PN16", "LAVABO", "Radiateur - 600-22-Blanc", "WC-12345-ABC"];
    expect(blockFamilyNames(names)).toEqual(names);
  });

  it("takes off the name of the drawing a block came with", () => {
    expect(withoutXrefPrefix("Plan de fond$0$Vanne")).toBe("Vanne");
    expect(withoutXrefPrefix("Plan de fond|Vanne")).toBe("Vanne");
    expect(withoutXrefPrefix("Prix$2")).toBe("Prix$2");
  });
});

describe("cadFamilies", () => {
  /** An export of three radiators, each with a block of its own drawn where it stands and placed at the origin. */
  const radiators = [100201, 100202, 100203];
  const base = {
    layers: [layer("Terminaux"), layer("CVC-Raccords de gaine"), layer("PLAN-ANNO-TAGS")],
    blocks: [
      ...radiators.map((id, index) => ({ name: `Radiateur - 600x900-${id}-RDC`, entities: [line("0", 1000 * index, 0, 1000 * index + 600, 0)] })),
      { name: "Coude - 90°-100301-RDC", entities: [circle("0", 0, 0, 50)] },
      { name: "Repère - 1-100401-RDC", entities: [circle("0", 0, 0, 50)] },
      { name: "VANNE", entities: [circle("0", 0, 0, 20)] },
      { name: "SKID", entities: [insert("0", "VANNE", 0, 0), insert("0", "VANNE", 100, 0)] },
    ],
  };
  const placed = radiators.map((id) => insert("Terminaux", `Radiateur - 600x900-${id}-RDC`, 0, 0));

  it("counts the objects of one family together, apart from the fittings and the marks of the plan", () => {
    const result = families({ ...base, entities: [...placed, insert("CVC-Raccords de gaine", "Coude - 90°-100301-RDC", 0, 0), insert("PLAN-ANNO-TAGS", "Repère - 1-100401-RDC", 0, 0)] });
    expect(result.families).toEqual([
      { name: "Radiateur - 600x900", kind: "object", count: 3, layers: ["Terminaux"], stacked: 0 },
      { name: "Coude - 90°", kind: "fitting", count: 1, layers: ["CVC-Raccords de gaine"], stacked: 0 },
      { name: "Repère - 1", kind: "mark", count: 1, layers: ["PLAN-ANNO-TAGS"], stacked: 0 },
    ]);
  });

  it("counts the objects placed, not their sign on a layer of annotations", () => {
    const signs = [100, 200, 300].map((x) => insert("PLAN-ANNO-TAGS", "VANNE", x, 0));
    expect(families({ ...base, entities: [insert("Terminaux", "VANNE", 500, 0), ...signs] }).families.map(({ name, kind, count }) => [name, kind, count]))
      .toEqual([["VANNE", "mark", 3], ["VANNE", "object", 1]]);
  });

  it("counts a block once with what it is made of", () => {
    expect(families({ ...base, entities: [insert("Terminaux", "SKID", 0, 0), insert("Terminaux", "VANNE", 500, 0)] }).families.map(({ name, count }) => [name, count]))
      .toEqual([["SKID", 1], ["VANNE", 1]]);
  });

  it("leaves out the plan of someone else laid underneath", () => {
    const result = families({ ...base, blocks: [...base.blocks, { name: "ARC_niveau_dwg-100500-RDC", entities: [insert("0", "VANNE", 0, 0)] }], entities: [insert("Terminaux", "ARC_niveau_dwg-100500-RDC", 0, 0), ...placed] });
    expect(result.families.map(({ name }) => name)).toEqual(["Radiateur - 600x900"]);
  });

  it("says how many objects are drawn over another", () => {
    const result = families({ ...base, entities: [insert("Terminaux", "VANNE", 500, 0), insert("Terminaux", "VANNE", 500, 0), insert("Terminaux", "VANNE", 900, 0)] });
    expect(result.families).toMatchObject([{ name: "VANNE", count: 3, stacked: 1 }]);
  });
});
