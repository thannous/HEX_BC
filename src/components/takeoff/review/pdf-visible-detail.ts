import type { PDFPageProxy } from "pdfjs-dist";
import { PDF_MAX_DEVICE_PIXEL_RATIO, pdfCanvasScale, type PdfPoint } from "@/lib/takeoff/pdf-page-geometry";

const DETAIL_PIXELS = 4 * 1024 * 1024;

/** The visible patch of a page whose full-size bitmap is already limited by the reader's pixel budget. */
export function preparePdfDetail(
  page: PDFPageProxy, scale: number, base: HTMLCanvasElement, frame: HTMLElement, offset: PdfPoint,
) {
  const dpr = Math.min(window.devicePixelRatio || 1, PDF_MAX_DEVICE_PIXEL_RATIO);
  const unit = page.getViewport({ scale: 1 });
  if (!base.width || !base.height || pdfCanvasScale(unit, scale, dpr) >= scale * dpr) return null;

  // This viewport includes the PDF's CropBox, /Rotate and UserUnit. Intersect in page-local CSS pixels,
  // the same coordinates used by the markup; its containing element already supplies the pan translation.
  const viewport = page.getViewport({ scale });
  const left = Math.max(0, -offset.x);
  const top = Math.max(0, -offset.y);
  const width = Math.min(viewport.width, frame.clientWidth - offset.x) - left;
  const height = Math.min(viewport.height, frame.clientHeight - offset.y) - top;
  if (!(width > 0 && height > 0)) return null;

  const ratio = Math.min(dpr, Math.sqrt(DETAIL_PIXELS / (width * height)));
  const pixelsX = Math.min(DETAIL_PIXELS, Math.max(1, Math.floor(width * ratio)));
  const pixelsY = Math.min(Math.floor(DETAIL_PIXELS / pixelsX), Math.max(1, Math.floor(height * ratio)));
  const xScale = pixelsX / width;
  const yScale = pixelsY / height;
  // Skip another render for a rounding difference or if this screen-sized patch adds no useful resolution.
  if (Math.min(xScale, yScale) <= 1.05 * Math.max(base.width / viewport.width, base.height / viewport.height)) return null;

  return {
    bytes: 4 * pixelsX * pixelsY,
    render(target: HTMLCanvasElement) {
      target.width = pixelsX;
      target.height = pixelsY;
      Object.assign(target.style, {
        left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
      });
      return page.render({ canvas: target, viewport, transform: [xScale, 0, 0, yScale, -left * xScale, -top * yScale] });
    },
  };
}
