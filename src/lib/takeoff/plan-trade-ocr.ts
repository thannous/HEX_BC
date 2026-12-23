import type { PDFPageProxy } from "pdfjs-dist";

import { PLAN_WORD_CONFIDENCE } from "@/lib/imports/pdf-zone-reader-ocr-models";
import { readSheetText, type SheetText } from "./plan-sheet-ocr";
import type { Point } from "./vectors/geometry";
import { compactSearchText, indexPlanSheet, type PlanSearchSheetIndex } from "./plan-search";

/** What a scan says, and the pieces that cannot identify an item: clipped or uncertain words, as for printed scales. */
export type TradeScanIndex = PlanSearchSheetIndex & { uncertain: ReadonlySet<number> };

/**
 * The image read was already cropped and rotated by PDF.js. Map its boxes back with the actual rendering scale, since
 * dividing by the rounded canvas dimensions would shift labels at the far edge of the sheet.
 */
function indexScan(image: SheetText, sheetId: string, size: { width: number; height: number }): TradeScanIndex {
  const { zoom } = image;
  const uncertain = new Set<number>();
  const texts: Parameters<typeof indexPlanSheet>[1][number][] = [];
  for (const { id = texts.length, str, x, y, w, h, clipped, confidence } of image.tokens) {
    if (!(x >= 0 && y >= h && w > 0 && h > 0 && x + w <= image.width && y <= image.height)) continue;
    // A weak word is still a physical part of the label. Dropping "armé" would
    // turn "Mur béton armé" into a confident match for "Mur béton".
    const weak = clipped || confidence === undefined || !(confidence >= PLAN_WORD_CONFIDENCE && confidence <= 1);
    if (weak) uncertain.add(id);
    // Keep an unreadable token's box even when the index would omit its punctuation.
    const word = weak && !compactSearchText(str) ? "illisible" : str;
    // The worker returns the bottom of the box as the baseline, in visible page order.
    texts.push({ id, str: word, x: x / zoom, y: y / zoom, width: w / zoom, height: h / zoom, angle: 0 });
  }
  return { ...indexPlanSheet(sheetId, texts, size), uncertain };
}

/**
 * Read just the requested sheet in the local OCR worker. `near` is where the member looks, in the page's points, read first;
 * `onRead` takes the index of what is read so far, with its share of the sheet.
 */
export async function readTradeScan(page: PDFPageProxy, sheetId: string, signal: AbortSignal, contentHash?: () => Promise<string>,
  { near, onRead }: { near?: () => Point | null; onRead?: (index: TradeScanIndex, share: number) => void } = {}): Promise<TradeScanIndex> {
  const { width, height } = page.getViewport({ scale: 1 });
  const text = await readSheetText(page, signal, contentHash, { near,
    onRead: onRead && ((sofar) => onRead(indexScan(sofar, sheetId, { width, height }), sofar.share)) });
  signal.throwIfAborted();
  return indexScan(text, sheetId, { width, height });
}
