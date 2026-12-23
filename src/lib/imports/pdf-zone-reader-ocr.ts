// Crop transform, DPI and canvas lifetime from OpenTakeoff v1.0.16 (AGPL-3.0), ocr/rasterize.ts.
// This blob (3f1996e926bc5f04e655dc614ed1c2dfcab1bd9d) was also published under
// Apache-2.0 at 84c7f48e458f6cd74f694e3a970dd011c73a8f2e. The adaptation uses that grant.
// Copyright 2026 Kentucky AI and the OpenTakeoff contributors.
// MergeOne changes: accept viewport points for a single bounded DPGF selection.
import { AnnotationMode, type PDFPageProxy } from "pdfjs-dist";

import type { ZoneToken } from "./pdf-zone-reader-layout";
import { OCR_BOX_PADDING } from "./pdf-zone-reader-ocr-models";

type Rect = { left: number; top: number; right: number; bottom: number };
export type ZoneRaster = { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> };
export type OcrRequest = ZoneRaster & { content: "price-table" | "plan-sheet" };
export type OcrReply = { tokens: ZoneToken[] } | { error: string };

export class ZoneRasterTooLargeError extends Error {}

const OCR_SCALE = 216 / 72;
const OCR_MAX_SIDE = 4096;
const OCR_MAX_PIXELS = 10_000_000;
/** A dense table takes 35 s on a fast computer, and its first reading downloads 31 MB of models as well. */
const OCR_TIMEOUT_MS = { "price-table": 180_000, "plan-sheet": 60_000 };

async function rasterizeRegion(page: PDFPageProxy, region: Rect, signal?: AbortSignal, minZoom = 1.5): Promise<ZoneRaster & { zoom: number }> {
  signal?.throwIfAborted();
  const w = region.right - region.left;
  const h = region.bottom - region.top;
  const zoom = Math.min(OCR_SCALE, OCR_MAX_SIDE / w, OCR_MAX_SIDE / h, Math.sqrt(OCR_MAX_PIXELS / (w * h)));
  if (zoom < minZoom) throw new ZoneRasterTooLargeError();
  const canvas = document.createElement("canvas");
  let onAbort: (() => void) | undefined;
  try {
    canvas.width = Math.max(1, Math.floor(w * zoom));
    canvas.height = Math.max(1, Math.floor(h * zoom));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Un contexte Canvas 2D est nécessaire.");
    const task = page.render({ canvas, canvasContext: context, background: "#ffffff", annotationMode: AnnotationMode.DISABLE,
      viewport: page.getViewport({ scale: zoom }), transform: [1, 0, 0, 1, -region.left * zoom, -region.top * zoom] });
    onAbort = () => task.cancel();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await task.promise;
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    }
    signal?.throwIfAborted();
    return { width: canvas.width, height: canvas.height, zoom, rgba: context.getImageData(0, 0, canvas.width, canvas.height).data };
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    canvas.width = canvas.height = 0;
  }
}

function recognize({ width, height, rgba }: ZoneRaster, content: OcrRequest["content"], signal?: AbortSignal): Promise<ZoneToken[]> {
  signal?.throwIfAborted();
  const worker = new Worker(new URL("./pdf-zone-reader-ocr.worker.ts", import.meta.url), { type: "module" });
  return new Promise((resolve, reject) => {
    const close = () => {
      worker.terminate();
      clearTimeout(deadline);
      signal?.removeEventListener("abort", cancelled);
    };
    const cancelled = () => { close(); reject(signal?.reason); };
    const deadline = setTimeout(() => { close(); reject(new Error("Le délai de lecture locale a été dépassé.")); }, OCR_TIMEOUT_MS[content]);
    signal?.addEventListener("abort", cancelled, { once: true });
    worker.onmessage = ({ data }: MessageEvent<OcrReply>) => {
      close();
      if ("error" in data) reject(new Error(data.error));
      else resolve(data.tokens);
    };
    worker.onerror = (error) => { close(); reject(new Error(error.message || "Le lecteur local est indisponible.")); };
    worker.onmessageerror = () => { close(); reject(new Error("Réponse illisible du lecteur local.")); };
    try {
      worker.postMessage({ width, height, rgba, content } satisfies OcrRequest, [rgba.buffer]);
    } catch (error) {
      close();
      reject(error);
    }
  });
}

/**
 * A word without the recognizer's side margins: with them, neighbouring headings touch and amounts cross their column's edge.
 * PP-OCRv6 writes most diameters with the empty set sign, and a minus alone as a Chinese numeral.
 */
function tableWord(token: ZoneToken): ZoneToken {
  const { paddingHorizontal, paddingVertical } = OCR_BOX_PADDING;
  const margin = Math.min(token.h * paddingHorizontal / (1 + 2 * paddingVertical), token.w / 3);
  return { ...token, str: token.str.replaceAll("∅", "Ø").replace(/^[一二]$/u, "-"), x: token.x + margin, w: token.w - 2 * margin };
}

export async function readDpgfZoneImage(page: PDFPageProxy, region: Rect, signal?: AbortSignal) {
  const raster = await rasterizeRegion(page, region, signal);
  const tokens = await recognize(raster, "price-table", signal);
  return { width: raster.width, tokens: tokens.map(tableWord) };
}

/** Large drawing titles can be read below 108 dpi. Keep the same memory and side limits as the table reader. */
export async function readPlanSheetImage(page: PDFPageProxy, signal: AbortSignal) {
  const size = page.getViewport({ scale: 1 });
  const image = await rasterizeRegion(page, { left: 0, top: 0, right: size.width, bottom: size.height }, signal, 0.5);
  return { width: image.width, height: image.height, zoom: image.zoom, tokens: await recognize(image, "plan-sheet", signal) };
}
