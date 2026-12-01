import { readFile } from "node:fs/promises";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, type PDFPage } from "pdf-lib";

import { OVERVIEW_DETAIL_PLANS, type OverviewDetailSheet } from "./overview-detail";

const directory = "docs/test-fixtures/takeoff-fictional-plans/ti-699-ensemble-detail";
export const TI757_FILE_NAME = "plan-ensemble-et-detail-R+1.pdf";

function pageContent(page: PDFPage) {
  const stream = page.node.Contents();
  if (!(stream instanceof PDFRawStream)) throw new Error("Missing TI-699 content stream.");
  return Buffer.from(stream.contents).toString("latin1");
}

function setPageContent(page: PDFPage, content: string) {
  const { context } = page.doc;
  page.node.set(PDFName.of("Contents"), context.register(context.stream(content)));
}

export async function readTi699Pdf(sheet: OverviewDetailSheet, variant?: "missing" | "ambiguous" | "unrelated") {
  const bytes = await readFile(`${directory}/${OVERVIEW_DETAIL_PLANS.sheets[sheet].fileName}`);
  if (!variant) return Uint8Array.from(bytes);
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = document.getPage(0);
  const content = pageContent(page);
  const scale = "BT /F1 10 Tf 950 65 Td (Echelle 1/50) Tj ET";
  if (!content.includes(scale)) throw new Error("Missing TI-699 detail title block.");
  let edited = content.replace(scale, variant === "ambiguous"
    ? "BT /F1 10 Tf 950 65 Td (Echelle 1/50 et 1/100) Tj ET" : "");
  if (variant === "unrelated") {
    // Keep the text, even the room names, but replace the building drawing.
    let stroke = 0;
    edited = edited.replace(/\/OC \/oc1 BDC[\s\S]+?EMC/, block =>
      block.replace(/^[\d.]+ [\d.]+ m .+ S$/gm, () => {
        const y = 20 + 3 * stroke++;
        return `20 ${y} m 300 ${y} l S`;
      }));
  }
  setPageContent(page, edited);
  return document.save({ useObjectStreams: false });
}

export async function readTi757Pdf() {
  const overview = await PDFDocument.load(await readTi699Pdf("overview"), { updateMetadata: false });
  const detail = await PDFDocument.load(await readTi699Pdf("detail", "missing"), { updateMetadata: false });
  const page = overview.getPage(0);
  const [detailPage] = await overview.copyPages(detail, [0]);
  overview.addPage(detailPage);
  const layers = overview.getPages().flatMap(sheet =>
    sheet.node.Resources()?.lookup(PDFName.of("Properties"), PDFDict).values() ?? []);
  overview.catalog.set(PDFName.of("OCProperties"), overview.context.obj({ OCGs: layers, D: { Order: layers, ON: layers } }));

  // A distinct 3 m network entirely in the notch of the detail, inside its bounding rectangle.
  const { denominator, offset } = OVERVIEW_DETAIL_PLANS.sheets.overview;
  const pointsPerMetre = (1000 / denominator) * (72 / 25.4);
  const point = (x: number, y: number) => `${offset[0] + x * pointsPerMetre} ${offset[1] + y * pointsPerMetre}`;
  const layer = "/OC /oc0 BDC\n0 0 1 RG 1 w";
  const content = pageContent(page);
  if (!content.includes(layer)) throw new Error("Missing TI-699 network layer.");
  setPageContent(page, content.replace(layer, [
    layer,
    `${point(7, 9)} m ${point(10, 9)} l S`,
    `BT /F1 6 Tf ${point(7.12, 9.12)} Td (EF - Inox 316L DN 28) Tj ET`,
  ].join("\n")));
  return overview.save({ useObjectStreams: false });
}
