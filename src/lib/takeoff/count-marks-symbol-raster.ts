import * as bits from "./count-marks-symbol-bits";
import { boxArea, type Box } from "./vectors/geometry";

// Resolve the helpers once: in CommonJS workers, reading a live import
// inside every pixel window can otherwise invoke millions of getters.
const { countBits, indexRasterPage, patternWindows, probeCandidates, readBits, WINDOW } = bits;

type Page = bits.RasterPage;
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

export function symbolBitmap(width: number, height: number, rgba: Uint8ClampedArray): Page {
  const size = width * height;
  const bytes = new Uint8Array(Math.ceil(size / 8) + 4);
  for (let i = 0; i < size; i += 8) {
    let mask = 0;
    const count = Math.min(8, size - i);
    for (let bit = 0; bit < count; bit++) {
      const p = (i + bit) * 4;
      mask |= Number(rgba[p + 3] >= 128 && 3 * rgba[p] + 6 * rgba[p + 1] + rgba[p + 2] < 1700) << bit;
    }
    bytes[i >>> 3] = mask;
  }
  return { width, height, ink: new DataView(bytes.buffer) };
}

/** Remove the empty margin of the rectangle, keeping the pixels and their scale in the source sheet. */
export function cropRasterSymbol(page: Page, box: Box): RasterSymbol | null {
  const source = page.ink;
  const pixel = source instanceof DataView ? (index: number) => readBits(source, index) & 1 : (index: number) => source[index];
  const left = Math.max(0, Math.floor(box.x0 * page.width));
  const top = Math.max(0, Math.floor(box.y0 * page.height));
  const right = Math.min(page.width, Math.ceil(box.x1 * page.width));
  const bottom = Math.min(page.height, Math.ceil(box.y1 * page.height));
  let x0 = right, x1 = left, y0 = bottom, y1 = top, dark = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      if (!pixel(y * page.width + x)) continue;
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
    for (let x = 0; x < width; x++) ink[y * width + x] = pixel(first + x);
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

// The centre pixel of a 3×3 patch is an endpoint or a bend when
// the stroke changes direction, excluding straight runs and solid ink.
// Evaluate the clockwise neighbourhood rule just once per possible patch.
const pointForPatch = Uint8Array.from({ length: 512 }, (_, patch) => {
  if (!(patch & 16)) return 0;
  const neighbours = [0, 1, 2, 5, 8, 7, 6, 3].map(i => (patch >>> i) & 1);
  let count = 0, transitions = 0;
  for (let j = 0; j < neighbours.length; j++) {
    count += neighbours[j];
    transitions += Number(neighbours[j] > neighbours[(j + 1) % neighbours.length]);
  }
  return Number(count >= 1 && count <= 5 && (transitions !== 2 ||
    !neighbours.some((value, j) => value && neighbours[(j + 4) % 8])));
});

function keypoints({ width, height, ink }: Page, limit: number, deadline: number, original = bits.packInk(ink)) {
  const points: Pixel[] = [];
  for (let y = 1; y < height - 1; y++) {
    if (performance.now() >= deadline) return { points, limited: true };
    for (let left = 1; left < width - 1; left += WINDOW) {
      let candidates = readBits(original, y * width + left) & 0xffffff;
      while (candidates) {
        const x = left + 31 - Math.clz32(candidates & -candidates);
        if (x >= width - 1) break;
        candidates &= candidates - 1;
        const i = y * width + x - 1;
        const patch = (readBits(original, i - width) & 7) | (readBits(original, i) & 7) << 3 |
          (readBits(original, i + width) & 7) << 6;
        if (!pointForPatch[patch]) continue;
        if (points.length >= limit) return { points, limited: true };
        points.push({ x, y });
      }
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

// Comparing the densest windows first tightens the upper bound sooner.
// Keep starts and masks adjacent for the inner loop.
function packedWindows(indices: number[], denseFirst = false) {
  const windows = patternWindows(indices);
  if (denseFirst) windows.sort((a, b) => countBits(b.mask) - countBits(a.mask));
  const result = new Int32Array(windows.length * 2);
  for (let i = 0; i < windows.length; i++) {
    result[2 * i] = windows[i].start;
    result[2 * i + 1] = windows[i].mask;
  }
  return result;
}

// An excluded copy must not reappear as an approximation shifted just
// across a boundary. Two bits per origin on affected rows only, one
// for exact copies and the other for copies with extra ink. Neither
// takes a place in the page's result or candidate budget.
type Excluded = { width: number; height: number; rows: Array<Uint32Array | undefined> };

function nearExcluded({ rows, width, height }: Excluded, b: Box, includeNoisy: boolean, covers: (box: Box) => boolean) {
  const firstWord = Math.max(0, b.x0 - width + 1) >>> 5;
  for (let y = Math.max(0, b.y0 - height + 1); y < b.y1 && y < rows.length; y++) {
    const row = rows[y];
    if (!row) continue;
    for (let k = firstWord; k * 32 < b.x1; k++) {
      let mask = row[2 * k] | (includeNoisy ? row[2 * k + 1] : 0);
      while (mask) {
        const x = k * 32 + 31 - Math.clz32(mask & -mask);
        if (covers({ x0: x, y0: y, x1: x + width, y1: y + height })) return true;
        mask &= mask - 1;
      }
    }
  }
  return false;
}

// Only a full-size, pixel-checked copy can absorb a shifted match or a
// smaller crop. Unrelated approximations retain their usual distance test.
function includeExact<T extends SymbolOccurrence>(found: T[], exact: T[], anchored: T[],
  countInk: ReturnType<typeof indexRasterPage>["countInk"], excluded?: Excluded) {
  if (!exact.length && !anchored.length && !excluded) return found;
  const preferred: T[] = [];
  function covered(hit: T, rank: "exact" | "noisy" | "approximate") {
    const fraction = rank === "exact" ? 0.9 : 0.45;
    const b = hit.box;
    const covers = (a: Box) => {
      if (b.x0 >= a.x0 && b.y0 >= a.y0 && b.x1 <= a.x1 && b.y1 <= a.y1) return true;
      const x = Math.max(a.x0, b.x0), y = Math.max(a.y0, b.y0);
      const w = Math.min(a.x1, b.x1) - x, h = Math.min(a.y1, b.y1) - y;
      if (w <= 0 || h <= 0 || w * h < fraction * Math.max(boxArea(a), boxArea(b))) return false;
      return countInk(x, y, w, h) >= fraction * countInk(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    };
    if (preferred.some(other => covers(other.box))) return true;
    // A shifted candidate outside the selection cannot veto an
    // admitted copy of the same or higher rank.
    return rank !== "exact" && !!excluded && nearExcluded(excluded, b, rank === "approximate", covers);
  }
  // Two exact matches need almost complete overlap. With a noisy
  // match, the centre may land in the gap between adjacent copies.
  for (const hit of exact) if (!covered(hit, "exact")) preferred.push(hit);
  anchored.sort((a, b) => b.confidence - a.confidence);
  for (const hit of anchored) if (!covered(hit, "noisy")) preferred.push(hit);
  const remaining = found.filter(hit => !covered(hit, "approximate"));
  return collapseSymbolOccurrences(preferred.concat(remaining));
}

export function matchRasterSymbol(page: Page, symbol: RasterSymbol, options: {
  scale: number; deadline: number; maxHits: number; eligible: (centre: Pixel) => boolean;
  /** The page is drawn from its own vector drawing (no scan noise): the stricter tuning applies. */
  drawing?: boolean;
  /** Asked with the deadline: true stops the match as `limited`. */
  aborted?: () => boolean;
}) {
  const { original, tolerant, countInk } = indexRasterPage(page);
  // A full row without tolerant ink contributes no successful probes at any x.
  // Reading up to the next row may only keep extra rows.
  const rowInk = new Uint8Array(page.height);
  for (let y = 0; y < page.height; y++) {
    for (let x = 0; x < page.width; x += WINDOW) {
      if (!readBits(tolerant, y * page.width + x)) continue;
      rowInk[y] = 1;
      break;
    }
  }
  const minConfidence = options.drawing ? DRAWING_MIN_CONFIDENCE : SCAN_MIN_CONFIDENCE;
  const maxExtraInk = options.drawing ? DRAWING_MAX_EXTRA_INK : SCAN_MAX_EXTRA_INK;
  const hits: Array<SymbolOccurrence & { method: "symbol_raster" | "symbol_keypoints" }> = [];
  let limited = false;
  let searched = false;
  const exact: typeof hits = [];
  let excluded: Excluded | undefined;
  const withNoise: Pixel[] = [];
  let noiseTruncated = false;
  const anchored: typeof hits = [];

  const overBudget = () => performance.now() >= options.deadline || options.aborted?.() === true ||
    hits.length + exact.length + anchored.length >= MAX_TENTATIVE_HITS;

  // A stride-two scan can miss a perfect copy if no neighbour earns
  // refinement. Search the requested scale first, before approximate
  // hits can exhaust the page budget. Anchors only reject candidates.
  function exactCopies(pattern: Bitmap) {
    const maxX = page.width - pattern.width, maxY = page.height - pattern.height;
    if (maxX < 0 || maxY < 0) return;
    const foreground = offsets(pattern, page.width);
    const dark = foreground.length;
    if (dark < 12) return;
    searched = true;
    const probes = [foreground[0], foreground[dark - 1], foreground[dark >> 1],
      foreground[dark >> 2], foreground[(dark * 3) >> 2]];
    const firstRow = Math.floor(probes[0] / page.width);
    const lastRow = Math.floor(probes[1] / page.width);
    // A one-pixel pipe through a sparse drawing may add a stroke up
    // to the longer side. Bound it to a quarter of the template ink:
    // even if all the extra ink is unexplained, the score is >= 0.932.
    const pipe = options.drawing && dark < pattern.ink.length / 2
      ? Math.min(Math.max(pattern.width, pattern.height), Math.floor(dark / 4)) : 0;
    const noiseAllowance = Math.max(Math.floor(dark / 10), pipe);
    const minWhite = pattern.ink.length - dark - noiseAllowance;
    const dense = dark > pattern.ink.length / 2 && minWhite > 0;
    // A dark scan can pass every foreground probe. Count the white
    // pixels in a block covering all WINDOW possible starts, allowing
    // the noise anywhere. Rounding the edges out can only add white.
    const stride = Math.ceil(page.width / WINDOW);
    const span = Math.ceil((pattern.width + WINDOW - 1) / WINDOW);
    const whites = new Uint16Array(stride);
    const line = (y: number, sign: number) => {
      for (let i = 0; i < stride; i++) {
        const word = readBits(original, y * page.width + i * WINDOW);
        whites[i] += sign * countBits(~word & 0xffffff);
      }
    };
    if (dense) {
      for (let y = 0; y < pattern.height; y++) line(y, 1);
      const count = Math.min(dark, 40);
      for (let i = 0; i < count; i++) probes.push(foreground[Math.floor((i + 0.5) * dark / count)]);
    }
    const bitsOfPattern = bits.packInk(pattern.ink);
    const windows: { start: number; expected: number; mask: number }[] = [];
    for (let row = 0; row < pattern.height; row++) {
      for (let x = 0; x < pattern.width; x += WINDOW) {
        const mask = (1 << Math.min(WINDOW, pattern.width - x)) - 1;
        const expected = readBits(bitsOfPattern, row * pattern.width + x) & mask;
        windows.push({ start: row * page.width + x, expected, mask });
      }
    }
    for (let y = 0; y <= maxY; y++) {
      if (overBudget()) { limited = true; break; }
      if (dense && y) {
        line(y - 1, -1);
        line(y + pattern.height - 1, 1);
      }
      if (!rowInk[y + firstRow] || !rowInk[y + lastRow]) continue;
      for (let left = 0; left <= maxX; left += WINDOW) {
        if (dense) {
          let count = 0;
          const start = left / WINDOW, end = Math.min(stride, start + span);
          for (let i = start; i < end; i++) count += whites[i];
          if (count < minWhite) continue;
        }
        const row = y * page.width + left;
        let candidates = readBits(original, row + probes[0]) & 0xffffff;
        for (let i = 1; i < probes.length && candidates; i++) candidates &= readBits(original, row + probes[i]);
        if (!candidates) continue;
        check: while (candidates) {
          const x = left + 31 - Math.clz32(candidates & -candidates);
          candidates &= candidates - 1;
          if (x > maxX) break;
          const base = y * page.width + x;
          // Every foreground pixel must match. A stray stroke on
          // white is a candidate for normal scoring, never a proof.
          let extra = 0;
          for (const { start, expected, mask } of windows) {
            const word = readBits(original, base + start) & mask;
            if (word === expected) continue;
            if ((word & expected) !== expected) continue check;
            extra += countBits(word ^ expected);
            if (extra > noiseAllowance) continue check;
          }
          const centre = { x: x + pattern.width / 2, y: y + pattern.height / 2 };
          if (!options.eligible({ x: centre.x / page.width, y: centre.y / page.height })) {
            excluded ??= { width: pattern.width, height: pattern.height, rows: [] };
            const origins = excluded.rows[y] ??= new Uint32Array(2 * Math.ceil(page.width / 32));
            origins[2 * (x >>> 5) + Number(extra > 0)] |= 1 << (x & 31);
            continue;
          }
          if (overBudget()) { limited = true; return; }
          // Keep the budget available for perfect copies anywhere on
          // the page, even after filling the secondary list.
          if (extra) {
            if (withNoise.length < MAX_TENTATIVE_HITS) withNoise.push({ x, y });
            else noiseTruncated = true;
            continue;
          }
          exact.push({ ...centre, box: { x0: x, y0: y, x1: x + pattern.width, y1: y + pattern.height },
            confidence: 1, method: "symbol_raster" });
        }
      }
    }
  }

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
    const packed = packedWindows(foreground, true), zone = packedWindows(near);
    // A place is kept from the threshold; a coarse place (every other pixel) is refined around from the scan's own
    // threshold, so a stricter one still finds a copy that only scores on its exact pixel.
    const kept = anchors ? minConfidence + 0.02 : minConfidence;
    const seeded = Math.min(kept, anchors ? SCAN_MIN_CONFIDENCE + 0.02 : SCAN_MIN_CONFIDENCE);
    // The explained term never exceeds 34 points except when padded
    // offsets overlap. A strict deficit cannot be recovered later.
    const minimum = (score: number) => pattern.width === page.width ? 0 : Math.floor((score - 0.34) * 100 * dark);
    const seedScore = minimum(seeded), fullScore = minimum(kept);
    const inspect = (x: number, y: number, kind: "grid" | "anchor" | "refined" = "refined"): number => {
      const probed = kind === "grid";
      if (x < 0 || y < 0 || x > maxX || y > maxY) return 0;
      const base = y * page.width + x;
      if (!probed) {
        let probe = 0;
        for (const i of probes) probe += readBits(tolerant, base + i) & 1;
        if (probe < 8) return 0;
      }
      const ink = countInk(x, y, pattern.width, pattern.height);
      if (ink < dark * 0.45 || ink > dark * maxExtraInk) return 0;
      let missed = 0, shifted = 0, explained = 0;
      const threshold = probed ? seeded : kept;
      const lower = probed ? seedScore : fullScore;
      for (let k = 0; k < packed.length;) {
        const end = Math.min(k + 8, packed.length);
        for (; k < end; k += 2) {
          const start = packed[k], mask = packed[k + 1];
          missed += countBits(~readBits(tolerant, base + start) & mask);
          shifted += countBits(~readBits(original, base + start) & mask);
        }
        // Even a perfect suffix cannot rescue some candidates. Only bound
        // the explained ink when padded offsets are distinct.
        if (dark - missed < 0.78 * dark) return 0;
        if (49 * (dark - missed) + 17 * Math.min(dark - shifted, ink) < lower) return 0;
      }
      for (let j = 0; j < zone.length; j += 2) {
        const start = zone[j], mask = zone[j + 1];
        explained += countBits(readBits(original, base + start) & mask);
      }
      const confidence = 0.49 * (dark - missed) / dark + 0.34 * explained / ink + 0.17 * (dark - shifted) / dark;
      if (confidence < threshold) return 0;
      const centre = { x: x + midX, y: y + midY };
      if (kind !== "anchor" && !options.eligible({ x: centre.x / page.width, y: centre.y / page.height })) return 0;
      if (confidence >= kept) {
        const output = kind === "anchor" ? anchored : hits;
        output.push({ ...centre, box: { x0: x, y0: y, x1: x + pattern.width, y1: y + pattern.height }, confidence, method });
      }
      return confidence;
    };

    if (anchors) {
      for (const [i, point] of anchors.points.entries()) {
        if (i % 64 === 0 && overBudget()) { limited = true; break; }
        inspect(point.x - anchors.reference.x, point.y - anchors.reference.y);
      }
    } else {
      // Extra seeds are for the unscaled pass only. Keep them out
      // of the count that decides whether to try rotations.
      for (const { x, y } of withNoise) {
        if (overBudget()) { limited = true; return; }
        inspect(x, y, "anchor");
      }
      withNoise.length = 0;
      const probeY = probes.map(start => Math.floor(start / page.width));
      for (let y = 0; y <= maxY; y += 2) {
        if (overBudget()) { limited = true; break; }
        let present = 0;
        for (const dy of probeY) present += rowInk[y + dy];
        if (present < 8) continue;
        for (let left = 0; left <= maxX; left += WINDOW) {
          let candidates = probeCandidates(tolerant, y * page.width + left, probes);
          // Visit surviving positions left to right, preserving the order of tied matches.
          while (candidates) {
            const x = left + 31 - Math.clz32(candidates & -candidates);
            candidates &= candidates - 1;
            if (inspect(x, y, "grid") < seeded) continue;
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
    // Keep exact copies separate until rotations have been considered.
    if (pattern && scale === 1) exactCopies(pattern);
    if (pattern && !limited) scan(pattern);
    if (limited) break;
  }
  const sorted = collapseSymbolOccurrences(hits);
  let occurrences = includeExact(sorted, exact, anchored, countInk, excluded);
  if (!limited && (sorted.length < 3 || occurrences.length < 3)) {
    const interested = keypoints(page, MAX_KEYPOINTS, options.deadline, original);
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
    occurrences = includeExact(occurrences, exact, anchored, countInk, excluded);
  }
  return { searched, occurrences: occurrences.slice(0, options.maxHits),
    limited: limited || noiseTruncated || occurrences.length > options.maxHits };
}
