import type { ZoneToken } from "./pdf-zone-reader-layout";
import { OCR_BOX_PADDING } from "./pdf-zone-reader-ocr-models";

const AMOUNT = /^\d[\d .]*(?:,\d+)?\s*(?:€|EUR)?$/u;

/**
 * The minus signs the detector leaves out: a spreadsheet can print one alone at the left edge of the cell, far from its
 * amount, which then reads as positive. Looks for a single short stroke, at the height of the digits, between an amount and
 * the word before it. Each comes back as a word of no confidence: it asks for a check, it never changes a sign by itself.
 */
export function loneMinuses({ width, height, rgba }: { width: number; height: number; rgba: Uint8ClampedArray }, tokens: readonly ZoneToken[]) {
  const { paddingHorizontal, paddingVertical } = OCR_BOX_PADDING;
  const light = (x: number, y: number) => rgba[4 * (y * width + x) + 1];
  return tokens.flatMap((amount): ZoneToken[] => {
    if (!AMOUNT.test(amount.str.trim())) return [];
    const text = amount.h / (1 + 2 * paddingVertical);
    const middle = amount.y - amount.h / 2;
    const top = Math.max(0, Math.round(middle - 0.6 * text)), bottom = Math.min(height - 1, Math.round(middle + 0.6 * text));
    let paper = 0, ink = 255;
    for (let y = top; y <= bottom; y += 1) {
      for (let x = Math.max(0, Math.round(amount.x)); x < Math.min(width, amount.x + amount.w); x += 1) {
        paper = Math.max(paper, light(x, y));
        ink = Math.min(ink, light(x, y));
      }
    }
    const from = tokens.reduce((edge, { x, y, w, h }) => (
      x < amount.x && Math.abs(y - h / 2 - middle) < 0.6 * text ? Math.max(edge, x + w - paddingHorizontal * text / 2) : edge), 0);
    const strokes: Array<{ left: number; right: number; top: number; bottom: number }> = [];
    let open = false;
    for (let x = Math.ceil(from); x < Math.min(width, amount.x + paddingHorizontal * text / 2); x += 1) {
      let first = -1, last = -1;
      for (let y = top; y <= bottom; y += 1) {
        if (light(x, y) >= (paper + ink) / 2) continue;
        if (first < 0) first = y;
        last = y;
      }
      const stroke = strokes.at(-1);
      if (first >= 0 && open && stroke) {
        stroke.right = x;
        stroke.top = Math.min(stroke.top, first);
        stroke.bottom = Math.max(stroke.bottom, last);
      } else if (first >= 0) strokes.push({ left: x, right: x, top: first, bottom: last });
      open = first >= 0;
    }
    const dashes = strokes.filter((stroke) => {
      const w = stroke.right - stroke.left + 1, h = stroke.bottom - stroke.top + 1;
      return w >= 0.2 * text && w <= 1.1 * text && h <= 0.25 * text && h <= 0.6 * w && Math.abs((stroke.top + stroke.bottom) / 2 - middle) <= 0.3 * text;
    });
    // Several are a leader line or an empty cell's dashes.
    if (dashes.length !== 1) return [];
    const [{ left, right }] = dashes;
    return [{ str: "-", x: left, y: amount.y, w: right - left + 1, h: amount.h, confidence: 0, clipped: false }];
  });
}
