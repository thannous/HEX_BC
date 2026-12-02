import "server-only";

import { join } from "node:path";

import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { legendSymbolPaths } from "./bench/count-pins/legend";
import { installationRegions } from "./bench/count-pins/propose";
import { indexSymbolPage } from "./bench/count-pins/symbols";
import { countMarkPageFrames } from "./count-mark-geometry-server";
import { symbolPageProposals } from "./count-mark-reading";
import { collapseSymbolOccurrences, cropRasterSymbol, matchRasterSymbol, symbolBitmap } from "./count-marks-symbol-raster";
import { SYMBOL_SEARCH_LIMITS, type SymbolSearchPageStatus } from "./count-marks-symbol-contracts";
import { extractVectorPage, type VectorPageExtraction } from "./vectors/extraction";
import { boxContains, type Box, type Point } from "./vectors/geometry";
import { readLegend } from "./vectors/legend";
import { buildPageModel } from "./vectors/page-model";
import { isRasterExtraction } from "./vectors/pipeline";

const RENDER_EDGE = 1600;
const MAX_EMBEDDED_IMAGE_PIXELS = 24_000_000;
const PAGE_TIMEOUT_MS = 4_000;
const SEARCH_SOURCE_TIMEOUT_MS = 7_000;
const MAX_VECTOR_PATHS = 90_000;
const MAX_VECTOR_POINTS = 600_000;

type Geometry = Awaited<ReturnType<typeof countMarkPageFrames>>[number]["geometry"];
type Source = { bytes: Uint8Array; page: number; geometry: Geometry };
type SearchPageResult = {
  status: SymbolSearchPageStatus;
  marks: ReturnType<typeof symbolPageProposals>;
};

function deadlineIn(deadline: number, max: number) {
  return Math.max(1, Math.min(max, Math.floor(deadline - performance.now())));
}

async function vectorPage(source: Source, deadline: number) {
  if (performance.now() >= deadline) return null;
  try {
    const page = await extractVectorPage(source.bytes, source.page, {
      includeFilledSymbols: true, timeoutMs: deadlineIn(deadline, PAGE_TIMEOUT_MS),
    });
    if (page.paths.length > MAX_VECTOR_PATHS || page.points.length > MAX_VECTOR_POINTS * 2
      || Math.abs(page.width - source.geometry.width) > 0.02 || Math.abs(page.height - source.geometry.height) > 0.02) return null;
    return page;
  } catch {
    return null;
  }
}

async function rasterPage(source: Source, deadline: number) {
  if (performance.now() >= deadline) return null;
  const { width, height } = source.geometry;
  const rendered = await renderPdfPages(source.bytes, {
    pages: [source.page], maxTextCharsPerPage: 1, maxTextItemsPerPage: 1, textItemOverflow: "truncate",
    image: { mode: "each", crop: { x0: 0, y0: 0, x1: width, y1: height }, maxScale: 2,
      maxEdgePx: RENDER_EDGE, jpegQualities: [92, 82], maxBytes: 1_500_000 },
    limits: { maxPages: 1, maxEmbeddedImagePixels: MAX_EMBEDDED_IMAGE_PIXELS, maxHeapMb: 384,
      timeoutMs: deadlineIn(deadline, PAGE_TIMEOUT_MS) },
  });
  const result = rendered.pages[0];
  if (!result?.image || result.failed || result.droppedImages || rendered.timedOut) return null;
  try {
    // Resolve the same optional native canvas as the PDF renderer in the Node runtime.
    const fromProject = process.getBuiltinModule("node:module").createRequire(join(process.cwd(), "package.json"));
    const canvas = fromProject("@napi-rs/canvas") as typeof import("@napi-rs/canvas");
    const image = await canvas.loadImage(Buffer.from(result.image.data, "base64"));
    const surface = canvas.createCanvas(image.width, image.height);
    const context = surface.getContext("2d", { alpha: false });
    context.drawImage(image, 0, 0);
    return symbolBitmap(image.width, image.height, context.getImageData(0, 0, image.width, image.height).data);
  } catch {
    return null;
  }
}

function inPoints(bounds: Box, width: number, height: number) {
  return { x0: bounds.x0 * width, y0: bounds.y0 * height, x1: bounds.x1 * width, y1: bounds.y1 * height };
}

