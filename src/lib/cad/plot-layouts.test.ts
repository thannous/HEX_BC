import { PDFDocument } from "pdf-lib";
import { expect, it } from "vitest";
import { extractVectorPage } from "../takeoff/vectors/extraction";
import { MM_PER_POINT } from "../takeoff/vectors/geometry";
import { readDxf } from "./dxf";
import { paperLayoutFixture } from "./layout.test-utils";
import { plotCadDrawing } from "./plot";

it("traces active and inactive sheets in tab order and clips each model without counting paper in model quantities", async () => {
  const bytes = paperLayoutFixture(), model = readDxf(bytes);
  expect(model.texts).toHaveLength(0);
  expect(model.paths.count).toBe(2);
  const plot = await plotCadDrawing(model, { layouts: ["Etage","RDC"] }, bytes);
  expect(plot.layoutPages).toEqual([{ name: "RDC", sheet: [297,210], scales: [50] }, { name: "Etage", sheet: [420,210], scales: [100] }]);
  expect((await PDFDocument.load(plot.bytes)).getPageCount()).toBe(2);
  for (const [i, title] of ["Cartouche RDC", "Cartouche etage"].entries()) {
    const reading = await extractVectorPage(plot.bytes, i + 1);
    expect(reading.texts.map(t => t.str)).toContain(title);
    expect(reading.layers.map(l => l.name)).not.toContain("GELE");
    const points = Array.from(reading.points);
    expect(points).toHaveLength(4);
    expect(Math.abs(points[2] - points[0]) * MM_PER_POINT).toBeCloseTo(70, 1);
  }
}, 30_000);
