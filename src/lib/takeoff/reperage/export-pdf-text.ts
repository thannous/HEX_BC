import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { buildingLabel, type ExportTitle } from "./export-model";

export const ink = rgb(0.1, 0.21, 0.26);
export const blue = rgb(0.03, 0.34, 0.47);
export const grey = rgb(0.56, 0.61, 0.63);

export async function exportPdf(title: ExportTitle, kind: string) {
  const doc = await PDFDocument.create();
  const caption = [title.project, buildingLabel(title.building), title.date].join(" · ");
  doc.setTitle(kind + " — " + caption);
  doc.setLanguage("fr-FR");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const supported = new Set(font.getCharacterSet());
  function printable(value: string) {
    return [...value.normalize("NFC").replace(/\s/gu, " ").replace(/[⌀∅]/gu, "Ø").replace(/−/gu, "-")]
      .map((ch) => (supported.has(ch.codePointAt(0)!) ? ch : "?"))
      .join("");
  }
  function text(page: PDFPage, value: string, x: number, y: number, size = 10, maxWidth?: number) {
    const str = printable(value);
    const width = font.widthOfTextAtSize(str, size);
    page.drawText(str, {
      x,
      y,
      font,
      color: ink,
      size: maxWidth && width > maxWidth ? (size * maxWidth) / width : size,
    });
  }
  return { doc, font, caption, text, printable };
}
export type PdfWriter = Awaited<ReturnType<typeof exportPdf>>;

/** Break long material names as well as sentences; keep every character in paginated table cells. */
export function wrapCell(value: string, width: number, font: PDFFont, size: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of value.split(" ")) {
    if (line && font.widthOfTextAtSize(line + " " + word, size) <= width) {
      line += " " + word;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    for (const ch of word) {
      if (line && font.widthOfTextAtSize(line + ch, size) > width) {
        lines.push(line);
        line = "";
      }
      line += ch;
    }
  }
  lines.push(line);
  return lines;
}