function vectorPattern(page: VectorPageExtraction | null, box: Box) {
  if (!page?.paths.length) return null;
  const index = indexSymbolPage(page);
  const paths = legendSymbolPaths(page, index, inPoints(box, page.width, page.height));
  if (!paths || paths.some((id) => page.paths[id].count > 256)
    || paths.reduce((total, id) => total + page.paths[id].count, 0) > 4096) return null;
  const pattern = index.pattern(paths);
  // A single straight segment is not a discriminating symbol.
  return pattern.shapes.length > 1 || pattern.shapes[0].n > 2 ? pattern : null;
}

export async function makeSymbolReader(source: Source, example: Box, deadline: number) {
  const sourceDeadline = Math.min(deadline, performance.now() + SEARCH_SOURCE_TIMEOUT_MS);
  const sourceVector = await vectorPage(source, sourceDeadline);
  const pattern = vectorPattern(sourceVector, example);
  let sample: ReturnType<typeof cropRasterSymbol> | undefined;
  async function rasterSample() {
    if (sample !== undefined) return sample;
    const rendered = await rasterPage(source, Math.min(deadline, performance.now() + PAGE_TIMEOUT_MS));
    sample = rendered ? cropRasterSymbol(rendered, example) : null;
    return sample;
  }
  if (!pattern && !await rasterSample()) return null;

  return async function search(target: Source & { answerId: string; itemId: string; fileId: string; revision: string },
    exclusions: readonly Box[]): Promise<SearchPageResult> {
    const { width, height } = target.geometry;
    const pageDeadline = Math.min(deadline, performance.now() + PAGE_TIMEOUT_MS);
    const samePage = source.bytes === target.bytes && source.page === target.page;
    const vector = samePage ? sourceVector : await vectorPage(target, pageDeadline);
    const eligible = (centre: Point) => centre.x >= 0 && centre.x <= 1 && centre.y >= 0 && centre.y <= 1
      && !exclusions.some((box) => boxContains(box, centre));
    const onInstallation = vector && vector.texts.length && performance.now() < pageDeadline
      ? installationRegions(vector, { legend: readLegend(buildPageModel(vector)), networks: null }).onInstallation
      : () => true;
    const frame = { sheet: target.fileId, generation: target.revision, page: target.page, width, height };
    if (pattern && vector?.paths.length && !isRasterExtraction(vector)) {
      const match = indexSymbolPage(vector).matchPattern(pattern, {
        onePerPathSet: true, maxAttempts: 250_000, maxMatches: 1200, deadline: pageDeadline,
      });
      const candidates = match.pins.flatMap(({ x, y, box, pathIds }) => box && eligible({ x: x / width, y: y / height })
        && onInstallation({ x, y }) && !pathIds?.some((id) => vector.groups[vector.paths[id].group].ambiguousFill)
        ? [{ x, y, box, method: "symbol_vector" as const, confidence: 1 }] : []);
      const hits = collapseSymbolOccurrences(candidates);
      const limited = match.limited || hits.length > SYMBOL_SEARCH_LIMITS.pageHits || performance.now() >= pageDeadline;
      return { status: limited ? "limited" : "vector",
        marks: symbolPageProposals(frame, target.itemId, hits.slice(0, SYMBOL_SEARCH_LIMITS.pageHits)) };
    }

    const template = await rasterSample();
    const rasterDeadline = Math.min(deadline, performance.now() + PAGE_TIMEOUT_MS);
    const raster = template && await rasterPage(target, rasterDeadline);
    if (!template || !raster) return { status: performance.now() >= deadline ? "limit" : "unreadable", marks: [] };
    const relativeScale = (raster.width / width) / (template.pageWidth / source.geometry.width);
    const result = matchRasterSymbol(raster, template, { scale: relativeScale, deadline: rasterDeadline,
      maxHits: SYMBOL_SEARCH_LIMITS.pageHits, eligible: (centre) => eligible(centre) && onInstallation({ x: centre.x * width, y: centre.y * height }) });
    if (!result.searched) return { status: result.limited ? "limit" : "unreadable", marks: [] };
    const sx = width / raster.width, sy = height / raster.height;
    const marks = result.occurrences.map((hit) => ({
      ...hit, x: hit.x * sx, y: hit.y * sy, box: { x0: hit.box.x0 * sx, y0: hit.box.y0 * sy, x1: hit.box.x1 * sx, y1: hit.box.y1 * sy },
    }));
    return { status: result.limited ? "limited" : "raster", marks: symbolPageProposals(frame, target.itemId, marks) };
  };
}
