import * as bits from "./count-marks-symbol-bits";
import {
  collapseSymbolOccurrences, prepareCompleteSymbols, removeWeakerCrops,
  type ExcludedOrigins, type SymbolOccurrence,
} from "./count-marks-symbol-occurrences";
import type { Box } from "./vectors/geometry";

// Resolve the helpers once: in CommonJS workers, reading a live import
// inside every pixel window can otherwise invoke millions of getters.
const { countBits, indexRasterPage, patternWindows, probeCandidates, readBits, WINDOW } = bits;

type Page = bits.RasterPage;
type Bitmap = { width: number; height: number; ink: Uint8Array };
type Pixel = { x: number; y: number };
export type RasterSymbol = Bitmap & { pageWidth: number; pageHeight: number };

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

/**
 * Keep the usual cutoff for light paper and dark strokes. On grey paper it can
 * turn the background into ink, and on a faded print miss every stroke. Sample
 * at most 8,192 pixels before packing, without keeping a second page bitmap.
 * The median estimates the paper, the lower 0.1% ignores a few isolated specks.
 */
function inkCutoff(rgba: Uint8ClampedArray, size: number) {
  const step = Math.max(1, Math.ceil(size / 8192));
  const histogram = new Uint16Array(256);
  let samples = 0;
  for (let p = 0; p < size * 4; p += step * 4) {
    if (rgba[p + 3] < 128) continue;
    histogram[Math.floor((3 * rgba[p] + 6 * rgba[p + 1] + rgba[p + 2]) / 10)]++;
    samples++;
  }
  if (samples < 256 || samples < 0.9 * size / step) return 1700;
  const percentile = (fraction: number) => {
    let remaining = samples * fraction;
    for (let i = 0; i < histogram.length; i++) {
      remaining -= histogram[i];
      if (remaining <= 0) return i;
    }
    return 255;
  };
  const paper = percentile(0.5), ink = percentile(0.001);
  if (paper - ink < 40 || (paper >= 216 && ink < 170)) return 1700;
  return Math.min(2160, 5 * (paper + ink));
}

