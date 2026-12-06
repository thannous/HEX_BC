import { expect, it } from "vitest";
import { drawingDoorOpenings } from "./door-openings";
import { readDxf } from "./dxf";
import { dxfBytes, insert, layer, line, rec } from "./dxf.test-utils";

it("counts the two doors of an assembly and a layer-only opening without counting their nested fittings", () => {
  const drawing = readDxf(dxfBytes({
    layers: [layer("Portes"), layer("Masqué")],
    blocks: [
      { name: "Handle", entities: [line("0", 0, 0, 15, 0)] },
      { name: "Frame", entities: [insert("0", "Handle", 10, 0)] },
      { name: "Door", entities: [insert("0", "Frame", 0, 0)] },
      { name: "Container", entities: [insert("0", "Door", 0, 0), insert("0", "Door", 100, 0)] },
      { name: "A101", entities: [insert("0", "Frame", 0, 0)] },
    ],
    entities: [insert("Portes", "Container", 0, 0), insert("Portes", "A101", 500, 0), insert("Masqué", "Door", 600, 0)],
  }));
  const openings = drawingDoorOpenings(drawing, drawing.layers.map((entry) => entry.name !== "Masqué"));
  expect(openings.map((opening) => opening.tag)).toEqual(["Door", "Door", "A101"]);
  expect(new Set(openings.map((opening) => opening.source)).size).toBe(3);
  expect(drawingDoorOpenings(drawing, drawing.layers.map(() => false))).toEqual([]);
});

it("keeps each marked door inside Ensemble_Portes and ignores named door fittings on an anonymous opening", () => {
  const marked = (label: string, x: number, block = "Door", attribute = "DOOR_MARK", layerName = "0") => [
    insert(layerName, block, x, 0, [66, 1]),
    rec("ATTRIB", [8, layerName], [10, x], [20, 0], [40, 1], [1, label], [2, attribute]),
    rec("SEQEND", [8, "0"]),
  ];
  const drawing = readDxf(dxfBytes({
    layers: [layer("Portes")],
    blocks: [
      { name: "Door_Handle", entities: [line("0", 0, 0, 1, 0)] },
      { name: "Door_Hinge", entities: [line("0", 0, 0, 0, 1)] },
      { name: "Door_Leaf", entities: [line("0", 0, 0, 1, 0)] },
      { name: "Door", entities: [insert("0", "Door_Handle", 0, 0)] },
      { name: "Porte_1_vantail", entities: [insert("0", "Door_Hinge", 0, 0)] },
      { name: "Porte_avec_cadre", entities: [insert("0", "Door_Handle", 0, 0)] },
      { name: "A202", entities: [insert("0", "Door_Leaf", 0, 0), insert("0", "Door_Leaf", 90, 0)] },
      { name: "Ensemble_Portes", entities: [...marked("P01", 0), ...marked("P02", 100)] },
      { name: "A101", entities: [insert("0", "Door_Handle", 0, 0), insert("0", "Door_Hinge", 10, 0)] },
    ],
    entities: [...marked("Ens-A", 0, "Ensemble_Portes", "REPERE", "Portes"), insert("Portes", "A101", 500, 0),
      ...marked("P03", 600, "Porte_1_vantail", "DOOR_MARK", "Portes"),
      insert("Portes", "A202", 700, 0), ...marked("P04", 900, "Porte_avec_cadre", "DOOR_MARK", "Portes")],
  }));
  expect(drawingDoorOpenings(drawing, drawing.layers.map(() => true)).map(({ tag }) => tag)).toEqual(["P01", "P02", "A101", "P03", "A202", "P04"]);
});
