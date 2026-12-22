import "server-only";

import { join } from "node:path";

import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { countMarkPageFrames } from "./count-mark-geometry-server";
import { symbolPageProposals } from "./count-mark-reading";
import { cropRasterSymbol, matchRasterSymbol, symbolBitmap } from "./count-marks-symbol-raster";
import { SYMBOL_SEARCH_LIMITS, type SymbolSearchPageStatus } from "./count-marks-symbol-contracts";
import { extractVectorPage } from "./vectors/extraction";
import { presentQuestions, QUESTIONS_PRESENTED } from "./bench/count-pins/symbol-doubts";
import { indexInkPage, inkPattern, inkSymbolHits, withPrintedCopies } from "./count-marks-symbol-ink";
import { installationOf, sizedHits, vectorPattern, vectorSymbolHits } from "./count-marks-symbol-vector";
import { boxContains, type Box, type Point } from "./vectors/geometry";
import { isRasterExtraction } from "./vectors/pipeline";

export { installationOf, symbolPattern, vectorPattern, vectorSymbolHits, type SymbolPattern } from "./count-marks-symbol-vector";

/** The longer side a page is rendered at for the raster matcher, unless drawn and rendered finer. */
export const RENDER_EDGE = 1600;
/**
 * A page drawn from its own vector drawing is rendered finer for the raster matcher: on an A0 sheet at 1,600 px a symbol
 * is some 14 × 11 pixels, where a table's cell or a label looks like any other. The page is rendered so that the framed
 * example's longer side reaches DRAWN_PATTERN_EDGE pixels, between RENDER_EDGE and DRAWN_RENDER_EDGE: a large example
 * stays at 1,600 px (and within the matcher's pattern size), a small one goes up to 4,800 px. Measured on a dense A0 at
 * 4,800 px: the PDF read dominates (2.6 s, as at 1,600 px), the picture is some 1.4 MB, the match 0.4–0.6 s.
 */
const DRAWN_RENDER_EDGE = 4800;
const DRAWN_PATTERN_EDGE = 48;

/** The longer side a drawn page is rendered at for an example framed on it (a box normalised on the page). */
export function drawnRenderEdge(example: Box, geometry: { width: number; height: number }) {
  const side = Math.max((example.x1 - example.x0) * geometry.width, (example.y1 - example.y0) * geometry.height)
    / Math.max(geometry.width, geometry.height);
  if (!(side > 0)) return RENDER_EDGE;
  return Math.min(DRAWN_RENDER_EDGE, Math.max(RENDER_EDGE, Math.ceil(DRAWN_PATTERN_EDGE / side)));
}
const MAX_EMBEDDED_IMAGE_PIXELS = 24_000_000;
/**
 * A page's time: its drawing read (4 s measured on a real A0 of 342,000 subpaths) then searched (1 to 2 s), or its picture
 * made and searched, which has a time of its own within the page's.
 */
const PAGE_TIMEOUT_MS = 10_000;
const VECTOR_TIMEOUT_MS = 8_000;
const RASTER_TIMEOUT_MS = 4_000;
const SEARCH_SOURCE_TIMEOUT_MS = 12_000;
/** What a page's drawing may hold to be searched; past it, its picture is. As many as « Symboles identiques » indexes. */
const MAX_VECTOR_PATHS = 600_000;
const MAX_VECTOR_POINTS = 1_800_000;
/** Past this many subpaths, copies are found by their ink only: pairing vertices spends its attempts before reaching them. */
const MAX_PAIRED_PATHS = 90_000;

