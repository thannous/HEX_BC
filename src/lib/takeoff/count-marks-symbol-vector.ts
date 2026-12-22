import { legendSymbolPaths } from "./bench/count-pins/legend";
import { installationRegions } from "./bench/count-pins/propose";
import { copyLikelihood, referenceScale, sizeRatio, withSizeDoubt, type SymbolDoubt } from "./bench/count-pins/symbol-doubts";
import {
  indexSymbolPage, SYMBOL_MAX_FAILED_ANCHORS, SYMBOL_MAX_MATCHES, type SetAsideCopy,
} from "./bench/count-pins/symbols";
import { yieldToOthers } from "./count-marks-symbol-bits";
import { collapseSymbolOccurrences } from "./count-marks-symbol-occurrences";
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

/**
 * The page each pattern was taken on: its model is found only there (subpath ids are a page's own). A pattern whose page is
 * not known here, such as one copied across a thread, finds no model and keeps every check of size.
 */
const patternPages = new WeakMap<SymbolPattern, VectorPageExtraction>();
const isModelPage = (pattern: SymbolPattern, vector: VectorPageExtraction) => patternPages.get(pattern) === vector;

/** The pattern of the drawing made of these subpaths, or null when it is too large or not discriminating. */
export function symbolPattern(page: VectorPageExtraction, index: SymbolIndex, paths: readonly number[] | null) {
  if (!paths?.length || paths.length > 256 || paths.some((id) => page.paths[id].count > 256)
    || paths.reduce((total, id) => total + page.paths[id].count, 0) > 4096) return null;
  const pattern = index.pattern([...paths]);
  patternPages.set(pattern, page);
  // A single straight segment is not a discriminating symbol.
  return pattern.shapes.length > 1 || pattern.shapes[0].n > 2 ? pattern : null;
}

/** The pattern of the drawing framed by a normalised box on the page: what can seed the matcher (legendSymbolPaths). */
export function vectorPattern(page: VectorPageExtraction | null, box: Box, index = page?.paths.length ? indexSymbolPage(page) : null) {
  if (!page?.paths.length || !index) return null;
  return symbolPattern(page, index, legendSymbolPaths(page, index, inPoints(box, page.width, page.height)));
}

/** A copy as the readers take it: its doubts (none: the same symbol) and how likely it is the symbol (copyLikelihood). */
export type VectorSymbolHit = { x: number; y: number; box: Box; pathIds: number[]; method: "symbol_vector"; confidence: number;
  doubts: SymbolDoubt[] };
type Found = { x: number; y: number; box: Box; pathIds: number[]; scale: number; doubts: SymbolDoubt[]; model?: boolean; order?: number };

/** The copies measured against a size of reference (withSizeDoubt), then collapsed. */
export function sizedHits(copies: readonly Found[], reference: number): VectorSymbolHit[] {
  return collapseSymbolOccurrences(withSizeDoubt(copies, reference).map(({ x, y, box, pathIds, scale, doubts }) => ({
    x, y, box, pathIds, method: "symbol_vector" as const, confidence: copyLikelihood(doubts, sizeRatio(scale, reference)), doubts,
  })));
}

/**
 * The copies kept, judged and collapsed: those drawn over an ambiguous fill, or whose centre `keep` refuses, left out;
 * their size judged against the reference of the copies kept (referenceScale), each given its likelihood as its
 * confidence, so the collapse keeps a copy without doubt over a doubtful one at the same place, and the copies without
 * doubt come first. `setAside`: the copies kept whose lettering differs (symbol-doubts.ts), each counted once. `judged`: the
 * subpaths of all of them, for the other matcher of the drawing (count-marks-symbol-ink.ts); `copies`: those kept, before
 * their size is judged, for sizedHits once that matcher has added its own.
 */
function judgedHits(found: readonly Found[], setAside: readonly SetAsideCopy[],
  keep: (centre: Point) => boolean) {
  const kept = found.filter(({ x, y }) => keep({ x, y }));
  // An approximate reconstruction must never change the reference for an exact copy.
  const reference = referenceScale(kept.filter((entry) => !entry.doubts.includes("stroke")));
  const keys = new Set(setAside.filter(({ x, y }) => keep({ x, y })).map(({ key }) => key));
  return { hits: sizedHits(kept, reference), copies: kept, setAside: keys.size,
    judged: [...kept.flatMap(({ pathIds }) => pathIds), ...[...keys].flatMap((key) => key.split(",").map(Number))] };
}

