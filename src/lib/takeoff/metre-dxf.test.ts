import { describe, expect, it } from "vitest";
import { readDxf } from "../cad/dxf";
import { exportMetreDxf } from "./metre-dxf";
import { metreDxfFixture } from "./metre-dxf.test-utils";

describe("export DXF du métré", () => {
  it("reopens in metres with the included 5 m pipe and a net floor of 94 m²", () => {
    const file = exportMetreDxf(metreDxfFixture());
    const dxf = readDxf(new TextEncoder().encode(file.text));
    expect(file.filename).toBe("Atelier-ind-B-p2-metre.dxf");
    expect(file.entities).toBe(3);
    expect(dxf.units.metresPerUnit).toBe(1);
    expect(Array.from(dxf.paths.length)).toContain(5);
    expect(Array.from(dxf.points.slice(0, 4))).toEqual([1, 13, 4, 9]);
    expect(Array.from(dxf.paths.area)).toEqual([0, 100, 6]);
    expect(dxf.layers.map(layer => layer.name)).toContain("VIDE-Sol");
  });
  it("exports verified points in the visible frame of a rotated page", () => {
    const file = exportMetreDxf(metreDxfFixture(), { count: { label: "Prise", points: [{ x: 0.25, y: 0.2 }] } });
    expect(file.entities).toBe(1);
    expect(file.text).toContain("\nPOINT\n");
    expect(file.text).toMatch(/\n10\n5\n20\n12\n/);
  });
  it("refuses zoned, unverified and superseded sheets", () => {
    const page = metreDxfFixture();
    for (const status of ["unverified", "zoned"] as const) {
      expect(() => exportMetreDxf({ ...page, reading: { ...page.reading, scale: { ...page.reading.scale, status } } })).toThrow("échelle unique");
    }
    expect(() => exportMetreDxf({ ...page, surface_sheet: { ...page.surface_sheet!, retained: false } })).toThrow("remplacée");
  });
});
