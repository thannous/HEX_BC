import { PDFDocument, rgb } from "pdf-lib";
import { normalizePdfRotation } from "../takeoff/pdf-page-geometry";
import type { XY } from "../takeoff/measurement-shapes";
import type { TransferRecord } from "./revision-transfer";

/** Reversible working copy with the original vector PDF, a spatial overlay, and the complete UTF-8 review ledger. */
export async function makeRevisionTransferPdf(bytes: Uint8Array, record: TransferRecord) {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(record.target.page - 1),
    crop = page.getCropBox(),
    media = page.getMediaBox();
  const x = Math.max(crop.x, media.x),
    y = Math.max(crop.y, media.y);
  const width = Math.min(crop.x + crop.width, media.x + media.width) - x,
    height = Math.min(crop.y + crop.height, media.y + media.height) - y;
  const rotation = normalizePdfRotation(page.getRotation().angle);
  const position = ([a, b]: XY) => {
    const [u, v] =
      rotation === 90
        ? [b, a]
        : rotation === 180
          ? [1 - a, b]
          : rotation === 270
            ? [1 - b, 1 - a]
            : [a, 1 - b];
    return { x: x + u * width, y: y + v * height };
  };
  for (const row of record.rows) {
    if (!row.shape) continue;
    const color = row.review ? rgb(0.82, 0.31, 0.04) : rgb(0.02, 0.45, 0.3);
    for (const line of [...row.shape.lines, ...row.shape.polygons.flat().map((ring) => [...ring, ring[0]])]) {
      for (let i = 1; i < line.length; i++)
        page.drawLine({
          start: position(line[i - 1]),
          end: position(line[i]),
          color,
          thickness: 1.6,
          opacity: 0.85,
        });
    }
  }
  await doc.attach(new TextEncoder().encode(JSON.stringify(record)), "mergeone-report-metre.json", {
    mimeType: "application/json",
    description: "Postes reportés, postes en revue et sources du métré",
  });
  return doc.save();
}
