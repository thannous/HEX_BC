import * as bits from "./count-marks-symbol-bits";
import { boxArea, type Box } from "./vectors/geometry";

// Resolve the helpers once: in CommonJS workers, reading a live import
// inside every pixel window can otherwise invoke millions of getters.
const { countBits, indexRasterPage, patternWindows, probeCandidates, readBits, WINDOW } = bits;

type Bitmap = { width: number; height: number; ink: Uint8Array };
type Pixel = { x: number; y: number };
export type RasterSymbol = Bitmap & { pageWidth: number; pageHeight: number };
export type SymbolOccurrence = { box: Box; x: number; y: number; confidence: number };

const SCALES = [1, 0.9, 1.1, 0.78, 1.23, 0.68, 1.4];
const MAX_PATTERN_EDGE = 96;
const MIN_PATTERN_EDGE = 5;
const MAX_TENTATIVE_HITS = 1800;
const MAX_KEYPOINTS = 6000;
/**
 * A scan (or a page whose drawing is unknown) keeps the first tuning. A page drawn from its own vector drawing (too dense
 * for the vector matcher) has no noise: a copy matches its example almost exactly, while a table's cell, a title or a
 * crossing of pipes only resembles it (measured on a dense A0 sheet rendered at 4,800 px, a framed « WC » label: 131
 * places, 7 of them labels, with the first tuning; 9 places, all labels, with this one). There, a copy may hold less
 * extra ink and must score higher.
 */
const SCAN_MIN_CONFIDENCE = 0.86;
const SCAN_MAX_EXTRA_INK = 2.4;
const DRAWING_MIN_CONFIDENCE = 0.93;
const DRAWING_MAX_EXTRA_INK = 1.6;

export function symbolBitmap(width: number, height: number, rgba: Uint8ClampedArray): Bitmap {
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < ink.length; i++) {
    const p = i * 4;
    ink[i] = Number(rgba[p + 3] >= 128 && 3 * rgba[p] + 6 * rgba[p + 1] + rgba[p + 2] < 1700);
  }
  return { width, height, ink };
}

/** Remove the empty margin of the rectangle, keeping the pixels and their scale in the source sheet. */
export function cropRasterSymbol(page: Bitmap, box: Box): RasterSymbol | null {
  const left = Math.max(0, Math.floor(box.x0 * page.width));
  const top = Math.max(0, Math.floor(box.y0 * page.height));
  const right = Math.min(page.width, Math.ceil(box.x1 * page.width));
  const bottom = Math.min(page.height, Math.ceil(box.y1 * page.height));
  let x0 = right, x1 = left, y0 = bottom, y1 = top, dark = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      if (!page.ink[y * page.width + x]) continue;
      dark++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  }
  const width = x1 - x0;
  const height = y1 - y0;
  if (Math.min(width, height) < MIN_PATTERN_EDGE || Math.max(width, height) > MAX_PATTERN_EDGE
    || dark < 12 || dark > 0.85 * width * height) return null;
  const ink = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const first = (y + y0) * page.width + x0;
    ink.set(page.ink.subarray(first, first + width), y * width);
  }
  return { width, height, ink, pageWidth: page.width, pageHeight: page.height };
}

function spread(bitmap: Bitmap) {
  const { width, height, ink } = bitmap;
  const result = ink.slice();
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      result[i] |= ink[i - 1] | ink[i + 1] | ink[i - width] | ink[i + width];
    }
  }
  return { ...bitmap, ink: result };
}

function turn(symbol: RasterSymbol, scale: number, angle: number): Bitmap | null {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const width = Math.round(scale * (Math.abs(cos) * symbol.width + Math.abs(sin) * symbol.height));
  const height = Math.round(scale * (Math.abs(sin) * symbol.width + Math.abs(cos) * symbol.height));
  if (Math.min(width, height) < MIN_PATTERN_EDGE || Math.max(width, height) > MAX_PATTERN_EDGE) return null;
  const ink = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (x + 0.5 - width / 2) / scale;
      const dy = (y + 0.5 - height / 2) / scale;
      const sx = Math.floor(cos * dx + sin * dy + symbol.width / 2);
      const sy = Math.floor(-sin * dx + cos * dy + symbol.height / 2);
      if (sx >= 0 && sx < symbol.width && sy >= 0 && sy < symbol.height) {
        ink[y * width + x] = symbol.ink[sy * symbol.width + sx];
      }
    }
  }
  return { width, height, ink };
}

function offsets(bitmap: Bitmap, stride: number) {
  const indices: number[] = [];
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < bitmap.width; x++) {
      if (bitmap.ink[y * bitmap.width + x]) indices.push(y * stride + x);
    }
  }
  return indices;
}

