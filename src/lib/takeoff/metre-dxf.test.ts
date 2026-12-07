import { describe, expect, it } from "vitest";
import { readDxf } from "../cad/dxf";
import { exportMetreDxf } from "./metre-dxf";
import { metreDxfFixture } from "./metre-dxf.test-utils";

describe("export DXF du métré", () => {
  it("reopens in metres with the included 5 m pipe and a net floor of 94 m²", () => {
    const file = exportMetreDxf(metreDxfFixture());
    const dxf = readDxf(new TextEncoder().encode(file.text));
    expect(file.filename).toBe("Atelier-ind-B-p2-metre.dxf");
    expect(file.entities).toBe(5);
    expect(dxf.units.metresPerUnit).toBe(1);
    expect(Array.from(dxf.paths.length)).toContain(5);
    expect(Array.from(dxf.points.slice(0, 4))).toEqual([1, 13, 4, 9]);
    expect(Array.from(dxf.paths.area)).toEqual([0, 100, 6, 4, 4]);
    expect(dxf.layers.map(layer => layer.name)).toEqual(expect.arrayContaining(["VIDE-Sol", "DEDUCTION-Sol-Tremie-A", "DEDUCTION-Sol-Tremie-B"]));
  });
  it("exports verified points in the visible frame of a rotated page", () => {
    const file = exportMetreDxf(metreDxfFixture(), { count: { label: "Prise", points: [{ x: 0.25, y: 0.2 }] } });
    expect(file.entities).toBe(1);
    expect(file.text).toContain("\nPOINT\n");
    expect(file.text).toMatch(/\n10\n5\n20\n12\n/);
  });
  it("omits excluded and ambiguous network traces", () => {
    const page = metreDxfFixture();
    page.items[0].pipe_trace_excluded = true;
    expect(exportMetreDxf(page).text).not.toContain("RESEAU-Eau");
  });
  it("uses the retained contribution's layer for a bound surface and preserves its net contour", () => {
    const page = metreDxfFixture();
    const floor = page.items.find((row) => row.geometry.kind === "surface")!;
    delete floor.dxf_label;
    floor.bound_surface_label = "Carrelage RDC";
    const drawing = readDxf(new TextEncoder().encode(exportMetreDxf(page).text));
    const areaOn = (name: string) => Array.from(drawing.paths.area).filter((_, path) =>
      drawing.layers[drawing.paths.layer[path]].name === name);
    expect(areaOn("SURFACE-Carrelage-RDC")).toEqual([100]);
    expect(areaOn("VIDE-Carrelage-RDC")).toEqual([6]);
    delete floor.bound_surface_label;
    expect(exportMetreDxf(page).text).not.toContain("Carrelage-RDC");
  });
  it("refuses zoned, unverified and superseded sheets", () => {
    const page = metreDxfFixture();
    for (const status of ["unverified", "zoned"] as const) {
      expect(() => exportMetreDxf({ ...page, reading: { ...page.reading, scale: { ...page.reading.scale, status } } })).toThrow("échelle unique");
    }
    expect(() => exportMetreDxf({ ...page, surface_sheet: { ...page.surface_sheet!, retained: false } })).toThrow("remplacée");
  });
});
