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
export type OcrRequest = ZoneRaster & { content: "price-table" | "plan" };
export type OcrReply = { tokens: ZoneToken[] } | { error: string };

export class ZoneRasterTooLargeError extends Error {}

const OCR_SCALE = 216 / 72;
const OCR_MAX_SIDE = 4096;
const OCR_MAX_PIXELS = 10_000_000;
/** A dense image takes 35 s on a fast computer, and the first reading downloads 31 MB of models as well. */
const OCR_TIMEOUT_MS = 180_000;

async function rasterizeRegion(page: PDFPageProxy, region: Rect, signal?: AbortSignal, minZoom = 1.5, maxZoom = OCR_SCALE): Promise<ZoneRaster & { zoom: number }> {
  signal?.throwIfAborted();
  const w = region.right - region.left;
  const h = region.bottom - region.top;
  const zoom = Math.min(maxZoom, OCR_MAX_SIDE / w, OCR_MAX_SIDE / h, Math.sqrt(OCR_MAX_PIXELS / (w * h)));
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

/** A worker of its own, which keeps the models loaded from one image to the next. It reads one image at a time, until it is closed. */
function openOcr(signal?: AbortSignal) {
  signal?.throwIfAborted();
  let worker: Worker | undefined;
  const close = () => {
    worker?.terminate();
    signal?.removeEventListener("abort", close);
  };
  signal?.addEventListener("abort", close, { once: true });
  const read = (raster: ZoneRaster, content: OcrRequest["content"]) => new Promise<ZoneToken[]>((resolve, reject) => {
    signal?.throwIfAborted();
    const settle = () => {
      clearTimeout(deadline);
      signal?.removeEventListener("abort", cancelled);
    };
    const fail = (error: unknown) => { settle(); reject(error); };
    const cancelled = () => fail(signal?.reason);
    const deadline = setTimeout(() => fail(new Error("Le délai de lecture locale a été dépassé.")), OCR_TIMEOUT_MS);
    signal?.addEventListener("abort", cancelled, { once: true });
    // Not before the first image is drawn: a worker that cannot load tells it at once, to a listener that must be there.
    worker ??= new Worker(new URL("./pdf-zone-reader-ocr.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<OcrReply>) => {
      if ("error" in data) return fail(new Error(data.error));
      settle();
      resolve(data.tokens);
    };
    worker.onerror = (error) => fail(new Error(error.message || "Le lecteur local est indisponible."));
    worker.onmessageerror = () => fail(new Error("Réponse illisible du lecteur local."));
    try {
      worker.postMessage({ ...raster, content } satisfies OcrRequest, [raster.rgba.buffer]);
    } catch (error) {
      fail(error);
    }
  });
  return { read, close };
}

async function recognize(raster: ZoneRaster, content: OcrRequest["content"], signal?: AbortSignal) {
  const ocr = openOcr(signal);
  try {
    return await ocr.read(raster, content);
  } finally {
    ocr.close();
  }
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
  return { width: image.width, height: image.height, zoom: image.zoom, tokens: await recognize(image, "plan", signal) };
}

/** 200 dpi, a plan scanner's own: a letter of 2.5 mm is 20 pixels high. */
const PLAN_PART_ZOOM = 200 / 72;
const PLAN_PART_SIDE = 2048 / PLAN_PART_ZOOM;
/** 24 mm: most labels are whole in one of the two parts that share them. */
const PLAN_PART_OVERLAP = 192 / PLAN_PART_ZOOM;

/** The parts of a sheet too large to be read in one image at this resolution, row by row; none when one image is enough. */
export function planSheetParts({ width, height }: { width: number; height: number }): Rect[] {
  if (Math.min(OCR_MAX_SIDE / Math.max(width, height), Math.sqrt(OCR_MAX_PIXELS / (width * height))) >= PLAN_PART_ZOOM) return [];
  const starts = (length: number) => {
    const count = Math.max(1, Math.ceil((length - PLAN_PART_OVERLAP) / (PLAN_PART_SIDE - PLAN_PART_OVERLAP)));
    return Array.from({ length: count }, (_, i) => i && i * (length - PLAN_PART_SIDE) / (count - 1));
  };
  return starts(height).flatMap((top) => starts(width).map((left) => ({ left, top,
    right: Math.min(width, left + PLAN_PART_SIDE), bottom: Math.min(height, top + PLAN_PART_SIDE) })));
}

/** Reads the parts of a sheet one after the other, their words in the page's points. */
export function openPlanPartReader(page: PDFPageProxy, signal: AbortSignal) {
  const ocr = openOcr(signal);
  return {
    async read(part: Rect): Promise<ZoneToken[]> {
      const image = await rasterizeRegion(page, part, signal, 1.5, PLAN_PART_ZOOM);
      const { zoom } = image;
      return (await ocr.read(image, "plan")).map((word) => ({ ...word, x: part.left + word.x / zoom, y: part.top + word.y / zoom, w: word.w / zoom, h: word.h / zoom }));
    },
    close: ocr.close,
  };
}
