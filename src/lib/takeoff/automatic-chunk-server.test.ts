import { PDFDocument } from "pdf-lib";
import { expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./vectors/worker-server", () => ({ preparationPageScale: () => null }));
vi.mock("./scoped-pdf-server", async importOriginal => ({
  ...await importOriginal<typeof import("./scoped-pdf-server")>(),
  appendMaskedPage: vi.fn(async (pdf: PDFDocument) => { pdf.addPage(); return 1; }),
}));

import { automaticChunk } from "./automatic-chunk-server";
import { appendMaskedPage } from "./scoped-pdf-server";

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
