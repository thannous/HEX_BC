import { PDFDocument } from "pdf-lib";
import { expect, it } from "vitest";
import { reassembleDossierPdf, splitDossierPdf } from "./pdf-parts";

it("reconstitutes every original page, in order, from physical mixed-document parts", async () => {
  const doc = await PDFDocument.create();
  for (const [index, width] of [420, 595, 841, 297].entries()) {
    doc.addPage([width, 600]).drawText("Document fictif " + (index + 1));
  }
  const bytes = await doc.save(),
    source = crypto.randomUUID(),
    hash = "a".repeat(64);
  const parts = await splitDossierPdf(bytes, source, hash, ["plans", "cctp", "cctp", "plans"]);
  expect(parts.map((p) => p.pages)).toEqual([[1], [2, 3], [4]]);
  const rebuilt = await PDFDocument.load(await reassembleDossierPdf(parts.toReversed().map((p) => p.bytes)));
  expect(rebuilt.getPages().map((p) => p.getWidth())).toEqual([420, 595, 841, 297]);
  await expect(reassembleDossierPdf([parts[0].bytes, parts[0].bytes])).rejects.toThrow("dupliquée");
  await expect(reassembleDossierPdf([parts[0].bytes])).rejects.toThrow("manque");
});
