import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, rgb } from "pdf-lib";

type SymbolPlacement = { page: number; x: number; y: number; scale?: number; angle?: number; legend?: boolean; lookalike?: boolean };
type EquipmentFamily = "valve" | "diffuser";

export const SYMBOL_SHEET = { width: 640, height: 480 };
export const EXAMPLE = { page: 2, x: 82, y: 87 };
export const LEGEND_COPY = { page: 2, x: 142, y: 87 };
export const FALSE_POSITIVE = { page: 2, x: 535, y: 192 };
export const MANUAL = { page: 2, x: 215, y: 328, scale: 4.65 };
export const OUTSIDE = { page: 3, x: 295, y: 162 };
const EXTRA = { page: 7, x: 365, y: 189, angle: Math.PI / 2 };
export const VECTOR_ORACLE: SymbolPlacement[] = [{ page: 2, x: 294, y: 152 }, { page: 2, x: 408, y: 241, scale: 1.15 }, EXTRA, MANUAL];
export const RASTER_ORACLE: SymbolPlacement[] = [{ page: 2, x: 294, y: 152 }, { page: 2, x: 408, y: 241, scale: 1.16 }, EXTRA, MANUAL];
export const ANNEX_ORACLE: SymbolPlacement[] = [{ page: 2, x: 326, y: 168, scale: 0.9 }];

export const REVIEW_EXAMPLE = { page: 2, x: 122, y: 165 };
export const REVIEW_LEGEND = { page: 2, x: 91, y: 88, legend: true };
export const REVIEW_LOOKALIKE = { page: 2, x: 525, y: 219, lookalike: true };
export const PILOT_LOOKALIKES = [REVIEW_LOOKALIKE, { page: 7, x: 330, y: 320, lookalike: true }];
export const REVIEW_EQUIPMENT: readonly SymbolPlacement[] = [
  REVIEW_EXAMPLE, { page: 2, x: 248, y: 165 }, { page: 2, x: 391, y: 152 },
  { page: 2, x: 161, y: 274 }, { page: 2, x: 320, y: 310 }, { page: 2, x: 478, y: 315 },
  { page: 7, x: 122, y: 166 }, { page: 7, x: 260, y: 212 }, { page: 7, x: 392, y: 153 }, { page: 7, x: 526, y: 292 },
];

// Two triangles and a stem with an asymmetric handle. Points are specified in
// the PDF viewer's visible page frame, above each image-generation step.
const PATHS = {
  valve: [
    [[-12, -7], [-12, 7], [0, 0], [-12, -7]],
    [[12, -7], [12, 7], [0, 0], [12, -7]],
    [[0, 0], [0, -11], [5, -11], [5, -8]],
  ],
  diffuser: [
    [[-11, -11], [11, -11], [11, 11], [-11, 11], [-11, -11]],
    [[-8, -8], [8, 8]],
    [[8, -8], [-8, 8]],
  ],
};

function strokes(shape: SymbolPlacement, family: EquipmentFamily) {
  const scale = shape.scale ?? 1;
  const cos = Math.cos(shape.angle ?? 0);
  const sin = Math.sin(shape.angle ?? 0);
  return PATHS[family].map((part) => part.map(([x, y]) => ({
    x: shape.x + scale * (x * cos - y * sin), y: shape.y + scale * (x * sin + y * cos),
  })));
}

export async function symbolSearchPdf(kind: "vector" | "raster", symbols: readonly SymbolPlacement[], family: EquipmentFamily = "valve") {
  const pdf = await PDFDocument.create();
  const { width, height } = SYMBOL_SHEET;
  for (let number = 1; number <= 9; number++) {
    const page = pdf.addPage([width, height]);
    const shapes = symbols.filter((symbol) => symbol.page === number);
    if (kind === "vector") {
      for (const shape of shapes) {
        if (shape.legend) page.drawText("LÉGENDE", { x: shape.x - 26, y: height - shape.y + 22, size: 12 });
        if (shape.lookalike) {
          // A red identification stroke belongs only to the fixture’s other device.
          page.drawLine({ start: { x: shape.x + 14, y: height - shape.y + 7 },
            end: { x: shape.x + 18, y: height - shape.y + 11 }, thickness: 1.8, color: rgb(0.9, 0.05, 0.05) });
        }
        for (const path of strokes(shape, family)) {
          for (let i = 1; i < path.length; i++) {
            page.drawLine({ start: { x: path[i - 1].x, y: height - path[i - 1].y },
              end: { x: path[i].x, y: height - path[i].y }, thickness: 1.25 * (shape.scale ?? 1) });
          }
        }
      }
      continue;
    }
    const canvas = createCanvas(width * 2, height * 2);
    const context = canvas.getContext("2d");
    context.scale(2, 2);
    context.fillStyle = "#fcfcfb";
    context.fillRect(0, 0, width, height);
    for (const shape of shapes) {
      if (shape.legend) {
        context.fillStyle = "#292929";
        context.font = "12px sans-serif";
        context.fillText("LÉGENDE", shape.x - 26, shape.y - 22);
      }
      if (shape.lookalike) {
        context.strokeStyle = "#e60d0d";
        context.lineWidth = 1.8;
        context.beginPath();
        context.moveTo(shape.x + 14, shape.y - 7);
        context.lineTo(shape.x + 18, shape.y - 11);
        context.stroke();
      }
      context.strokeStyle = "#292929";
      context.lineWidth = 1.2 * (shape.scale ?? 1);
      for (const path of strokes(shape, family)) {
        context.beginPath();
        context.moveTo(path[0].x, path[0].y);
        for (const { x, y } of path.slice(1)) context.lineTo(x, y);
        context.stroke();
      }
    }
    const image = await pdf.embedJpg(await canvas.encode("jpeg", 90));
    page.drawImage(image, { x: 0, y: 0, width, height });
  }
  return Buffer.from(await pdf.save());
}
