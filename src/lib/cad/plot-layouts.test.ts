import { PDFDocument } from "pdf-lib";
import { expect, it } from "vitest";
import { extractVectorPage } from "../takeoff/vectors/extraction";
import { MM_PER_POINT } from "../takeoff/vectors/geometry";
import { readVectorPage } from "../takeoff/vectors/pipeline";
import { readDxf } from "./dxf";
import { paperLayoutFixture } from "./layout.test-utils";
import { plotCadDrawing } from "./plot";

it("traces active and inactive sheets in tab order and clips each model without counting paper in model quantities", async () => {
  const bytes = paperLayoutFixture(), model = readDxf(bytes);
  expect(model.texts.map(t => t.text)).toEqual(["ECHELLE 1:500"]);
  expect(model.paths.count).toBe(2);
  const plot = await plotCadDrawing(model, { layouts: ["Etage","RDC"] }, bytes);
  expect(plot.layoutPages).toEqual([{ name: "RDC", sheet: [297,210], scales: [50] }, { name: "Etage", sheet: [420,210], scales: [100] }]);
  expect((await PDFDocument.load(plot.bytes)).getPageCount()).toBe(2);
  for (const [i, title] of ["Cartouche RDC", "Cartouche etage"].entries()) {
    const reading = await extractVectorPage(plot.bytes, i + 1);
    expect(reading.texts.map(t => t.str)).toEqual([title, "Échelle CAO · 1/" + (i ? 100 : 50)]);
    expect(reading.layers.map(l => l.name)).not.toContain("GELE");
    const points = Array.from(reading.points);
    expect(points).toHaveLength(4);
    expect(Math.abs(points[2] - points[0]) * MM_PER_POINT).toBeCloseTo(70, 1);
  }
}, 30_000);

it("keeps a native mixed-scale presentation ambiguous through the PDF takeoff reader", async () => {
  const bytes = paperLayoutFixture({ mixed: true }), model = readDxf(bytes);
  const file = await plotCadDrawing(model, { layouts: ["RDC"] }, bytes);
  const read = readVectorPage(await extractVectorPage(file.bytes, 1));
  expect(read.scale).toMatchObject({ denominator: null, reason: "ambiguous_scale", candidates: [50,100] });
});

it("refuses a stale title-block scale that contradicts a single native viewport", async () => {
  const bytes = paperLayoutFixture({ stale: true });
  const file = await plotCadDrawing(readDxf(bytes), { layouts: ["RDC"] }, bytes);
  expect(readVectorPage(await extractVectorPage(file.bytes, 1)).scale).toMatchObject({ denominator: null, reason: "ambiguous_scale" });
});

it("honors the selected standard scale and refuses a blank presentation", async () => {
  const bytes = paperLayoutFixture({ standard: true }), model = readDxf(bytes);
  expect(model.layouts?.[0].mmPerUnit).toBeCloseTo(0.02);
  await expect(plotCadDrawing(model, { layouts: ["RDC"], shown: model.layers.map(() => false) }, bytes)).rejects.toMatchObject({ reason: "empty" });
  const outside = paperLayoutFixture({ externalOnly: true });
  await expect(plotCadDrawing(readDxf(outside), { layouts: ["RDC"] }, outside)).rejects.toMatchObject({ reason: "empty" });
});
