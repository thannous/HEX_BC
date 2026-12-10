import { PDFDocument, PDFName, PDFNumber, PageSizes, degrees, rgb, type PDFPage } from "pdf-lib";
import { normalizePdfRotation } from "../pdf-page-geometry";
import { blue, exportPdf, grey, wrapCell, type PdfWriter } from "./export-pdf-text";
import { VerticalExportError, type ExportTitle, type VerticalExport } from "./export-model";
import { pageKey, type Plan } from "./model";

type Sheet = VerticalExport["sheets"][number];
const margin = 30;

function table(writer: PdfWriter, sheet: Sheet) {
  const widths = [86, 74, 64, 135, 85, 233, 100];
  const headers = ["Verticale", "Gaine", "Nature", "Matériau", "DN", "Niveaux traversés", "État au niveau"];
  let page: PDFPage,
    y = 0;
  function nextPage() {
    page = writer.doc.addPage([PageSizes.A4[1], PageSizes.A4[0]]);
    y = page.getHeight() - 38;
    writer.text(page, sheet.level.level + " — Liaisons verticales", margin, y, 18, 780);
    writer.text(page, writer.caption, margin, y - 18, 10, 780);
    y -= 56;
    let x = margin;
    for (const [i, header] of headers.entries()) {
      writer.text(page, header, x, y, 10);
      x += widths[i];
    }
    y -= 16;
  }
  nextPage();
  if (!sheet.rows.length) writer.text(page!, "Aucune verticale sur ce niveau.", margin, y);
  for (const row of sheet.rows) {
    const cells = [row.name, row.group, row.nature, row.material, row.diameter, row.levels, row.state].map((s, i) =>
      wrapCell(writer.printable(s), widths[i] - 8, writer.font, 10),
    );
    const lines = Math.max(...cells.map((c) => c.length));
    if (y < margin + Math.min(lines, 12) * 13) nextPage();
    for (let j = 0; j < lines; j++) {
      if (y < margin) nextPage();
      let x = margin;
      for (const [i, cell] of cells.entries()) {
        if (cell[j]) writer.text(page!, cell[j], x, y);
        x += widths[i];
      }
      y -= 13;
    }
    page!.drawLine({ start: { x: margin, y: y + 6 }, end: { x: 804, y: y + 6 }, color: grey, thickness: 0.4 });
    y -= 8;
  }
}

async function embedSheet(doc: PDFDocument, source: PDFDocument, plan: Plan) {
  const page = source.getPages()[plan.page - 1];
  if (!page) throw new VerticalExportError("La page liée est absente de « " + plan.document_name + " ».");
  const media = page.getMediaBox(),
    crop = page.getCropBox();
  const left = Math.max(media.x, crop.x),
    bottom = Math.max(media.y, crop.y);
  const right = Math.min(media.x + media.width, crop.x + crop.width),
    top = Math.min(media.y + media.height, crop.y + crop.height);
  if (right <= left || top <= bottom) throw new VerticalExportError("La zone visible de la feuille est invalide.");
  const unit = page.node.lookupMaybe(PDFName.of("UserUnit"), PDFNumber)?.asNumber() ?? 1;
  const w = (right - left) * unit,
    h = (top - bottom) * unit;
  const rotation = normalizePdfRotation(page.getRotation().angle);
  const swapped = rotation === 90 || rotation === 270;
  return {
    width: swapped ? h : w,
    height: swapped ? w : h,
    drawing: page.node.Contents() ? await doc.embedPage(page, { left, bottom, right, top }) : null,
    transform: {
      x: rotation === 180 || rotation === 270 ? (swapped ? h : w) : 0,
      y: rotation === 90 || rotation === 180 ? (swapped ? w : h) : 0,
      xScale: unit,
      yScale: unit,
      rotate: degrees(-rotation),
    },
  };
}