type Geometry = Awaited<ReturnType<typeof countMarkPageFrames>>[number]["geometry"];
export type SymbolPageSource = { bytes: Uint8Array; page: number; geometry: Geometry };
type Source = SymbolPageSource;
export type SearchPageResult = {
  status: SymbolSearchPageStatus;
  marks: ReturnType<typeof symbolPageProposals>;
  /**
   * Of the marks, the questions (copies with doubts, symbol-doubts.ts); the questions beyond those proposed, announced
   * only; and the copies set aside, their lettering differing.
   */
  doubtful?: number;
  unpresented?: number;
  setAside?: number;
};
/**
 * The request's abort, in the symbol thread (symbol-thread-work.ts): `aborted` is asked inside the matchers' loops,
 * `signal` stops a page's extraction or render under way. Without it, a page runs to its deadline.
 */
export type SymbolReadStop = { signal: AbortSignal; aborted: () => boolean };

function deadlineIn(deadline: number, max: number) {
  return Math.max(1, Math.min(max, Math.floor(deadline - performance.now())));
}

/** Keep up to one second for the usual picture, or half the remaining time on a short deadline. */
function renderDeadline(edge: number, deadline: number) {
  return edge !== RENDER_EDGE ? deadline - Math.min(1_000, Math.max(0, deadline - performance.now()) / 2) : deadline;
}

/** What the search across sheets reads of one page: it reads up to twelve of them in one request. */
export const SYMBOL_PAGE_LIMITS = { paths: MAX_VECTOR_PATHS, points: MAX_VECTOR_POINTS, timeoutMs: VECTOR_TIMEOUT_MS } as const;
export type SymbolPageLimits = { paths: number; points: number; timeoutMs: number };

/**
 * The page's vector drawing (null past the limits, the deadline, or a size that differs from the page's), and whether the
 * page is drawn rather than scanned: a drawing past the limits (too dense for the vector matcher) is drawn too.
 */
export async function vectorPageRead(source: Source, deadline: number, limits: SymbolPageLimits = SYMBOL_PAGE_LIMITS,
  signal?: AbortSignal, extract = extractVectorPage) {
  if (performance.now() >= deadline || signal?.aborted) return { page: null, drawn: false };
  try {
    const page = await extract(source.bytes, source.page, {
      includeFilledSymbols: true, timeoutMs: deadlineIn(deadline, limits.timeoutMs), signal,
    });
    if (Math.abs(page.width - source.geometry.width) > 0.02 || Math.abs(page.height - source.geometry.height) > 0.02) {
      return { page: null, drawn: false };
    }
    const drawn = page.paths.length > 0 && !isRasterExtraction(page);
    if (page.paths.length > limits.paths || page.points.length > limits.points * 2) return { page: null, drawn };
    return { page, drawn };
  } catch {
    return { page: null, drawn: false };
  }
}

/**
 * A page's pixels for the raster matcher, or why not: `failed` when the picture cannot be made of this page (an image
 * left out as too large, a render that fails), `timeout` when the renderer ran out of time, and `transient` otherwise.
 */
