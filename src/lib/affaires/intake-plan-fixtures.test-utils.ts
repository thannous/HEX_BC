import { degrees, PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Fictional plumbing sheets of the « Les Tilleuls » residence (TI-783): a drawing body and text placed where a design
 * office places it. Every name, number and date is invented.
 *
 * A line is [text, x, y, size?] on the displayed page, from its top left, y down (points); y is the top of the text.
 */
export type SheetLine = readonly [text: string, x: number, y: number, size?: number];
export type FictionalSheet = {
  lines: readonly SheetLine[];
  /** A3 in landscape, A4 in portrait, A4L in landscape. */
  format?: "A4" | "A4L" | "A3";
  /** Stored in portrait with /Rotate 90, displayed in landscape. */
  rotated?: boolean;
  /** The dimension printed in the drawing: change it to change the drawing without changing its title block. */
  dimension?: string;
  date: string;
};

const FORMATS = { A4: [595.28, 841.89], A4L: [841.89, 595.28], A3: [1190.55, 841.89] } as const;

/** Lines from the top left of a title block placed at (left, top) on the displayed page. */
export const at = (left: number, top: number, lines: readonly SheetLine[]): SheetLine[] =>
  lines.map(([text, x, y, size]) => [text, left + x, top + y, size]);
/** A classic labelled title block of about 130 × 80 mm in the lower right of an A3, outside its 20 % corner. */
export const A3_TITLE_BLOCK = { left: 810, top: 597 } as const;
export const labelledTitleBlock = (number: string, index: string): SheetLine[] => at(A3_TITLE_BLOCK.left, A3_TITLE_BLOCK.top, [
  ["Résidence fictive « Les Tilleuls » — Lot plomberie", 0, 0], [`N° plan : ${number}`, 0, 20], ["Niveau : RDC", 0, 40],
  [`Indice : ${index}`, 0, 60], ["Échelle : 1/50", 0, 80]]);

/** A fictional sheet as PDF bytes, deterministic for the same input. */
export async function fictionalSheetPdf(sheet: FictionalSheet): Promise<Uint8Array> {
  const [width, height] = FORMATS[sheet.format ?? "A3"];
  const doc = await PDFDocument.create();
  doc.setCreationDate(new Date(sheet.date));
  doc.setModificationDate(new Date(sheet.date));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(sheet.rotated ? [height, width] : [width, height]);
  if (sheet.rotated) page.setRotation(degrees(90));
  // /Rotate 90 shows the stored page turned clockwise: displayed (u, v) is stored (v, u).
  const point = (u: number, v: number) => sheet.rotated ? { x: v, y: u } : { x: u, y: height - v };
  for (const [x1, y1, x2, y2] of [[60, 60, width * 0.6, 60], [60, 60, 60, height * 0.6], [width * 0.6, 60, width * 0.6, height * 0.6]]) {
    page.drawLine({ start: point(x1, y1), end: point(x2, y2), thickness: 0.7 });
  }
  const body: SheetLine[] = [[sheet.dimension ?? "4,20", 300, 300, 11], ["SDB", 200, 200, 14], ["EF Ø16", 200, 128, 8]];
  for (const [text, x, y, size = 10] of [...body, ...sheet.lines]) {
    // The text's top at y: its baseline about three quarters of its size lower.
    page.drawText(text, { ...point(x, y + 0.75 * size), size, font, ...(sheet.rotated && { rotate: degrees(90) }) });
  }
  return doc.save();
}
