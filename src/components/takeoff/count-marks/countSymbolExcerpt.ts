import { DESIGN_TOKENS } from "@/lib/design-tokens";

/** The size a symbol's excerpt is painted at (shown smaller, so it stays sharp). */
export const PREVIEW_WIDTH = 126;
export const PREVIEW_HEIGHT = 84;

/** Paints the part of the drawn sheet around a box (a share of the page), with a margin, fitted into the preview. */
export function paintExcerpt(sheet: HTMLCanvasElement, preview: HTMLCanvasElement, box: number[]) {
  const [x0, y0, x1, y1] = box;
  const marginX = (x1 - x0) * 0.4;
  const marginY = (y1 - y0) * 0.4;
  const left = Math.max(0, x0 - marginX) * sheet.width;
  const top = Math.max(0, y0 - marginY) * sheet.height;
  const width = Math.min(1, x1 + marginX) * sheet.width - left;
  const height = Math.min(1, y1 + marginY) * sheet.height - top;
  if (!(width > 0 && height > 0)) return;
  const context = preview.getContext("2d");
  if (!context) return;
  const scale = Math.min(preview.width / width, preview.height / height);
  const w = width * scale, h = height * scale;
  context.fillStyle = DESIGN_TOKENS.paper;
  context.fillRect(0, 0, preview.width, preview.height);
  context.drawImage(sheet, left, top, width, height, (preview.width - w) / 2, (preview.height - h) / 2, w, h);
}
