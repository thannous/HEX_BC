import { describe, expect, it } from "vitest";

import type { SurfacePoint, SurfaceZone } from "@/lib/takeoff/surface-deduction-contracts";
import { VectorItemGeometrySchema } from "@/lib/takeoff/vectors/persistence";
import { isSimpleSurfaceOutline, measureSurfaceDeductions } from "@/lib/takeoff/vectors/surface-deductions";

const rectangle = (x: number, y: number, width: number, height: number): SurfacePoint[] =>
  [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
const zone = (id: string, outline: SurfacePoint[]): SurfaceZone => ({ id, outline, reason: id });
const floor = (area: number, holes?: SurfacePoint[]) => VectorItemGeometrySchema.parse({
  schema_version: 1, kind: "surface", network: null, material: null, dn: null, zone: null,
  level: null, groups: [], segments_m: [], polygon_m: rectangle(0, 0, 10, 10).flat(),
  ...(holes ? { holes_m: [holes.flat()] } : {}), length_m: null, area_m2: area, transform: null,
});

describe("Surface deductions", () => {
  it("counts a shared square metre once and recomputes from each remaining contour", () => {
    const floorGeometry = floor(100);
    const opening = zone("opening", rectangle(1, 1, 2, 2));
    const reservation = zone("reservation", rectangle(2, 2, 3, 1));
    expect(measureSurfaceDeductions(floorGeometry, [opening, reservation])).toMatchObject({
      gross_m2: 100, deducted_m2: 6, net_m2: 94,
      zones: [{ id: "opening", inside_m2: 4, deducted_m2: 4 }, { id: "reservation", inside_m2: 3, deducted_m2: 2 }],
    });
    expect(measureSurfaceDeductions(floorGeometry, [reservation, opening])).toMatchObject({
      net_m2: 94, zones: [{ id: "reservation", deducted_m2: 3 }, { id: "opening", deducted_m2: 3 }],
    });
    expect(measureSurfaceDeductions(floorGeometry, [reservation]).net_m2).toBe(97);
    expect(measureSurfaceDeductions(floorGeometry, [opening]).net_m2).toBe(96);
    expect(measureSurfaceDeductions(floorGeometry, []).net_m2).toBe(100);
  });

  it("clips both the outer boundary and existing holes, including a diagonal that splits the floor", () => {
    const ground = floor(96, rectangle(4, 4, 2, 2));
    const diagonal = zone("diagonal", [[0, 0], [12, 0], [0, 12]]);
    const beyond = zone("beyond", rectangle(8, 8, 5, 5));
    const hole = zone("hole", rectangle(4, 4, 2, 2));
    // 100 - 8×8/2 = 68 inside the outer contour, of which 4 are already a hole.
    expect(measureSurfaceDeductions(ground, [diagonal, beyond, hole])).toMatchObject({
      gross_m2: 96, deducted_m2: 68, net_m2: 28,
      zones: [{ inside_m2: 64, deducted_m2: 64 }, { inside_m2: 4, deducted_m2: 4 }, { inside_m2: 0, deducted_m2: 0 }],
    });
  });

  it("rejects a self-crossing or backtracking outline while accepting a simple concave one", () => {
    expect(isSimpleSurfaceOutline([[0, 0], [4, 4], [0, 2], [4, 0]])).toBe(false);
    expect(isSimpleSurfaceOutline([[0, 0], [4, 0], [2, 0], [4, 4], [0, 4]])).toBe(false);
    expect(isSimpleSurfaceOutline([[0, 0], [4, 0], [4, 4], [2, 2], [0, 4]])).toBe(true);
  });
});