export async function rasterPageRead(source: Source, deadline: number, options: { edge?: number; signal?: AbortSignal } = {})
  : Promise<{ raster: ReturnType<typeof symbolBitmap>; edge: number } | { failed: "failed" | "transient" | "timeout" }> {
  if (deadline - performance.now() < 1 || options.signal?.aborted) return { failed: "transient" };
  const { width, height } = source.geometry;
  const edge = options.edge ?? RENDER_EDGE;
  const rendered = await renderPdfPages(source.bytes, {
    pages: [source.page], maxTextCharsPerPage: 1, maxTextItemsPerPage: 1, textItemOverflow: "truncate",
    image: { mode: "each", crop: { x0: 0, y0: 0, x1: width, y1: height }, maxScale: 2,
      maxEdgePx: edge, jpegQualities: [92, 82], maxBytes: edge > RENDER_EDGE ? 6_000_000 : 1_500_000 },
    limits: { maxPages: 1, maxEmbeddedImagePixels: MAX_EMBEDDED_IMAGE_PIXELS, maxHeapMb: 384,
      timeoutMs: deadlineIn(renderDeadline(edge, deadline), RASTER_TIMEOUT_MS) },
    signal: options.signal,
  });
  const result = rendered.pages[0];
  if (rendered.timedOut) return { failed: "timeout" };
  if (!result || options.signal?.aborted || performance.now() >= deadline) return { failed: "transient" };
  if (result.failed || result.droppedImages || result.imageIssue === "too_large" || result.imageIssue === "render_failed") {
    return { failed: "failed" };
  }
  if (!result.image) return { failed: "transient" };
  try {
    // Resolve the same optional native canvas as the PDF renderer in the Node runtime.
    const fromProject = process.getBuiltinModule("node:module").createRequire(join(process.cwd(), "package.json"));
    const canvas = fromProject("@napi-rs/canvas") as typeof import("@napi-rs/canvas");
    const image = await canvas.loadImage(Buffer.from(result.image.data, "base64"));
    if (options.signal?.aborted || performance.now() >= deadline) return { failed: "transient" };
    const surface = canvas.createCanvas(image.width, image.height);
    const context = surface.getContext("2d", { alpha: false });
    context.drawImage(image, 0, 0);
    return { raster: symbolBitmap(image.width, image.height, context.getImageData(0, 0, image.width, image.height).data), edge };
  } catch {
    return { failed: "transient" };
  }
}

/** A page's pixels for the raster matcher, or null (the search across sheets). */
export async function rasterPage(source: Source, deadline: number, options: { edge?: number; signal?: AbortSignal } = {}) {
  const read = await rasterPageRead(source, deadline, options);
  return "raster" in read ? read.raster : null;
}

/**
 * The search across sheets' reader of one example: it runs in the symbol thread, never in the server's own process
 * (symbol-thread-work.ts). `stop` ends the reading of the example; each page searched has its own.
 */