/**
 * Every drawing of the page identical to the pattern, rotated, mirrored or scaled (0.25 to 4 times), each once, judged
 * against the pattern (symbol-doubts.ts) then collapsed, the copies without doubt first (judgedHits). `limited`: the
 * matcher stopped at its budget or deadline. Boxes and centres in the page's points. `maxAttempts` bounds the matcher's
 * work besides the deadline: the search across sheets keeps a budget per page (VECTOR_MATCH_ATTEMPTS); a reading of one
 * page may let the deadline alone bound it.
 */
export function vectorSymbolHits(vector: VectorPageExtraction, pattern: SymbolPattern, deadline: number,
  options: { index?: SymbolIndex; keep?: (centre: Point) => boolean; maxAttempts?: number; aborted?: () => boolean } = {}) {
  const { index = indexSymbolPage(vector), keep = () => true, maxAttempts = VECTOR_MATCH_ATTEMPTS, aborted } = options;
  const search = matchSlices(vector, pattern, deadline, index, aborted, SYMBOL_MAX_MATCHES, maxAttempts, false);
  let result = search.next();
  while (!result.done) result = search.next();
  return { ...judgedHits(result.value.found, result.value.setAside, keep), limited: result.value.limited };
}

/** The longest stretch a cooperative match works before it lets the server's other requests run. */
const SLICE_MS = 8;

/** The generator's result, letting the process serve other requests before each of its slices after the first. */
async function drain<T>(slices: Generator<void, T>) {
  let result = slices.next();
  while (!result.done) {
    await yieldToOthers();
    result = slices.next();
  }
  return result.value;
}

/**
 * As `vectorSymbolHits`, in slices of a few milliseconds, letting the process serve other requests between them: each
 * slice traverses the anchors until SLICE_MS is spent and says where it stopped (the anchor and orientation it was
 * trying), the next one resumes there, that orientation tried again, never skipped. The copies found, and those set
 * aside, are kept once across slices, and the match stops, `limited`, at the deadline, when `aborted` says so or past
 * `maxMatches`. For one page asked interactively (« Symboles identiques »); the search across sheets keeps the
 * synchronous one.
 */
export async function vectorSymbolHitsInSlices(vector: VectorPageExtraction, pattern: SymbolPattern, deadline: number,
  options: { index: SymbolIndex; keep?: (centre: Point) => boolean; aborted: () => boolean; maxMatches?: number }) {
  const { index, keep = () => true, aborted, maxMatches = SYMBOL_MAX_MATCHES } = options;
  const result = await drain(matchSlices(vector, pattern, deadline, index, aborted, maxMatches, Infinity, true));
  return { ...judgedHits(result.found, result.setAside, keep), limited: result.limited };
}

/** Finish the exact search first. Only revisit failed outlines, with the time, attempts and slots left.
 * Both readers follow the same order, including across pauses during the second pass. */
function* matchSlices(vector: VectorPageExtraction, pattern: SymbolPattern, deadline: number, index: SymbolIndex,
  aborted: (() => boolean) | undefined, maxMatches: number, attempts: number, sliced: boolean,
  zone?: { anchors: readonly number[]; collect?: Set<number>; review: boolean }) {
  const found = new Map<string, Found>();
  const setAside = new Map<string, SetAsideCopy>();
  const failed = !zone && canReview(pattern) ? new Set<number>() : undefined;
  let revisit: number[] | undefined;
  let resume: { id: number; orientation: number } | undefined;
  let limited = false;
  for (;;) {
    if (aborted?.() || performance.now() >= deadline || found.size >= maxMatches || attempts <= 0) {
      limited = true;
      break;
    }
    const slice = index.matchPattern(pattern, { onePerPathSet: true, maxAttempts: attempts, maxMatches: maxMatches - found.size,
      collect: zone?.collect ?? (revisit ? undefined : failed), revisit: zone?.review ? zone.anchors : revisit,
      deadline, aborted, resume, anchors: zone?.anchors,
      pause: sliced ? performance.now() + SLICE_MS : undefined, modelPage: isModelPage(pattern, vector) });
    attempts -= slice.attempts;
    for (const { x, y, box, pathIds, scale, doubts, model, order } of slice.pins) {
      const key = (pathIds ?? []).join(",");
      const known = found.get(key);
      if (box && (!known || doubts.length < known.doubts.length)) {
        found.set(key, { x, y, box, pathIds: pathIds ?? [], scale, doubts, model, order: known?.order ?? order });
      }
    }
    for (const copy of slice.setAside) if (!setAside.has(copy.key)) setAside.set(copy.key, copy);
    if (slice.limited) {
      limited = true;
      break;
    }
    resume = slice.resume ?? undefined;
    if (!resume) {
      if (revisit || !failed?.size) break;
      // A symmetric copy may have failed under other poses. Do not retry its successful outline.
      const kept = new Set([...found.values()].flatMap(({ pathIds }) => pathIds));
      revisit = [...failed].filter((id) => !kept.has(id));
      if (!revisit.length) break;
      limited = failed.size > SYMBOL_MAX_FAILED_ANCHORS;
    }
    if (sliced) yield;
  }
  return {
    found: [...found.values()].filter(({ pathIds }) => !pathIds.some((id) => vector.groups[vector.paths[id].group].ambiguousFill)),
    setAside: [...setAside.values()].filter(({ key }) => !found.has(key)),
    limited: limited || performance.now() >= deadline,
  };
}