/** Endpoints and bends provide anchor points for a limited rotation pass. Ignore straight strokes and solid regions. */
function interestAt({ width, ink }: Bitmap, i: number) {
  if (!ink[i]) return false;
  const neighbours = [ink[i - width - 1], ink[i - width], ink[i - width + 1], ink[i + 1],
    ink[i + width + 1], ink[i + width], ink[i + width - 1], ink[i - 1]];
  let count = 0;
  let transitions = 0;
  for (let j = 0; j < neighbours.length; j++) {
    count += neighbours[j];
    transitions += Number(neighbours[j] > neighbours[(j + 1) % neighbours.length]);
  }
  return count >= 1 && count <= 5 && (transitions !== 2 || !neighbours.some((value, j) => value && neighbours[(j + 4) % 8]));
}

function keypoints(bitmap: Bitmap, limit: number, deadline: number) {
  const points: Pixel[] = [];
  for (let y = 1; y < bitmap.height - 1; y++) {
    if (performance.now() >= deadline) return { points, limited: true };
    for (let x = 1; x < bitmap.width - 1; x++) {
      if (!interestAt(bitmap, y * bitmap.width + x)) continue;
      if (points.length >= limit) return { points, limited: true };
      points.push({ x, y });
    }
  }
  return { points, limited: false };
}

export function collapseSymbolOccurrences<T extends SymbolOccurrence>(hits: T[]) {
  const found: T[] = [];
  for (const hit of hits.sort((a, b) => b.confidence - a.confidence)) {
    const { box } = hit;
    const spans = (value: Box) => Math.min(value.x1 - value.x0, value.y1 - value.y0);
    if (found.some((other) => {
      const overlapX = Math.min(box.x1, other.box.x1) - Math.max(box.x0, other.box.x0);
      if (overlapX <= 0) return false;
      const overlapY = Math.min(box.y1, other.box.y1) - Math.max(box.y0, other.box.y0);
      if (overlapY <= 0) return false;
      const area = Math.min(boxArea(box), boxArea(other.box));
      return area > 0 && overlapX * overlapY >= area * 0.55
        && Math.hypot(hit.x - other.x, hit.y - other.y) <= 0.42 * Math.min(spans(box), spans(other.box));
    })) continue;
    found.push(hit);
  }
  return found;
}

