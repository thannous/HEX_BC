import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, StandardFonts } from "pdf-lib";

export const ZONE_PAGE = 2;
export const ZONE_RECT = { left: 8, top: 31, right: 96, bottom: 60 };
export const ZONE_HEADERS = ["N°", "Désignation", "Unité", "Quantité", "Prix unitaire HT", "Total HT"] as const;
export const ZONE_ROWS = [
  ["A01", "Tube cuivre", "ml", "2,50", "12,50", "31,25"],
  ["A02", "Réserve chantier", "m²", "", "7,25", "9,40"],
  ["A03", "Vanne laiton", "u", "1", "1 234,56", "1 234,56"],
] as const;
export const OUTSIDE_ZONE = "Robinet hors zone";

const dimensions = { width: 740, height: 520 };
const columnX = [76, 136, 374, 447, 526, 645];
const rowY = [182, 219, 255, 289];
type Stamp = { value: string; x: number; y: number; size: number; heading?: boolean };
const table: Stamp[] = [ZONE_HEADERS, ...ZONE_ROWS].flatMap((row, index) => row.flatMap((value, column) =>
  value ? [{ value, x: columnX[column], y: rowY[index], size: 12, heading: index === 0 }] : []));
const sheets: Stamp[][] = [
  [{ value: "Notice fictive, aucune ligne du bordereau", x: 76, y: 120, size: 14, heading: true }],
  [{ value: "DPGF fictive - lot plomberie", x: 76, y: 120, size: 15, heading: true },
    ...table,
    { value: OUTSIDE_ZONE, x: 136, y: 381, size: 12 },
    // Printed between the designations and the units, under no heading: the automatic reading cannot place this
    // amount, so the native table stays to be read by hand.
    { value: "999,99", x: 300, y: 381, size: 12 }],
];

/** Page 1 is image-only in both files. Page 2 has text in the mixed control and one raster image in the scan. */
export async function dpgfZonePdf(kind: "mixed" | "scan") {
  const pdf = await PDFDocument.create();
  const fixedDate = new Date("2026-01-02T00:00:00.000Z");
  pdf.setCreationDate(fixedDate);
  pdf.setModificationDate(fixedDate);
  pdf.setTitle("DPGF fictive de plomberie");
  const { width, height } = dimensions;
  const fonts = kind === "mixed" ? {
    body: await pdf.embedFont(StandardFonts.Helvetica),
    heading: await pdf.embedFont(StandardFonts.HelveticaBold),
  } : null;
  for (const [index, sheet] of sheets.entries()) {
    const page = pdf.addPage([width, height]);
    if (fonts && index === ZONE_PAGE - 1) {
      for (const stamp of sheet) {
        page.drawText(stamp.value, { x: stamp.x, y: height - stamp.y, size: stamp.size, font: stamp.heading ? fonts.heading : fonts.body });
      }
      continue;
    }

    const scale = 3;
    const canvas = createCanvas(width * scale, height * scale);
    const context = canvas.getContext("2d");
    context.scale(scale, scale);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#111";
    for (const stamp of sheet) {
      context.font = `${stamp.heading ? "bold " : ""}${stamp.size}px Arial, sans-serif`;
      context.fillText(stamp.value, stamp.x, stamp.y);
    }
    const image = await pdf.embedPng(await canvas.encode("png"));
    page.drawImage(image, { x: 0, y: 0, width, height });
  }
  return Buffer.from(await pdf.save());
}