function drawMarks(
  writer: PdfWriter,
  target: PDFPage,
  sheet: Sheet["plans"][number],
  width: number,
  height: number,
  pad: number,
) {
  const boxes = sheet.marks.map((mark) => {
    const rx = writer.font.widthOfTextAtSize(mark.name, 10) / 2 + 6,
      ry = 9;
    const px = pad + mark.x * width,
      py = margin + (1 - mark.y) * height;
    return { mark, rx, ry, x: px, y: py };
  });
  const groups = new Map<number, typeof boxes>();
  for (const b of boxes)
    if (b.mark.shaft !== null) {
      const group = groups.get(b.mark.shaft) ?? [];
      group.push(b);
      groups.set(b.mark.shaft, group);
    }
  for (const [shaft, group] of groups) {
    const x = Math.min(...group.map((b) => b.x - b.rx)) - 4,
      y = Math.min(...group.map((b) => b.y - b.ry)) - 4;
    const right = Math.max(...group.map((b) => b.x + b.rx)) + 4,
      top = Math.max(...group.map((b) => b.y + b.ry)) + 4;
    target.drawRectangle({
      x,
      y,
      width: right - x,
      height: top - y,
      borderColor: blue,
      borderWidth: 0.7,
      borderDashArray: [4, 3],
    });
    writer.text(target, "GT " + shaft, x, top + 2, 8);
  }
  for (const { mark, rx, ry, x, y } of boxes) {
    target.drawEllipse({ x, y, xScale: rx, yScale: ry, borderWidth: 1.4, borderColor: blue, color: rgb(1, 1, 1) });
    writer.text(target, mark.name, x - rx + 6, y - 3.5);
  }
}

export async function makePlanPdf(
  model: VerticalExport,
  title: ExportTitle,
  load: (sheet: Plan) => Promise<ArrayBuffer>,
) {
  const writer = await exportPdf(title, "Plan de repérage");
  const drawings = new Map<string, Awaited<ReturnType<typeof embedSheet>>>();
  const sources = new Map<string, PDFDocument>();
  for (const sheet of model.sheets) {
    if (!sheet.plans.length) {
      const blank = writer.doc.addPage(PageSizes.A4);
      writer.text(blank, sheet.level.level + " — Aucune feuille liée", margin, 780, 14, 530);
      writer.text(blank, writer.caption + " · calage non validé", margin, 756, 10, 530);
    }
    for (const entry of sheet.plans) {
      const { plan, calage } = entry;
      // The signed URL is obtained for this source and building. A same-hash copy is not authority for another source.
      const sourceKey = [plan.source_kind, plan.source_id, plan.file_id, plan.content_hash].join("/");
      let drawing = drawings.get(pageKey(plan));
      if (!drawing) {
        let source = sources.get(sourceKey);
        if (!source) {
          const bytes = await load(plan);
          const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (n) =>
            n.toString(16).padStart(2, "0"),
          ).join("");
          if (digest !== plan.content_hash)
            throw new VerticalExportError("L’indice de « " + plan.document_name + " » a changé. Rechargez le plan.");
          source = await PDFDocument.load(bytes);
          sources.set(sourceKey, source);
        }
        drawing = await embedSheet(writer.doc, source, plan);
        drawings.set(pageKey(plan), drawing);
      }
      const { width, height, transform } = drawing;
      if (
        calage &&
        (Math.abs(width - calage.page_width_pt) > 0.001 || Math.abs(height - calage.page_height_pt) > 0.001)
      )
        throw new VerticalExportError("Les dimensions de « " + plan.document_name + " » diffèrent de son calage.");
      const pad = Math.max(margin, ...entry.marks.map((m) => writer.font.widthOfTextAtSize(m.name, 10) / 2 + 12));
      const target = writer.doc.addPage([width + 2 * pad, height + 105]);
      // Keep the entire label, including at the two side edges of the original sheet.
      if (drawing.drawing)
        target.drawPage(drawing.drawing, { ...transform, x: pad + transform.x, y: margin + transform.y });
      drawMarks(writer, target, entry, width, height, pad);
      writer.text(
        target,
        [sheet.level.level, plan.zone, plan.document_name, "p. " + plan.page].filter(Boolean).join(" · "),
        margin,
        height + 82,
        13,
        width,
      );
      const state = calage?.status !== "validated" ? " · calage non validé" : calage.review ? " · calage à revoir" : "";
      writer.text(target, writer.caption + state, margin, height + 64, 10, width);
      writer.text(target, "Pointillés : regroupement des repères par gaine.", margin, 6, 8, width);
    }
    table(writer, sheet);
  }
  return writer.doc.save();
}
