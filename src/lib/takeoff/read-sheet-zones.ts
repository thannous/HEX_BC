import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { PLAN_WORD_CONFIDENCE } from "@/lib/imports/pdf-zone-reader-ocr-models";
import { readPlanTexts } from "./plan-pdf-client";
import { proposeSheetZones } from "./propose-sheet-zones";

const fingerprints = new WeakMap<PDFDocumentProxy, Promise<string>>();
export function planFingerprint(pdf: PDFDocumentProxy) {
  let hash = fingerprints.get(pdf);
  if (!hash) {
    hash = pdf.getData().then(async bytes => {
      const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
      return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    });
    fingerprints.set(pdf, hash);
  }
  return hash;
}

export async function readSheetZones(page: PDFPageProxy, canvas: HTMLCanvasElement, signal: AbortSignal) {
  const size = page.getViewport({ scale: 1 });
  const image = document.createElement("canvas");
  const factor = Math.min(1, 1800 / Math.max(canvas.width, canvas.height));
  image.width = Math.max(1, Math.round(canvas.width * factor));
  image.height = Math.max(1, Math.round(canvas.height * factor));
  const ctx = image.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw Error("Image inaccessible");
  ctx.drawImage(canvas, 0, 0, image.width, image.height);
  const raster = ctx.getImageData(0, 0, image.width, image.height);
  image.width = image.height = 0;
  const { texts } = await readPlanTexts(page);
  signal.throwIfAborted();
  const native = proposeSheetZones(raster, size, texts);
  if (native.length || texts.length > 10) return native;
  const { readPlanSheetImage } = await import("@/lib/imports/pdf-zone-reader-ocr");
  signal.throwIfAborted();
  const { tokens, width, height } = await readPlanSheetImage(page, signal);
  const sx = size.width / width, sy = size.height / height;
  return proposeSheetZones(raster, size, tokens.filter(t => !t.clipped && (t.confidence ?? 0) >= PLAN_WORD_CONFIDENCE).map(t => ({
    str: t.str, x: t.x * sx, y: t.y * sy, width: t.w * sx, height: t.h * sy, angle: 0,
  })));
}