export function matchRasterSymbol(page: Bitmap, symbol: RasterSymbol, options: {
  scale: number; deadline: number; maxHits: number; eligible: (centre: Pixel) => boolean;
  /** The page is drawn from its own vector drawing (no scan noise): the stricter tuning applies. */
  drawing?: boolean;
  /** Asked with the deadline: true stops the match as `limited`. */
  aborted?: () => boolean;
}) {
  const { original, tolerant, countInk } = indexRasterPage(page);
  const minConfidence = options.drawing ? DRAWING_MIN_CONFIDENCE : SCAN_MIN_CONFIDENCE;
  const maxExtraInk = options.drawing ? DRAWING_MAX_EXTRA_INK : SCAN_MAX_EXTRA_INK;
  const hits: Array<SymbolOccurrence & { method: "symbol_raster" | "symbol_keypoints" }> = [];
  let limited = false;
  let searched = false;

  function scan(pattern: Bitmap, anchors?: { points: Pixel[]; reference: Pixel }) {
    const method = anchors ? "symbol_keypoints" as const : "symbol_raster" as const;
    const foreground = offsets(pattern, page.width);
    if (foreground.length < 12) return;
    const probes = Array.from({ length: 10 }, (_, i) => foreground[Math.floor((i + 0.5) * foreground.length / 10)]);
    // Pad the pattern so the one-pixel tolerance applies to its border as well as its interior.
    const padded: Bitmap = { width: pattern.width + 2, height: pattern.height + 2,
      ink: new Uint8Array((pattern.width + 2) * (pattern.height + 2)) };
    for (let y = 0; y < pattern.height; y++) {
      padded.ink.set(pattern.ink.subarray(y * pattern.width, (y + 1) * pattern.width), (y + 1) * padded.width + 1);
    }
    const near = offsets(spread(padded), page.width).map((i) => i - page.width - 1)
      .filter((i) => i >= 0 && i < (pattern.height - 1) * page.width + pattern.width
        && i % page.width < pattern.width);
    const maxX = page.width - pattern.width, maxY = page.height - pattern.height;
    if (maxX < 0 || maxY < 0) return;
    searched = true;
    const midX = pattern.width / 2, midY = pattern.height / 2;
    const dark = foreground.length;
    const strokes = patternWindows(foreground), neighbourhood = patternWindows(near);

    // A place is kept from the threshold; a coarse place (every other pixel) is refined around from the scan's own
    // threshold, so a stricter one still finds a copy that only scores on its exact pixel.
    const kept = anchors ? minConfidence + 0.02 : minConfidence;
    const seeded = Math.min(kept, anchors ? SCAN_MIN_CONFIDENCE + 0.02 : SCAN_MIN_CONFIDENCE);
    const inspect = (x: number, y: number, probed = false): number => {
      if (x < 0 || y < 0 || x > maxX || y > maxY) return 0;
      const base = y * page.width + x;
      if (!probed) {
        let probe = 0;
        for (const i of probes) probe += readBits(tolerant, base + i) & 1;
        if (probe < 8) return 0;
      }
      const ink = countInk(x, y, pattern.width, pattern.height);
      if (ink < dark * 0.45 || ink > dark * maxExtraInk) return 0;
      const centre = { x: x + midX, y: y + midY };
      if (!options.eligible({ x: centre.x / page.width, y: centre.y / page.height })) return 0;
      let recalled = 0, exact = 0, explained = 0;
      for (let k = 0; k < strokes.length;) {
        const end = Math.min(k + 8, strokes.length);
        for (; k < end; k++) {
          const { start, mask } = strokes[k];
          recalled += countBits(readBits(tolerant, base + start) & mask);
          exact += countBits(readBits(original, base + start) & mask);
        }
        // Even a perfect suffix cannot rescue some candidates. Only bound
        // the explained ink when padded offsets are distinct.
        const remaining = strokes[end - 1].remaining;
        if (recalled + remaining < 0.78 * dark) return 0;
        if (pattern.width < page.width &&
          0.49 * (recalled + remaining) / dark + 0.34 * ink / ink + 0.17 * (exact + remaining) / dark < seeded) return 0;
      }
      for (const { start, mask } of neighbourhood) {
        explained += countBits(readBits(original, base + start) & mask);
      }
      const confidence = 0.49 * recalled / dark + 0.34 * explained / ink + 0.17 * exact / dark;
      if (confidence >= kept) {
        hits.push({ ...centre, box: { x0: x, y0: y, x1: x + pattern.width, y1: y + pattern.height }, confidence, method });
      }
      return confidence;
    };

    const overBudget = () => performance.now() >= options.deadline || hits.length >= MAX_TENTATIVE_HITS || options.aborted?.() === true;
    if (anchors) {
      for (const [i, point] of anchors.points.entries()) {
        if (i % 64 === 0 && overBudget()) { limited = true; break; }
        inspect(point.x - anchors.reference.x, point.y - anchors.reference.y);
      }
    } else {
      for (let y = 0; y <= maxY; y += 2) {
        if (overBudget()) { limited = true; break; }
        for (let left = 0; left <= maxX; left += WINDOW) {
          let candidates = probeCandidates(tolerant, y * page.width + left, probes);
          // Visit surviving positions left to right, preserving the order of tied matches.
          while (candidates) {
            const x = left + 31 - Math.clz32(candidates & -candidates);
            candidates &= candidates - 1;
            if (inspect(x, y, true) < seeded) continue;
            inspect(x + 1, y);
            inspect(x, y + 1);
            inspect(x + 1, y + 1);
            inspect(x - 1, y);
            inspect(x, y - 1);
          }
        }
      }
    }
  }

  for (const scale of SCALES) {
    const pattern = turn(symbol, options.scale * scale, 0);
    if (pattern) scan(pattern);
    if (limited) break;
  }
  let occurrences = collapseSymbolOccurrences(hits);
  if (!limited && occurrences.length < 3) {
    const interested = keypoints(page, MAX_KEYPOINTS, options.deadline);
    for (const degrees of [90, 180, 270, -15, 15, -30, 30]) {
      for (const scale of [1, 0.82, 1.22]) {
        if (limited) break;
        const pattern = turn(symbol, options.scale * scale, degrees * Math.PI / 180);
        if (!pattern) continue;
        const reference = keypoints(pattern, MAX_PATTERN_EDGE * MAX_PATTERN_EDGE, options.deadline).points
          .sort((a, b) => Math.hypot(a.x - pattern.width / 2, a.y - pattern.height / 2)
            - Math.hypot(b.x - pattern.width / 2, b.y - pattern.height / 2))[0];
        if (reference) scan(pattern, { points: interested.points, reference });
      }
    }
    limited ||= interested.limited || performance.now() >= options.deadline;
    occurrences = collapseSymbolOccurrences(hits);
  }
  return { searched, occurrences: occurrences.slice(0, options.maxHits),
    limited: limited || occurrences.length > options.maxHits };
}
