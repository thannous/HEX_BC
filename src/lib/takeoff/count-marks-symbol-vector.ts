import { legendSymbolPaths } from "./bench/count-pins/legend";
import { installationRegions } from "./bench/count-pins/propose";
import { indexSymbolPage } from "./bench/count-pins/symbols";
import { collapseSymbolOccurrences } from "./count-marks-symbol-raster";
import type { VectorPageExtraction } from "./vectors/extraction";
import type { Box, Point } from "./vectors/geometry";
import { readLegend } from "./vectors/legend";
import { buildPageModel } from "./vectors/page-model";

/**
 * The count's vector symbol matcher on one page, without the server around it (count-marks-symbol-reader-server.ts reads
 * the pages for the search across sheets; identical-symbols-server.ts for « Symboles identiques », whose match runs in
 * slices): a drawing's pattern, its copies, the page's installation regions. Pure computation over an extracted page.
 */

/** The matcher's attempts per page in the search across sheets (anchor candidates tried, parts assigned). */
export const VECTOR_MATCH_ATTEMPTS = 250_000;

function inPoints(bounds: Box, width: number, height: number) {
  return { x0: bounds.x0 * width, y0: bounds.y0 * height, x1: bounds.x1 * width, y1: bounds.y1 * height };
}

type SymbolIndex = ReturnType<typeof indexSymbolPage>;
export type SymbolPattern = ReturnType<SymbolIndex["pattern"]>;

/** The pattern of the drawing made of these subpaths, or null when it is too large or not discriminating. */
export function symbolPattern(page: VectorPageExtraction, index: SymbolIndex, paths: readonly number[] | null) {
  if (!paths?.length || paths.length > 256 || paths.some((id) => page.paths[id].count > 256)
    || paths.reduce((total, id) => total + page.paths[id].count, 0) > 4096) return null;
  const pattern = index.pattern([...paths]);
  // A single straight segment is not a discriminating symbol.
  return pattern.shapes.length > 1 || pattern.shapes[0].n > 2 ? pattern : null;
}

/** The pattern of the drawing framed by a normalised box on the page: what can seed the matcher (legendSymbolPaths). */
export function vectorPattern(page: VectorPageExtraction | null, box: Box, index = page?.paths.length ? indexSymbolPage(page) : null) {
  if (!page?.paths.length || !index) return null;
  return symbolPattern(page, index, legendSymbolPaths(page, index, inPoints(box, page.width, page.height)));
}

/**
 * Every drawing of the page identical to the pattern, rotated, mirrored or scaled (0.25 to 4 times), each once, by
 * confidence then collapsed (count-marks-symbol-raster.ts). `limited`: the matcher stopped at its budget or deadline.
 * Copies drawn over an ambiguous fill, or whose centre `keep` refuses, are left out before the collapse. Boxes and centres
 * in the page's points. `maxAttempts` bounds the matcher's work besides the deadline: the search across sheets keeps a
 * budget per page (VECTOR_MATCH_ATTEMPTS); a reading of one page may let the deadline alone bound it.
 */
export function vectorSymbolHits(vector: VectorPageExtraction, pattern: SymbolPattern, deadline: number,
  options: { index?: SymbolIndex; keep?: (centre: Point) => boolean; maxAttempts?: number; aborted?: () => boolean } = {}) {
  const { index = indexSymbolPage(vector), keep = () => true, maxAttempts = VECTOR_MATCH_ATTEMPTS, aborted } = options;
  const match = index.matchPattern(pattern, { onePerPathSet: true, maxAttempts, maxMatches: 1200, deadline, aborted });
  const candidates = match.pins.flatMap(({ x, y, box, pathIds }) => box && keep({ x, y })
    && !pathIds?.some((id) => vector.groups[vector.paths[id].group].ambiguousFill)
    ? [{ x, y, box, pathIds: pathIds ?? [], method: "symbol_vector" as const, confidence: 1 }] : []);
  return { hits: collapseSymbolOccurrences(candidates), limited: match.limited || performance.now() >= deadline };
}

/** The longest stretch a cooperative match works before it lets the server's other requests run. */
const SLICE_MS = 8;
const yieldToOthers = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * As `vectorSymbolHits`, in slices of a few milliseconds, letting the process serve other requests between them: the
 * anchors are taken by ranges of subpaths (a range's size follows the time the last one took), the copies found are
 * kept once across ranges, and the match stops, `limited`, at the deadline, when `aborted` says so or past `maxMatches`.
 * For one page asked interactively (« Symboles identiques »); the search across sheets keeps the synchronous one.
 */
export async function vectorSymbolHitsInSlices(vector: VectorPageExtraction, pattern: SymbolPattern, deadline: number,
  options: { index: SymbolIndex; keep?: (centre: Point) => boolean; aborted: () => boolean; maxMatches?: number }) {
  const { index, keep = () => true, aborted, maxMatches = 1200 } = options;
  const found = new Map<string, { x: number; y: number; box: Box; pathIds: number[] }>();
  let from = 0;
  let span = 1024;
  let limited = false;
  while (from < vector.paths.length) {
    if (aborted() || performance.now() >= deadline || found.size >= maxMatches) {
      limited = true;
      break;
    }
    const started = performance.now();
    const to = Math.min(vector.paths.length, from + span);
    const slice = index.matchPattern(pattern, { onePerPathSet: true, maxMatches: maxMatches - found.size, deadline, aborted,
      anchors: { from, to } });
    for (const { x, y, box, pathIds } of slice.pins) {
      const key = (pathIds ?? []).join(",");
      if (box && !found.has(key)) found.set(key, { x, y, box, pathIds: pathIds ?? [] });
    }
    if (slice.limited) {
      limited = true;
      break;
    }
    from = to;
    const spent = performance.now() - started;
    span = spent < SLICE_MS / 2 ? span * 2 : spent > SLICE_MS ? Math.max(64, Math.floor(span / 2)) : span;
    await yieldToOthers();
  }
  const candidates = [...found.values()].flatMap(({ x, y, box, pathIds }) => keep({ x, y })
    && !pathIds.some((id) => vector.groups[vector.paths[id].group].ambiguousFill)
    ? [{ x, y, box, pathIds, method: "symbol_vector" as const, confidence: 1 }] : []);
  return { hits: collapseSymbolOccurrences(candidates), limited: limited || performance.now() >= deadline };
}

/** Whether a point of the page (in points) lies on the installation, not in its legend, a repeated detail or a diagram. */
export function installationOf(vector: VectorPageExtraction | null, deadline: number): (point: Point) => boolean {
  return vector && vector.texts.length && performance.now() < deadline
    ? installationRegions(vector, { legend: readLegend(buildPageModel(vector)), networks: null }).onInstallation
    : () => true;
}

/**
 * As `symbolPattern`, null instead of the matcher's refusal of a drawing too small to orient (« Anchor too small »): a
 * member's tap on a dot is no symbol, never a failure. The search across sheets keeps `symbolPattern` as it is.
 */
export function symbolPatternOrNull(page: VectorPageExtraction, index: SymbolIndex, paths: readonly number[] | null) {
  try {
    return symbolPattern(page, index, paths);
  } catch {
    return null;
  }
}
