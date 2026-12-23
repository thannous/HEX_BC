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
    const start = Math.max(0, Math.round(amount.x)), end = Math.min(width, Math.round(amount.x + amount.w));
    let brightest = 0, darkest = 255, sum = 0;
    for (let y = top; y <= bottom; y += 1) {
      for (let x = start; x < end; x += 1) {
        const value = light(x, y);
        brightest = Math.max(brightest, value);
        darkest = Math.min(darkest, value);
        sum += value;
      }
    }
    // The background covers most of the amount, white or not.
    const half = (brightest + darkest) / 2, onDark = sum < half * (bottom - top + 1) * (end - start);
    const inked = (x: number, y: number) => light(x, y) < half !== onDark;
    const from = Math.ceil(tokens.reduce((edge, { x, y, w, h }) => (
      x < amount.x && Math.abs(y - h / 2 - middle) < 0.6 * text ? Math.max(edge, x + w - paddingHorizontal * text / 2) : edge), 0));
    // The rows a horizontal rule crosses, where a tight line of the table lets it into the height of the digits.
    const rows: number[] = [];
    for (let y = top; y <= bottom; y += 1) {
      let run = 0, longest = 0;
      for (let x = from; x < end; x += 1) longest = Math.max(longest, run = inked(x, y) ? run + 1 : 0);
      if (longest < 2 * text) rows.push(y);
    }
    const strokes: Array<{ left: number; right: number; top: number; bottom: number }> = [];
    let open = false;
    for (let x = from; x < Math.min(width, amount.x + paddingHorizontal * text / 2); x += 1) {
      const ink = rows.filter((y) => inked(x, y));
      const first = ink[0], last = ink[ink.length - 1];
      const stroke = strokes.at(-1);
      // A vertical rule can touch the stroke or cross it.
      if (last - first + 1 > 0.35 * text) continue;
      if (!ink.length) open = false;
      else if (open && stroke) {
        stroke.right = x;
        stroke.top = Math.min(stroke.top, first);
        stroke.bottom = Math.max(stroke.bottom, last);
      } else {
        strokes.push({ left: x, right: x, top: first, bottom: last });
        open = true;
      }
    }
    const dashes = strokes.filter((stroke) => {
      const w = stroke.right - stroke.left + 1, h = stroke.bottom - stroke.top + 1;
      return w >= 0.2 * text && w <= 1.1 * text && h <= 0.35 * text && h <= 0.6 * w && Math.abs((stroke.top + stroke.bottom) / 2 - middle) <= 0.3 * text;
    });
    // Several are a leader line or an empty cell's dashes.
    if (dashes.length !== 1) return [];
    const [{ left, right }] = dashes;
    return [{ str: "-", x: left, y: amount.y, w: right - left + 1, h: amount.h, confidence: 0, clipped: false }];
  });
}
