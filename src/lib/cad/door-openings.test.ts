import { expect, it } from "vitest";
import { drawingDoorOpenings } from "./door-openings";
import { readDxf } from "./dxf";
import { dxfBytes, insert, layer, line } from "./dxf.test-utils";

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
