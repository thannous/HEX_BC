import { PDFDocument } from "pdf-lib";
import { expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./vectors/worker-server", () => ({ preparationPageScale: () => null }));
vi.mock("./scoped-pdf-server", async importOriginal => ({
  ...await importOriginal<typeof import("./scoped-pdf-server")>(),
  appendMaskedPage: vi.fn(async (pdf: PDFDocument) => { pdf.addPage(); return 1; }),
}));

import { automaticChunk } from "./automatic-chunk-server";
import { fragmentViews, viewInstructions } from "./drawing-reading";
import { appendMaskedPage } from "./scoped-pdf-server";

it("reads the layout once without masking the perspective, certifying scales or losing exclusions", async () => {
  const hash = "b".repeat(64);
  const sheet = { width: 100, height: 100, page: 3, reading: "combined", zones: [
    { bounds: { x0: 0, x1: 45, y0: 0, y1: 95 }, ratio: 25, include: false },
    { bounds: { x0: 55, x1: 98, y0: 0, y1: 98 }, ratio: 25, include: false },
  ] };
  const plan = { document_id: "plan", document_name: "Atelier.pdf", kind: "plan", content_hash: hash, pages: [3], active: true,
    confirmed: true, drawing_view: { kind: "mixte" }, view_scales: { sha256: hash, sheets: [sheet] } };
  const area = { document_id: "plan", page: 3, source_sha256: hash, mode: "exclude" };
  const source = {
    bytes: new Uint8Array(), sourceDocumentsByPage: [{ kind: "plan_file", plan_file_id: "plan" }], sourcePageNumbersByPage: [3],
    preparationSnapshot: { preparation: { sources: [plan], scope: { plan_areas: [area] } } },
  };
  const chunk = { index: 0, startPage: 1, endPage: 1 };
  const read = () => automaticChunk(source as never, chunk, fragmentViews(source as never, chunk));
  const result = await read();
  expect(result.views).toEqual(["combined"]);
  expect(viewInstructions(result.views)).toMatch(/3D.*une seule fois.*perspective/);
  expect(appendMaskedPage).toHaveBeenLastCalledWith(expect.anything(), source.bytes, 1, [area], [], expect.any(Number), { scales: sheet });
  expect(result.instructions).toContain('"page":1,"original":3,"role":"mesure"');
  expect(result.instructions).toContain('"denominator":null,"frames":[],"layout":[[0,0,0.45,0.95],[0.55,0,0.98,0.98]]');
  expect(result.instructions).not.toContain(hash);
  source.preparationSnapshot.preparation.scope.plan_areas = [];
  expect((await read()).bytes).toBeUndefined();
  plan.content_hash = "c".repeat(64);
  await expect(read()).rejects.toThrow("plan confirmé");
});

it("rasterizes a whole page even when the restricted page is in another fragment", async () => {
  const plan = { document_id: "plan", document_name: "Implantation fictive.pdf", kind: "plan", content_hash: "a".repeat(64), pages: [1, 2], active: true, confirmed: true };
  const area = { document_id: "plan", page: 2, source_sha256: plan.content_hash };
  const source = {
    bytes: new Uint8Array(), sourceDocumentsByPage: [{ kind: "plan_file", plan_file_id: "plan" }], sourcePageNumbersByPage: [1],
    preparationSnapshot: { preparation: { sources: [plan], scope: { plan_areas: [area] } } },
  };
  const result = await automaticChunk(source as never, { startPage: 1 } as never, ["implantation"]);
  expect(result.bytes).toBeInstanceOf(Uint8Array);
  expect(appendMaskedPage).toHaveBeenCalledWith(expect.anything(), source.bytes, 1, [], [], expect.any(Number), { scales: undefined });
  source.preparationSnapshot.preparation.scope.plan_areas = [];
  expect((await automaticChunk(source as never, { startPage: 1 } as never, ["implantation"])).bytes).toBeUndefined();
});
