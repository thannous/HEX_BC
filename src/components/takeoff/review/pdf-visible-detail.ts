import type { PDFPageProxy, RenderTask } from "pdfjs-dist";
import { PDF_MAX_CANVAS_PIXELS, PDF_MAX_DEVICE_PIXEL_RATIO, pdfCanvasScale, type PdfPoint } from "@/lib/takeoff/pdf-page-geometry";

const DETAIL_PIXELS = 4 * 1024 * 1024;

/** A part of the page in its own CSS pixels at one screen scale, from the page's top left corner. */
export type PdfDetailArea = { left: number; top: number; width: number; height: number };

/**
 * The bounds pdf.js recorded for each operation of a page on a full render (`recordOperations`, kept on the page as
 * `recordedBBoxes`), normalised on the page drawn. pdf.js's own viewer draws its detail view through them.
 */
export type PdfOperationBounds = {
  isEmpty(index: number): boolean;
  minX(index: number): number;
  minY(index: number): number;
  maxX(index: number): number;
  maxY(index: number): number;
};

export function recordedOperationBounds(page: PDFPageProxy): PdfOperationBounds | null {
  return (page.recordedBBoxes as PdfOperationBounds | null | undefined) ?? null;
}

/** The sharp tile of the part of a page a frame shows, ready to be drawn. */
export type PdfDetail = {
  scale: number;
  /** Requested backing pixels per CSS pixel, after applying the tile cap. */
  density: number;
  /** What the frame shows of the page. */
  visible: PdfDetailArea;
  /** What the tile covers: the part shown and a margin around it, within the tile's pixel budget. */
  area: PdfDetailArea;
  bytes: number;
  render(target: HTMLCanvasElement): RenderTask;
};

/**
 * The visible patch of a page whose full-size bitmap is limited by the reader's pixel budget at this scale (`maxPixels`,
 * the base canvas's ceiling), drawn at the screen's sharpness with a margin around it (as pdf.js's detail view: a pan that
 * stays inside it draws nothing). `frame` is the frame's size, read when it was laid out, never measured here.
 *
 * Once pdf.js has recorded the bounds of the page's operations (a full render with `recordOperations`), only the
 * operations that reach the tile are run: on a fictional A0 of 634,000 operations, 31 ms at 16 × instead of 503 ms, for
 * the same pixels (pdf-bench).
 */
export function preparePdfDetail(page: PDFPageProxy, scale: number, frame: { width: number; height: number },
  offset: PdfPoint, maxPixels = PDF_MAX_CANVAS_PIXELS): PdfDetail | null {
  const dpr = Math.min(window.devicePixelRatio || 1, PDF_MAX_DEVICE_PIXEL_RATIO);
  const unit = page.getViewport({ scale: 1 });
  // The base canvas's pixels per CSS pixel at this scale: under the screen's sharpness only past its ceiling.
  const baseScale = pdfCanvasScale(unit, scale, dpr, maxPixels);
  if (!(baseScale > 0) || baseScale >= scale * dpr) return null;

  // This viewport includes the PDF's CropBox, /Rotate and UserUnit. Intersect in page-local CSS pixels,
  // the same coordinates used by the markup; its containing element already supplies the pan translation.
  const viewport = page.getViewport({ scale });
  const left = Math.max(0, -offset.x);
  const top = Math.max(0, -offset.y);
  const width = Math.min(viewport.width, frame.width - offset.x) - left;
  const height = Math.min(viewport.height, frame.height - offset.y) - top;
  if (!(width > 0 && height > 0)) return null;
  const visible = { left, top, width, height };

  // A margin on each side, as large as the budget leaves at the screen's sharpness (at most the patch's own size).
  const margin = Math.min(1, Math.max(0, (Math.sqrt(DETAIL_PIXELS / (width * height * dpr * dpr)) - 1) / 2));
  const areaLeft = Math.max(0, left - width * margin);
  const areaTop = Math.max(0, top - height * margin);
  const area = {
    left: areaLeft, top: areaTop,
    width: Math.min(viewport.width, left + width * (1 + margin)) - areaLeft,
    height: Math.min(viewport.height, top + height * (1 + margin)) - areaTop,
  };

  const ratio = Math.min(dpr, Math.sqrt(DETAIL_PIXELS / (area.width * area.height)));
  const pixelsX = Math.min(DETAIL_PIXELS, Math.max(1, Math.floor(area.width * ratio)));
  const pixelsY = Math.min(Math.floor(DETAIL_PIXELS / pixelsX), Math.max(1, Math.floor(area.height * ratio)));
  const xScale = pixelsX / area.width;
  const yScale = pixelsY / area.height;
  // Skip another render for a rounding difference or if this screen-sized patch adds no useful resolution.
  if (Math.min(xScale, yScale) <= 1.05 * (baseScale / scale)) return null;

  return {
    scale,
    density: ratio,
    visible,
    area,
    bytes: 4 * pixelsX * pixelsY,
    render(target: HTMLCanvasElement) {
      target.width = pixelsX;
      target.height = pixelsY;
      Object.assign(target.style, {
        left: `${area.left}px`, top: `${area.top}px`, width: `${area.width}px`, height: `${area.height}px`,
      });
      const bounds = recordedOperationBounds(page);
      const minX = area.left / viewport.width, maxX = (area.left + area.width) / viewport.width;
      const minY = area.top / viewport.height, maxY = (area.top + area.height) / viewport.height;
      return page.render({
        canvas: target, viewport, transform: [xScale, 0, 0, yScale, -area.left * xScale, -area.top * yScale],
        operationsFilter: bounds ? (index: number) => !bounds.isEmpty(index)
          && bounds.minX(index) <= maxX && bounds.maxX(index) >= minX && bounds.minY(index) <= maxY && bounds.maxY(index) >= minY
          : undefined,
      });
    },
  };
}

/** Whether a tile drawn at `scale` over `area` still shows all the frame shows at that scale: no render is needed. */
export function pdfDetailCovers(tile: { scale: number; area: PdfDetailArea }, detail: Pick<PdfDetail, "scale" | "visible">) {
  const slack = 0.5;
  return Math.abs(tile.scale - detail.scale) <= 1e-9 * detail.scale
    && detail.visible.left >= tile.area.left - slack && detail.visible.top >= tile.area.top - slack
    && detail.visible.left + detail.visible.width <= tile.area.left + tile.area.width + slack
    && detail.visible.top + detail.visible.height <= tile.area.top + tile.area.height + slack;
}