export function symbolBitmap(width: number, height: number, rgba: Uint8ClampedArray): Page {
  const size = width * height;
  const cutoff = inkCutoff(rgba, size);
  const bytes = new Uint8Array(Math.ceil(size / 8) + 4);
  for (let i = 0; i < size; i += 8) {
    let mask = 0;
    const count = Math.min(8, size - i);
    for (let bit = 0; bit < count; bit++) {
      const p = (i + bit) * 4;
      mask |= Number(rgba[p + 3] >= 128 && 3 * rgba[p] + 6 * rgba[p + 1] + rgba[p + 2] < cutoff) << bit;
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
  // Resampling can collapse all the stripes into a single row or
  // column. A pipe is not evidence of such a symbol, even at the
  // requested scale on a different sheet or after a quarter turn.
  if (scale < 1) {
    const first = ink.indexOf(1);
    if (first < 0 || Math.floor(first / width) === Math.floor(ink.lastIndexOf(1) / width) ||
      !ink.some((pixel, i) => pixel && i % width !== first % width)) return null;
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
  const supported = new Set<typeof hits[number]>();
  const exclusions: ExcludedOrigins[] = [];
  const withNoise: Pixel[] = [];
  let noiseTruncated = false;
  let keypointsTruncated = false;
  const anchored: typeof hits = [];
  let requested: Bitmap | undefined;
  let combine: ((found: typeof hits) => typeof hits) | undefined;
  function verified() {
    return combine ??= prepareCompleteSymbols(exact, anchored, countInk, page, expired, exclusions, requested);
  }

  function expired() {
    if (performance.now() < options.deadline && !options.aborted?.()) return false;
    limited = true;
    return true;
  }
  /** Either limit ends the match as `limited`. */
  function overBudget() {
    if (!expired() && hits.length + exact.length + anchored.length < MAX_TENTATIVE_HITS) return false;
    limited = true;
    return true;
  }

  // A stride-two scan can miss a perfect copy if no neighbour earns
  // refinement. Search the requested scale first, before approximate
  // hits can exhaust the page budget. Anchors only reject candidates.
  function exactCopies(pattern: Bitmap, rotated = false) {
    // At most one sparse exclusion mask per distinct orientation.
    let excluded: ExcludedOrigins | undefined;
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
    const noiseAllowance = rotated ? 0 : Math.max(Math.floor(dark / 10), pipe);
    const minWhite = pattern.ink.length - dark - noiseAllowance;
    const dense = !rotated && dark > pattern.ink.length / 2 && minWhite > 0;
    // Two disjoint groups of three ink samples let a sparse pattern
    // lose one pixel without failing both groups. An edge row can
    // disappear entirely only when it holds a single pixel.
    const tolerateLoss = !rotated && dark <= pattern.ink.length / 2;
    const firstRequired = !tolerateLoss || Math.floor(foreground[1] / page.width) === firstRow;
    const lastRequired = !tolerateLoss || Math.floor(foreground[dark - 2] / page.width) === lastRow;
    const spare = foreground[Math.floor(dark / 3)];
    // Rotated copies must match every pixel. A single white probe
    // can discard a dense window without a vertical sum.
    const blank = rotated ? pattern.ink.indexOf(0) : -1;
    const white = blank < 0 ? -1 : Math.floor(blank / pattern.width) * page.width + blank % pattern.width;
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
      if (overBudget()) break;
      if (dense && y) {
        line(y - 1, -1);
        line(y + pattern.height - 1, 1);
      }
      if ((!rowInk[y + firstRow] && firstRequired) || (!rowInk[y + lastRow] && lastRequired)) continue;
      for (let left = 0; left <= maxX; left += WINDOW) {
        if (dense) {
          let count = 0;
          const start = left / WINDOW, end = Math.min(stride, start + span);
          for (let i = start; i < end; i++) count += whites[i];
          if (count < minWhite) continue;
        }
        const row = y * page.width + left;
        let candidates = readBits(original, row + probes[0]) & readBits(original, row + probes[1])
          & readBits(original, row + probes[2]) & 0xffffff;
        if (tolerateLoss) {
          candidates |= readBits(original, row + probes[3]) & readBits(original, row + probes[4])
            & readBits(original, row + spare) & 0xffffff;
        } else {
          if (!candidates) continue;
          candidates &= readBits(original, row + probes[3]) & readBits(original, row + probes[4]);
          if (white >= 0) candidates &= ~readBits(original, row + white);
          for (let i = 5; i < probes.length && candidates; i++) candidates &= readBits(original, row + probes[i]);
        }
        if (!candidates) continue;
        check: while (candidates) {
          const x = left + 31 - Math.clz32(candidates & -candidates);
          candidates &= candidates - 1;
          if (x > maxX) break;
          const base = y * page.width + x;
          // Either extra ink or a single missing pixel on a sparse
          // symbol can seed normal scoring. Neither proves a match.
          let extra = 0, missing = 0;
          for (const { start, expected, mask } of windows) {
            const word = readBits(original, base + start) & mask;
            if (word === expected) continue;
            if (rotated) continue check;
            if ((word & expected) !== expected) {
              if (!tolerateLoss || missing || extra || countBits(word ^ expected) !== 1) continue check;
              missing++;
            } else {
              if (missing) continue check;
              extra += countBits(word ^ expected);
              if (extra > noiseAllowance) continue check;
            }
          }
          const centre = { x: x + pattern.width / 2, y: y + pattern.height / 2 };
          if (!options.eligible({ x: centre.x / page.width, y: centre.y / page.height })) {
            if (!excluded) {
              excluded = { width: pattern.width, height: pattern.height, rows: [] };
              exclusions.push(excluded);
            }
            const origins = excluded.rows[y] ??= new Uint32Array(2 * Math.ceil(page.width / 32));
            origins[2 * (x >>> 5) + Number(extra + missing > 0)] |= 1 << (x & 31);
            continue;
          }
          if (overBudget()) return;
          // Keep the budget available for perfect copies anywhere on
          // the page, even after filling the secondary list.
          if (extra || missing) {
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
    const scaled = pattern.width !== Math.round(options.scale * symbol.width) ||
      pattern.height !== Math.round(options.scale * symbol.height);
    // On dense scans a solid wall can explain all the symbol's ink. Check
    // agreement on its white space too, using binary normalised correlation.
    // Tiny and thin details are too sensitive to single-pixel shifts for this.
    const area = pattern.ink.length;
    const checkPaper = !options.drawing && symbol.ink.length >= 144 && dark >= 0.3 * area;
    const correlation = scaled ? 0.8 : 0.62;
    // On a mostly blank perimeter a filled centre alone resembles a column
    // or a thick junction. Require the stricter score in that case.
    let rim = 0;
    if (checkPaper) {
      for (const index of foreground) {
        const x = index % page.width, y = Math.floor(index / page.width);
        if (!x || !y || x === pattern.width - 1 || y === pattern.height - 1) rim++;
      }
    }
    const compact = checkPaper && 3 * rim * area < (2 * pattern.width + 2 * pattern.height - 4) * dark;
    const firstRow = Math.floor(foreground[0] / page.width);
    const lastRow = Math.floor(foreground[dark - 1] / page.width);
    const inspect = (x: number, y: number, kind: "grid" | "anchor" | "refined" | "score" = "refined"): number => {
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
      if (checkPaper && ink === area) return 0;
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
      if (checkPaper && ((compact && confidence < DRAWING_MIN_CONFIDENCE) || (dark - shifted) * area - dark * ink <=
        correlation * Math.sqrt(dark * (area - dark) * ink * (area - ink)))) {
        // A coarse grid point can still seed a better aligned neighbour.
        return probed ? confidence : 0;
      }
      if (kind === "score") return confidence;
      const centre = { x: x + midX, y: y + midY };
      if (kind !== "anchor" && !options.eligible({ x: centre.x / page.width, y: centre.y / page.height })) return 0;
      if (confidence >= kept) {
        const output = kind === "anchor" ? anchored : hits;
        const hit = { ...centre, box: { x0: x, y0: y, x1: x + pattern.width, y1: y + pattern.height }, confidence, method };
        output.push(hit);
        // Only a confident match at the requested size with at least
        // 85% agreement on both ink and background can rule out a crop.
        if (!anchors && !scaled && kind !== "anchor" && confidence >= DRAWING_MIN_CONFIDENCE &&
          shifted <= dark * 0.15 && ink - dark + shifted <= (pattern.ink.length - dark) * 0.15) {
          supported.add(hit);
        }
      }
      return confidence;
    };

    if (anchors) {
      for (let i = 0; i < anchors.points.length; i++) {
        if (i % 64 === 0 && overBudget()) break;
        const point = anchors.points[i];
        inspect(point.x - anchors.reference.x, point.y - anchors.reference.y);
      }
    } else {
      // Extra seeds are for the unscaled pass only. Keep them out
      // of the count that decides whether to try rotations.
      // Only rescore an excluded position if it overlaps a retained
      // noisy candidate. The excluded positions still cost two bits.
      if (exclusions.length && withNoise.length) exclusions[0].score = (x, y) => inspect(x, y, "score");
      for (const { x, y } of withNoise) {
        if (overBudget()) return;
        inspect(x, y, "anchor");
      }
      withNoise.length = 0;
      // Resolve full-size matches before spending time on the coarse grid.
      verified();
      // At other scales, a low grid score can hide an exact match one
      // pixel away. Test the original ink independently of the
      // tolerant grid, which cannot see isolated diagonal dots.
      // Score those extra neighbours only after pixel agreement.
      const checkCopy = (x: number, y: number) => {
        if (x > maxX || y > maxY) return;
        const base = y * page.width + x;
        for (let i = 0; i < packed.length; i += 2) {
          if ((readBits(original, base + packed[i]) & packed[i + 1]) !== packed[i + 1]) return;
        }
        if (countInk(x, y, pattern.width, pattern.height) !== dark) return false;
        inspect(x, y);
        return true;
      };
      const blank = pattern.ink.indexOf(0);
      const white = blank < 0 ? -1 : Math.floor(blank / pattern.width) * page.width + blank % pattern.width;
      const aligned = (base: number) => {
        let mask = readBits(original, base + foreground[0]) & readBits(original, base + foreground[dark - 1]);
        if (white >= 0) mask &= ~readBits(original, base + white);
        if (mask) mask &= readBits(original, base + probes[4]) & readBits(original, base + probes[2]) &
          readBits(original, base + probes[6]);
        return mask;
      };
      // A neighbouring grid point may already have refined the
      // shared pixel. Keep one row of coordinates so duplicate hits
      // do not consume the candidate budget.
      const refined = new Int32Array((maxX >> 1) + 1);
      const probeY = probes.map(start => Math.floor(start / page.width));
      for (let y = 0; y <= maxY; y += 2) {
        if (overBudget()) break;
        let present = 0;
        for (const dy of probeY) present += rowInk[y + dy];
        let nextX = 0;
        const above = scaled && rowInk[y + firstRow] && rowInk[y + lastRow];
        const below = scaled && y < maxY && rowInk[y + 1 + firstRow] && rowInk[y + 1 + lastRow];
        if (present < 8 && !above && !below) continue;
        for (let left = 0; left <= maxX; left += WINDOW) {
          const base = y * page.width + left;
          const seeds = present >= 8 ? probeCandidates(tolerant, base, probes) : 0;
          const upper = above ? aligned(base) : 0;
          const lower = below ? aligned(base + page.width) : 0;
          // Bit 2i represents the top-left pixel of a 2×2 cell.
          // Move odd columns left and include the lower even column.
          const neighbours = ((upper | lower) >>> 1) | lower;
          let candidates = seeds | (neighbours & 0x555555);
          while (candidates) {
            const pos = candidates & -candidates;
            const x = left + 31 - Math.clz32(pos);
            candidates &= candidates - 1;
            if (!(seeds & pos) || inspect(x, y, "grid") < seeded) {
              if ((upper & (pos << 1)) && checkCopy(x + 1, y)) nextX = x + 2;
              if ((lower & pos) && checkCopy(x, y + 1)) refined[x >> 1] = y + 2;
              if (lower & (pos << 1)) checkCopy(x + 1, y + 1);
              continue;
            }
            inspect(x + 1, y);
            inspect(x, y + 1);
            inspect(x + 1, y + 1);
            if (nextX !== x) inspect(x - 1, y);
            if (refined[x >> 1] !== y) inspect(x, y - 1);
            nextX = x + 2;
            refined[x >> 1] = y + 2;
          }
        }
      }
    }
  }

  for (const scale of SCALES) {
    const pattern = turn(symbol, options.scale * scale, 0);
    // Keep exact copies separate until rotations have been considered.
    if (pattern && scale === 1) {
      requested = pattern;
      exactCopies(pattern);
    }
    if (pattern && !limited) scan(pattern);
    if (limited) break;
  }
  let sorted = collapseSymbolOccurrences(hits);
  const withCopies = verified();
  let occurrences = withCopies(sorted);
  if (!limited && (sorted.length < 3 || occurrences.length < 3)) {
    const interested = keypoints(page, MAX_KEYPOINTS, options.deadline, original);
    const angles = [90, 180, 270, -15, 15, -30, 30];
    if (!options.drawing) angles.push(-45, 45);
    for (const degrees of angles) {
      for (const scale of Math.abs(degrees) === 45 ? [1] : [1, 0.82, 1.22]) {
        if (limited) break;
        const pattern = turn(symbol, options.scale * scale, degrees * Math.PI / 180);
        if (!pattern) continue;
        // The first of the points nearest to the centre.
        let reference: Pixel | undefined;
        let nearest = Infinity;
        for (const point of keypoints(pattern, MAX_PATTERN_EDGE * MAX_PATTERN_EDGE, options.deadline).points) {
          const distance = Math.hypot(point.x - pattern.width / 2, point.y - pattern.height / 2);
          if (distance < nearest) { nearest = distance; reference = point; }
        }
        if (reference) scan(pattern, { points: interested.points, reference });
      }
    }
    // The feature-point cap only truncates that fallback. The exact
    // search still observes the shared deadline and candidate limit.
    keypointsTruncated = interested.limited;
    // Keep confirmed results if the fallback runs out of time.
    if (!expired()) {
      sorted = collapseSymbolOccurrences(hits);
      const updated = withCopies(sorted);
      if (!expired()) occurrences = updated;
    }
  }
  // A page with several straight copies skips feature points. Check
  // exact quarter turns too, without repeating symmetric patterns.
  if (!limited) {
    const distinct: Bitmap[] = [];
    const size = exact.length, previous = exclusions.length;
    for (const degrees of [0, 90, 180, 270]) {
      const pattern = turn(symbol, options.scale, degrees * Math.PI / 180);
      if (!pattern || distinct.some(other => other.width === pattern.width && other.height === pattern.height &&
        other.ink.every((pixel, i) => pixel === pattern.ink[i]))) continue;
      distinct.push(pattern);
      if (degrees) exactCopies(pattern, true);
      if (limited) break;
    }
    if ((size !== exact.length || previous !== exclusions.length) && !expired()) {
      // Preserve the evidence shown for a hit already found by keypoints.
      const key = ({ x0, y0, x1, y1 }: Box) => `${x0},${y0},${x1},${y1}`;
      const points = new Set(occurrences.filter(hit => hit.method === "symbol_keypoints").map(hit => key(hit.box)));
      for (let i = size; i < exact.length; i++) {
        if (points.has(key(exact[i].box))) exact[i].method = "symbol_keypoints";
      }
      const combineTurns = prepareCompleteSymbols(exact, anchored, countInk, page, expired, exclusions, requested);
      const updated = combineTurns(sorted);
      if (!expired()) occurrences = updated;
    }
  }
  occurrences = removeWeakerCrops(occurrences, supported, countInk, expired);
  return { searched, occurrences: occurrences.slice(0, options.maxHits),
    limited: limited || keypointsTruncated || noiseTruncated || occurrences.length > options.maxHits || expired() };
}
