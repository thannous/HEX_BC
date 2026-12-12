import { describe, expect, it } from "vitest";

import { placeAnnotationLabel } from "./geometry";

describe("label placement on the rotated sheet", () => {
  const paper = { width: 820, height: 574 };
  it("keeps the first and last words on paper without moving a centred label", () => {
    const label = { width: 246, height: 20 };
    expect(placeAnnotationLabel({ x: 0.09, y: 0.65 }, 0, paper, label).x).toBe(127);
    expect(placeAnnotationLabel({ x: 0.935, y: 0.3 }, 0, paper, label).x).toBe(693);
    expect(placeAnnotationLabel({ x: 0.5, y: 0.5 }, 0, paper, label)).toEqual({ x: 410, y: 287, scale: 1 });
  });

  it.each([0, 15, 75, 90, 150, 195, 270, 345])("keeps all four corners visible at %i degrees", angle => {
    const radians = angle * Math.PI / 180;
    for (const label of [{ width: 290, height: 48 }, { width: 760, height: 920 }]) {
      for (const anchor of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.2, y: 0.96 }]) {
        const placed = placeAnnotationLabel(anchor, angle, paper, label);
        for (const dx of [-label.width / 2, label.width / 2]) for (const dy of [-label.height / 2, label.height / 2]) {
          const x = placed.x + (dx * Math.cos(radians) - dy * Math.sin(radians)) * placed.scale;
          const y = placed.y + (dx * Math.sin(radians) + dy * Math.cos(radians)) * placed.scale;
          expect(x).toBeGreaterThan(0);
          expect(x).toBeLessThan(paper.width);
          expect(y).toBeGreaterThan(0);
          expect(y).toBeLessThan(paper.height);
        }
      }
    }
  });
});
