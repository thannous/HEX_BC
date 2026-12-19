import { readBits, type RasterPage } from "./count-marks-symbol-bits";
import type { Box, Point } from "./vectors/geometry";

/** A tap can stand in for the frame only on a compact mark or a bounded opening.
 * Stay within a 97 px window, independently of page size. Ambiguity leaves the manual frame available. */
export function scanFrame({ width, height, ink }: RasterPage, at: Point): Box | null {
  const x = Math.floor(at.x * width), y = Math.floor(at.y * height);
  if (x < 5 || y < 5 || x >= width - 5 || y >= height - 5) return null;
  const start = y * width + x;
  const bit = (i: number) => ink instanceof DataView ? readBits(ink, i) & 1 : ink[i];
  let left = x, right = x, top = y, bottom = y;
  if (bit(start)) {
    // Follow the isolated ink, leaving a little room for its outer rim on a faded scan.
    const queue = [start], seen = new Set(queue);
    for (const p of queue) {
      const col = p % width, row = Math.floor(p / width);
      if (col < 2 || row < 2 || col >= width - 2 || row >= height - 2 || Math.abs(col - x) > 40 || Math.abs(row - y) > 40) return null;
      left = Math.min(left, col); right = Math.max(right, col);
      top = Math.min(top, row); bottom = Math.max(bottom, row);
      for (const next of [p - 1, p + 1, p - width, p + width]) {
        if (!seen.has(next) && bit(next)) { seen.add(next); queue.push(next); }
      }
    }
    const w = right - left + 1, h = bottom - top + 1;
    if (Math.min(w, h) < 9 || Math.max(w, h) > 1.4 * Math.min(w, h) || seen.size < 0.5 * w * h) return null;
    left -= 2; right += 2; top -= 2; bottom += 2;
  } else {
    // Project across several scan lines. A lone pixel or a fine hatch cannot close an opening.
    const edge = (step: number, across: number, room: number, offset = 0) => {
      for (let d = 1; d <= Math.min(42, room); d++) {
        let count = 0;
        for (let i = -4; i <= 4; i++) count += bit(start + offset + step * d + across * i);
        if (count >= 6) return d;
      }
      return 0;
    };
    const l = edge(-1, width, x), r = edge(1, width, width - x - 1);
    if (!l || !r || l + r < 10) return null;
    // Measure vertically through the opening, even if the tap is just inside the jamb.
    const offset = Math.round((r - l) / 2);
    const t = edge(-width, 1, y, offset), b = edge(width, 1, height - y - 1, offset);
    const w = l + r, h = t + b;
    if (Math.min(t, b) < 3 || h < 10 || Math.max(w, h) < 18 || Math.max(w, h) > 4 * Math.min(w, h)) return null;
    const dx = Math.min(6, Math.round(0.5 * w)), dy = Math.min(6, Math.round(0.5 * h));
    left -= l + dx; right += r + dx; top -= t + dy; bottom += b + dy;
    if (left < 0 || top < 0 || right >= width || bottom >= height) return null;
    // A grid repeats perfectly too. Its ruling continues across the corners on both axes.
    const continues = (from: number, to: number, step: number, across: number) => {
      // Allow for a slightly skewed scan, without looking through the next line.
      const printed = (i: number) => bit(i) || bit(i - across) || bit(i + across) || bit(i - 2 * across) || bit(i + 2 * across);
      let n = 0;
      for (let i = 2; i <= 5; i++) n += printed(from - i * step) + printed(to + i * step);
      return n >= 6;
    };
    const horizontal = (row: number) => continues(start + row * width - l, start + row * width + r, 1, width);
    const vertical = (col: number) => continues(start + col - t * width, start + col + b * width, width, 1);
    if ([horizontal(-t), horizontal(b), vertical(-l), vertical(r)].filter(Boolean).length >= 3) return null;
  }
  if (left < 0 || top < 0 || right >= width || bottom >= height) return null;
  return { x0: left / width, y0: top / height, x1: (right + 1) / width, y1: (bottom + 1) / height };
}
