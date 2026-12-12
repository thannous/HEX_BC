import type { PDFPageProxy } from "pdfjs-dist";
import type { Box } from "./vectors/geometry";
import { readSheetOcr } from "./plan-sheet-ocr";
import { readPlanTexts } from "./plan-pdf-client";
import { combinePrintedViews, printedFrames, printedViews, type PrintedViews } from "./printed-scale-views";

/** Reject an invisible PDF text box. Sample several scanlines for glyph strokes, not a solid fill or a rule. */
function hasInk(image: ImageData, size: { width: number; height: number }, box: Box) {
  let printed = 0;
  for (let row = 1; row < 10; row++) {
    const y = Math.floor((box.y0 + (box.y1 - box.y0) * row / 10) * image.height / size.height);
    let transitions = 0, dark = false;
    for (let column = 0; column < 64; column++) {
      const x = Math.floor((box.x0 + (box.x1 - box.x0) * column / 64) * image.width / size.width);
      const pixel = (y * image.width + x) * 4;
      const ink = image.data[pixel + 3] > 128 && image.data[pixel] + image.data[pixel + 1] + image.data[pixel + 2] < 630;
      if (ink !== dark) transitions++;
      dark = ink;
    }
    if (transitions >= 4 && ++printed >= 2) return true;
  }
  return false;
}

/** Read only on request, from the sheet being pointed. No page-wide calibration is produced. */
export async function readPrintedViews(page: PDFPageProxy, canvas: HTMLCanvasElement, signal: AbortSignal, contentHash?: () => Promise<string>): Promise<PrintedViews> {
  const size = page.getViewport({ scale: 1 });
  const image = document.createElement("canvas");
  const factor = Math.min(1, 1800 / Math.max(canvas.width, canvas.height));
  image.width = Math.round(canvas.width * factor);
  image.height = Math.round(canvas.height * factor);
  const context = image.getContext("2d", { willReadFrequently: true });
  if (!context) throw Error("Lecture du plan indisponible.");
  context.drawImage(canvas, 0, 0, image.width, image.height);
  const raster = context.getImageData(0, 0, image.width, image.height);
  const frames = printedFrames(raster, size);
  image.width = image.height = 0;
  if (!frames.length) return { views: [] };
  const { texts } = await readPlanTexts(page);
  signal.throwIfAborted();
  const { OPS } = await import("pdfjs-dist");
  const { fnArray } = await page.getOperatorList();
  signal.throwIfAborted();
  const paints = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat,
    OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup,
    OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask]);
  if (!fnArray.some(op => paints.has(op))) {
    return { views: printedViews(frames, texts, bounds => hasInk(raster, size, bounds)) };
  }

  // Check even a complete searchable layer against what the estimator sees on the rendered image.
  const views = printedViews(frames, texts);
  const { width, height, tokens } = await readSheetOcr(page, signal, contentHash);
  signal.throwIfAborted();
  const sx = size.width / width, sy = size.height / height;
  const scanned = printedViews(frames, tokens.map(t => ({
    str: t.str, x: t.x * sx, y: t.y * sy, width: t.w * sx, height: t.h * sy, angle: 0,
    confidence: t.confidence, clipped: t.clipped,
  })));
  return combinePrintedViews(views, texts, scanned);
}