export async function makeSymbolReader(source: Source, example: Box, deadline: number, stop?: SymbolReadStop,
  extract = extractVectorPage) {
  const sourceDeadline = Math.min(deadline, performance.now() + SEARCH_SOURCE_TIMEOUT_MS);
  const { page: sourceVector, drawn: sourceDrawn } = await vectorPageRead(source, sourceDeadline, SYMBOL_PAGE_LIMITS, stop?.signal, extract);
  const drawing = sourceVector?.paths.length && !isRasterExtraction(sourceVector) ? sourceVector : null;
  const pattern = drawing && drawing.paths.length <= MAX_PAIRED_PATHS ? vectorPattern(drawing, example) : null;
  // The example as ink; its page's index lives until that page is searched, like the first picture below.
  let sourceInk = drawing ? indexInkPage(drawing, () => !!stop?.aborted() || performance.now() >= sourceDeadline) ?? undefined : undefined;
  const framed = { x0: example.x0 * source.geometry.width, y0: example.y0 * source.geometry.height,
    x1: example.x1 * source.geometry.width, y1: example.y1 * source.geometry.height };
  const printed = sourceInk ? inkPattern(sourceInk, framed) : null;
  // The example and the sheet searched are rendered at the same size: finer only when both are drawn.
  const drawnEdge = drawnRenderEdge(example, source.geometry);
  const samples = new Map<number, ReturnType<typeof cropRasterSymbol>>();
  // The source is searched in page order. Hold at most one packed
  // mask until its page, the end of the document or cancellation.
  let initial: { edge: number; raster: ReturnType<typeof symbolBitmap> } | undefined;
  let opening = true;
  /**
   * The example's picture at the size asked, and that size; a finer one that cannot be made (too large to render, out of
   * time) falls back to the usual size, and so does the sheet searched with it.
   */
  async function rasterSample(edge: number, pageDeadline: number, signal?: AbortSignal): Promise<{ edge: number; sample: ReturnType<typeof cropRasterSymbol> }> {
    if (signal?.aborted || performance.now() >= pageDeadline) return { edge, sample: null };
    if (!samples.has(edge)) {
      const rendered = await rasterPage(source, pageDeadline, { edge, signal });
      // A reading stopped by its request's abort is not the example's picture: nothing is kept of it.
      if (signal?.aborted || performance.now() >= pageDeadline) return { edge, sample: null };
      const sample = rendered ? cropRasterSymbol(rendered, example) : null;
      samples.set(edge, sample);
      if (opening && rendered && sample) initial = { edge, raster: rendered };
    }
    const sample = samples.get(edge) ?? null;
    return !sample && edge !== RENDER_EDGE && !signal?.aborted ? rasterSample(RENDER_EDGE, pageDeadline, signal) : { edge, sample };
  }
  if (!pattern && !printed && !(await rasterSample(sourceDrawn ? drawnEdge : RENDER_EDGE, sourceDeadline, stop?.signal)).sample) return null;

  opening = false;
  return async function search(target: Source & { answerId: string; itemId: string; fileId: string; revision: string },
    exclusions: readonly Box[], pageStop?: SymbolReadStop): Promise<SearchPageResult> {
    const { width, height } = target.geometry;
    const samePage = source.bytes === target.bytes && source.page === target.page &&
      width === source.geometry.width && height === source.geometry.height &&
      target.geometry.rotation === source.geometry.rotation && target.geometry.user_unit === source.geometry.user_unit &&
      target.geometry.view_box.every((n, i) => n === source.geometry.view_box[i]);
    const ready = samePage ? initial : undefined;
    const stopped = (limit: number) => pageStop?.aborted() || pageStop?.signal.aborted || performance.now() >= limit;
    const inkReady = samePage ? sourceInk : undefined;
    if (stopped(deadline)) {
      initial = sourceInk = undefined;
      return { status: "limit", marks: [] };
    }
    if (source.bytes !== target.bytes || target.page >= source.page) initial = sourceInk = undefined;
    const pageDeadline = Math.min(deadline, performance.now() + PAGE_TIMEOUT_MS);
    const { page: vector, drawn } = samePage ? { page: sourceVector, drawn: sourceDrawn }
      : await vectorPageRead(target, pageDeadline, SYMBOL_PAGE_LIMITS, pageStop?.signal, extract);
    const eligible = (centre: Point) => centre.x >= 0 && centre.x <= 1 && centre.y >= 0 && centre.y <= 1
      && !exclusions.some((box) => boxContains(box, centre));
    const onInstallation = installationOf(vector, pageDeadline);
    const frame = { sheet: target.fileId, generation: target.revision, page: target.page, width, height };
    const drawing = vector?.paths.length && !isRasterExtraction(vector) ? vector : null;
    const pairs = !!pattern && !!drawing && drawing.paths.length <= MAX_PAIRED_PATHS;
    const ink = printed && drawing ? inkReady ?? indexInkPage(drawing, () => stopped(pageDeadline)) : null;
    // A sheet neither matcher of drawings can search is left to its picture.
    if (vector && (pairs || (printed && ink))) {
      const keep = (centre: Point) => eligible({ x: centre.x / width, y: centre.y / height }) && onInstallation(centre);
      const paired = pairs
        ? vectorSymbolHits(vector, pattern, pageDeadline, { aborted: pageStop?.aborted, keep })
        : { hits: [], setAside: 0, judged: [], copies: [], limited: false };
      const inked = printed && ink ? inkSymbolHits(ink, printed, { aborted: pageStop?.aborted, keep,
        deadline: pageDeadline, model: samePage ? framed : undefined, taken: paired.judged, paired: paired.copies }) : null;
      const found = { hits: inked ? withPrintedCopies(sizedHits(paired.copies, inked.reference), inked.hits) : paired.hits,
        limited: paired.limited || (inked ? inked.limited : !!printed),
        setAside: paired.setAside + (inked?.setAside ?? 0) };
      // The copies without doubt first, then the questions, the most probable first (vectorSymbolHits): at most
      // QUESTIONS_PRESENTED of them are proposed, the page's limit keeps the copies first, and every question left out
      // by either limit is announced.
      const questions = found.hits.filter(({ doubts }) => doubts.length);
      const copies = found.hits.filter(({ doubts }) => !doubts.length);
      const { shown, unpresented } = presentQuestions(copies, questions, SYMBOL_SEARCH_LIMITS.pageHits);
      const hits = shown.map(({ x, y, box, method, confidence, doubts }) => ({ x, y, box, method, confidence, doubts }));
      const limited = found.limited || copies.length + Math.min(questions.length, QUESTIONS_PRESENTED) > SYMBOL_SEARCH_LIMITS.pageHits
        || performance.now() >= pageDeadline;
      return { status: limited ? "limited" : "vector", marks: symbolPageProposals(frame, target.itemId, hits),
        doubtful: hits.filter(({ doubts }) => doubts.length).length, setAside: found.setAside, unpresented };
    }

    const bothDrawn = drawn && sourceDrawn;
    const pictureDeadline = Math.min(pageDeadline, performance.now() + RASTER_TIMEOUT_MS);
    const { edge: sampled, sample } = await rasterSample(bothDrawn ? drawnEdge : RENDER_EDGE, pictureDeadline, pageStop?.signal);
    // Both drawn: the sheet is rendered at the example's own pixels per point, whatever its paper size, so the pattern
    // keeps its size (within the matcher's) instead of following the sheet's (an A0's example on an A3 sheet). An example
    // at the usual size (its finer picture could not be made) has the sheet at the usual size too.
    const edgeFor = (sample: ReturnType<typeof cropRasterSymbol>, at: number) => bothDrawn && sample && at !== RENDER_EDGE
      ? Math.min(DRAWN_RENDER_EDGE, Math.max(1, Math.round(sample.pageWidth / source.geometry.width * Math.max(width, height))))
      : RENDER_EDGE;
    let template = sample;
    let edge = edgeFor(template, sampled);
    if (stopped(pictureDeadline)) return { status: "limit", marks: [] };
    let raster = template && (ready?.edge === edge ? ready.raster
      : await rasterPage(target, pictureDeadline, { edge, signal: pageStop?.signal }));
    // The sheet searched cannot be made finer: both at the usual size.
    if (template && !raster && edge !== RENDER_EDGE && !stopped(pictureDeadline)) {
      template = (await rasterSample(RENDER_EDGE, pictureDeadline, pageStop?.signal)).sample;
      edge = RENDER_EDGE;
      raster = template && await rasterPage(target, pictureDeadline, { edge, signal: pageStop?.signal });
    }
    if (!template || !raster) return { status: pageStop?.signal.aborted || performance.now() >= pictureDeadline ? "limit" : "unreadable", marks: [] };
    const relativeScale = (raster.width / width) / (template.pageWidth / source.geometry.width);
    // The stricter tuning needs both pictures drawn: a scanned example's noise would fail it on a drawn page.
    const result = matchRasterSymbol(raster, template, { scale: relativeScale, deadline: pictureDeadline, drawing: bothDrawn,
      aborted: pageStop?.aborted,
      maxHits: SYMBOL_SEARCH_LIMITS.pageHits, eligible: (centre) => eligible(centre) && onInstallation({ x: centre.x * width, y: centre.y * height }) });
    if (!result.searched) return { status: result.limited ? "limit" : "unreadable", marks: [] };
    const sx = width / raster.width, sy = height / raster.height;
    const marks = result.occurrences.map((hit) => ({
      ...hit, x: hit.x * sx, y: hit.y * sy, box: { x0: hit.box.x0 * sx, y0: hit.box.y0 * sy, x1: hit.box.x1 * sx, y1: hit.box.y1 * sy },
    }));
    return { status: result.limited ? "limited" : "raster", marks: symbolPageProposals(frame, target.itemId, marks) };
  };
}
