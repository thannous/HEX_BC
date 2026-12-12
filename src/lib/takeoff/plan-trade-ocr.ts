import type { PDFPageProxy } from "pdfjs-dist";

import { readSheetOcr } from "./plan-sheet-ocr";
import { compactSearchText, indexPlanSheet, type PlanSearchSheetIndex } from "./plan-search";

// As for printed scales, a clipped or uncertain word cannot identify the item.
const MIN_CONFIDENCE = 0.85;
export type TradeScanIndex = PlanSearchSheetIndex & { uncertain: ReadonlySet<number> };

/**
 * Read just the requested sheet in the local OCR worker. Its temporary canvas is already
 * cropped and rotated by PDF.js. Map its boxes back with the actual rendering scale, since
 * dividing by the rounded canvas dimensions would shift labels at the far edge of the sheet.
 */
export async function readTradeScan(page: PDFPageProxy, sheetId: string, signal: AbortSignal, contentHash?: () => Promise<string>): Promise<TradeScanIndex> {
  const image = await readSheetOcr(page, signal, contentHash);
  signal.throwIfAborted();
  const { width, height } = page.getViewport({ scale: 1 });
  const { zoom } = image;
  const uncertain = new Set<number>();
  const texts = [];
  for (const { str, x, y, w, h, clipped, confidence } of image.tokens) {
    if (!(x >= 0 && y >= h && w > 0 && h > 0 && x + w <= image.width && y <= image.height)) continue;
    // A weak word is still a physical part of the label. Dropping "armé" would
    // turn "Mur béton armé" into a confident match for "Mur béton".
    const weak = clipped || confidence === undefined || !(confidence >= MIN_CONFIDENCE && confidence <= 1);
    if (weak) uncertain.add(texts.length);
    // Keep an unreadable token's box even when the index would omit its punctuation.
    const word = weak && !compactSearchText(str) ? "illisible" : str;
    // The worker returns the bottom of the box as the baseline, in visible page order.
    texts.push({ str: word, x: x / zoom, y: y / zoom, width: w / zoom, height: h / zoom, angle: 0 });
  }
  return { ...indexPlanSheet(sheetId, texts, { width, height }), uncertain };
}