const canReview = (pattern: SymbolPattern) => pattern.framed && pattern.marked && pattern.shapes.length <= 33;
type Zone = { page: VectorPageExtraction; anchors: number[]; index: SymbolIndex };

/** The first vertex offset is a path's stable identity across overlapping zones.
 * Decide size, coincident copies and the review order only once for the whole sheet. */
export async function vectorSymbolHitsInZones(seed: VectorPageExtraction, pattern: SymbolPattern, painted: number[], deadline: number,
  zones: (retry?: Set<number>) => AsyncIterable<Zone | null>, aborted: () => boolean) {
  const starts = (page: VectorPageExtraction, ids: readonly number[]) => ids.map((id) => page.paths[id].start);
  const model = starts(seed, painted).join(",");
  const found = new Map<string, Found>();
  const rejected = new Map<string, SetAsideCopy>();
  const failed = canReview(pattern) ? new Set<number>() : undefined;
  let limited = false;

  async function visit(retry?: Set<number>) {
    for await (const zone of zones(retry)) {
      if (!zone) { limited = true; continue; }
      if (aborted() || performance.now() >= deadline || found.size >= SYMBOL_MAX_MATCHES) { limited = true; break; }
      const { page, anchors } = zone;
      const collect = !retry && failed ? new Set<number>() : undefined;
      const batch = await drain(matchSlices(page, pattern, deadline, zone.index, aborted, SYMBOL_MAX_MATCHES - found.size, Infinity,
        true, { anchors, collect, review: !!retry }));
      for (const hit of batch.found) {
        const pathIds = starts(page, hit.pathIds);
        const key = pathIds.join(",");
        const prior = found.get(key);
        if (!prior || hit.doubts.length < prior.doubts.length || (hit.doubts.length === prior.doubts.length && hit.order! < prior.order!)) {
          found.set(key, { ...hit, pathIds, model: key === model, order: Math.min(prior?.order ?? Infinity, hit.order!) });
        } else if (hit.order! < prior.order!) prior.order = hit.order;
      }
      for (const copy of batch.setAside) {
        if (rejected.size >= 12_000) { limited = true; break; }
        const key = starts(page, copy.key.split(",").map(Number)).join(",");
        rejected.set(key, { ...copy, key });
      }
      if (collect && failed) for (const id of collect) {
        if (failed.size >= SYMBOL_MAX_FAILED_ANCHORS) { limited = true; break; }
        failed.add(page.paths[id].start);
      }
      limited ||= batch.limited;
    }
  }

  // A review can consume only the slots left after *all* zones have had their exact pass.
  await visit();
  if (failed?.size && found.size < SYMBOL_MAX_MATCHES && !aborted() && performance.now() < deadline) {
    for (const { pathIds } of found.values()) for (const start of pathIds) failed.delete(start);
    if (failed.size) await visit(failed);
  }
  const copies = [...found.values()].sort((a, b) => a.order! - b.order!);
  const aside = [...rejected.values()].filter(({ key }) => !found.has(key));
  const result = judgedHits(copies, aside, ({ x, y }) => x >= 0 && x <= seed.width && y >= 0 && y <= seed.height);
  return { ...result, limited: limited || aborted() || performance.now() >= deadline };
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
