import { CAD_PATH_CLOSED, CAD_PATH_FILLED, type CadDrawing } from "./model";

/** Decimal PDF operands must never contain exponent notation. */
export const pdfNumber = (value: number) => String(Math.round(value * 1e6) / 1e6);
export function pdfColor(color: number, operator: "RG" | "rg") {
  const rgb = color === 0xffffff ? 0 : color;
  return [rgb >> 16 & 255, rgb >> 8 & 255, rgb & 255].map(channel => pdfNumber(channel / 255)).join(" ") + " " + operator;
}

export function cadPdfPath({ paths, points }: CadDrawing, index: number,
  px = pdfNumber, py = pdfNumber, paint = true) {
  const start = paths.start[index], flags = paths.flags[index];
  let ops = `${px(points[2 * start])} ${py(points[2 * start + 1])} m`;
  for (let at = start + 1, end = start + paths.size[index]; at < end; at++) ops += ` ${px(points[2 * at])} ${py(points[2 * at + 1])} l`;
  if (!paint) return ops + " h";
  return ops + ((flags & CAD_PATH_FILLED) ? " h f" : (flags & CAD_PATH_CLOSED) ? " h S" : " S");
}
