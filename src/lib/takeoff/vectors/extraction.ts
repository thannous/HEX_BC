import "server-only";

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { z } from "zod";

import { withCadPage } from "@/lib/takeoff/vectors/cad-page";
import { NEAR_WHITE } from "@/lib/takeoff/vectors/colors";
import { PDF_PATH_GRID_STEPS_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import {
  decodeGlyphIndexTexts, GLYPH_INDEX_FONT_LIMITS, GLYPH_INDEX_TEXT_MAX, glyphIndexFont,
} from "@/lib/takeoff/vectors/glyph-index-text";

// Server extraction of one PDF page's vectors (TI-662 step 1): the stroked paths, their style and layer, and the text
// with positions. It runs in a separate process that is killed at the deadline (15 s per page): a page past it fails
// explicitly, never measured from a partial reading. The process gets no environment but PATH and NODE_ENV, reads the
// PDF from a pipe and writes one JSON line per page. Its files are in extraction-child/, run by Node as they are:
// - pdf-file.mjs reads the objects of the file a page needs and undoes the filters of its content strictly;
// - content.mjs scans that content once: what it paints, in order, with its pen, and the part of it that shows text;
// - pdfium.mjs opens the same page with PDFium (WebAssembly), which gives the geometry and the clips;
// - walk.mjs pairs PDFium's objects with the scan, one for one, and applies the rules below;
// - texts.mjs has pdf.js read the texts, on the part of the content that shows text, and convert the colours that are
//   neither grey nor RGB.
//
// A page is read whole or refused, with the reason in French (issue #1675). PDFium and pdf.js both return what they could
// read of a content cut or altered, without a word: 36 damaged copies of a page out of 36 for PDFium. So:
// - a content stream or a form whose compressed data is cut or altered is refused. One that ends with a flush marker
//   instead of a last block is whole (3 public plans in 367 are written so);
// - so is a page that draws a form or an image the file does not hold, or whose painted objects are not PDFium's;
// - so is a content with a number badly written (1e-05, 5-3), a word that is no operator or two words glued (lS), save in
//   its texts: PDFium passes over the operator that needed it. pdf.js read some of them, as another number;
// - so is a path operator with one operand too many: PDFium keeps the first ones, pdf.js the last ones;
// - so is a drawing placed further than 2^22 pt from its origin (metres of a national grid): PDFium and pdf.js keep its
//   points in 32 bits, which moves them by up to a few points;
// - a marked content whose layer is not declared is drawn, as viewers do: pdf.js stopped there, a fifth of the strokes
//   of a public plan missing.
//
// Facts the walk relies on, checked on PDFium as compiled in @hyzyla/pdfium 3.0.1:
// - PDFium makes an object of a painted path of two points or more (a closed move alone only under a round cap), of each
//   image and of each form, in the order of the content; a path that only clips makes none;
// - an object's matrix is the CTM of its own level, and a form's clips are those of the form alone, its BBox first;
// - PDFium drops the clip of an object that clip holds whole;
// - PDFium keeps every number in 32 bits and converts CMYK, Lab and inks otherwise than pdf.js. Without layers, a group is
//   its colour, width and dash, and a member's answers are stored under that name: these three come from the content, with
//   pdf.js's rounding, not from PDFium;
// - PDFium ignores UserUnit, tells neither the /OC of a form or an image nor the object number of a layer (stored
//   readings name a layer by it), rounds opacity to 1/255, gives a pattern as a grey and no colour for an image, and
//   skips a missing form: all that comes from the scan.
//
// Rules of the reading:
// - only stroke painting ops are measured (S s B B* b b*), and the lines a drawing tool prints as fills (a polyline with a
//   width): an opaque fill-only quadrilateral of a vivid colour, 0.3 to 7 pt wide and 2.5 times longer at least, is the
//   stroke of its axis at its width when it is part of a line (wide-lines.mjs), never a radiator alone, unless a closed
//   stroke outlines it after. The symbol reader may also ask for small closed fills instead. Neither path measures clipping;
// - a closed stroked subpath is flagged as drawn over its own fill (TI-751: a pipe exported as a filled polygon
//   and its outline) when its paint also fills it (B family, at ca above 0), or when an earlier fill-only
//   paint (f, f*), printed (no hidden level, ca above 0, outside a group painted at ca 0) and shown whole by its clip,
//   drew a subpath with the same bounding box to 0.05 pt. A pattern fill is a fill. Only the last 20 000 fill subpaths are
//   remembered. A stroke a clip cuts into open pieces is neither closed nor flagged;
// - only the visible page is read: the CropBox within the MediaBox. What the drawing holds outside it (a stroke crossing
//   its edge, a cartouche cropped off the sheet) is not printed. Strokes are cut to it; pdf.js already leaves out a text
//   whose origin lies outside it;
// - a clip applies after its own path is painted, follows q / Q, and a form's BBox clips its content. Strokes are cut to
//   the clip within the page (a rectangle exactly, another clip shape by its bounding box); a subpath inside it, to the
//   0.01 pt of the rounding, is kept as drawn;
// - image coverage is the union of the image footprints inside the clip, read on a 256 x 256 grid of the page; an image
//   that the default configuration hides (every open level must be shown) or painted at ca 0 is counted but covers
//   nothing. A mask of one pixel is a filled rectangle, not an image;
// - page space is in points of the sheet (1/72 in) after /Rotate and UserUnit, y down;
// - a stroke at CA 0 is not printed and not extracted, though its path still clips (W S). A transparency group painted at
//   ca 1 that needs no isolation keeps the alpha in force; any other group starts again from 1 and is painted at the
//   outer ca (nothing printed at 0). The group of a soft mask is never painted;
// - layers: a path belongs to the innermost /OC that names one; an image's or a form's own /OC counts as such a level; a
//   stroke an outer level hides (an ON layer nested in an OFF one, an OCMD of an OFF layer) is not printed and not
//   extracted; a stroke of a layer that is itself OFF is kept in that layer's group, which the page model never measures.
// Curves are flattened (2 to 16 chords by size). Points are rounded to 0.01 pt; a printed stroke with a coordinate that is
// not finite or beyond 10^7 pt fails the page, even outside the crop.
//
// The texts stay pdf.js's: its cutting and its characters are what the labels were tuned on. PDFium's own agree on 99.3 %
// of the texts of known plans but 94.5 % of new ones, and changed 7.9 % of the length read on one page. pdf.js was slow on
// the drawing around the texts, not on the texts.

// 6 (TI-751): a closed stroke drawn over its own fill is flagged (closed value 2, VectorPath.filled).
// 7: the texts of a font embedded without its character table are given back their characters (glyph-index-text.ts).
// 8: mark a subpath cut by the clip, so a gap there is never mistaken for a pipe crossing.
// 9: PDFium reads the strokes, and a page that cannot be read whole is refused.
// 10: a line printed as filled quadrilaterals is a stroke of their width (wide-lines.mjs).
// 11: a text carries its colour, which on a CAD drawing is that of the pipe it names.
export const VECTOR_EXTRACTION_VERSION = 11;
export const VECTOR_EXTRACTION_TIMEOUT_MS_PER_PAGE = 15_000;
/** V8 heap of the extraction process, measured on the heaviest plans of the bench (TI-662 load criterion). */
export const VECTOR_EXTRACTION_HEAP_MB = 1536;
/** WebAssembly memory PDFium may take: 1 GiB, twice the heaviest public plan (710 000 paths). */
const WASM_PAGES = 16_384;
/** Bounds of what one page may return: past them the page fails explicitly. */
export const VECTOR_EXTRACTION_LIMITS = {
  maxInputBytes: 64 * 1024 * 1024,
  maxPoints: 12_000_000,
  maxTexts: 50_000,
  /** A font file sent to the parent to prove its glyph order (maxFontBytes), and all those of one page (maxFontsBytes). */
  ...GLYPH_INDEX_FONT_LIMITS,
  maxOutputBytes: 200 * 1024 * 1024,
} as const;

const MARKER = "__VECTORS__";

const LayerSchema = z.object({ id: z.string(), name: z.string(), visible: z.boolean() }).strict();
const GroupKeySchema = z.object({
  layer: z.string().nullable(), color: z.string().max(16), width: z.number().finite().nonnegative(), body: z.literal(true).optional(), dash: z.string().max(200).nullable(),
  fill: z.literal(true).optional(),
  knockout: z.literal(true).optional(),
  ambiguousFill: z.literal(true).optional(),
  compoundFill: z.number().int().nonnegative().optional(),
  fillRule: z.enum(["even_odd", "nonzero"]).optional(),
}).strict();
const TextSchema = z.object({
  str: z.string().max(GLYPH_INDEX_TEXT_MAX), x: z.number().finite(), y: z.number().finite(), width: z.number().finite(),
  height: z.number().finite().nonnegative(), angle: z.number().finite(),
  /** The colour it is filled with, #rrggbb. Absent when the file does not tell it plainly (none set, a pattern). */
  color: z.string().regex(/^#[0-9a-f]{6}$/).optional(),
}).strict();
/** A text as the child returns it: `font` indexes `fonts` when its font returned glyph indices as characters. */
const RawTextSchema = TextSchema.extend({ font: z.number().int().nonnegative().optional() }).strict();
const GlyphFontSchema = z.object({
  name: z.string().max(200), cidTrueType: z.boolean(), widths: z.record(z.string(), z.number().finite()),
  /** For each code under 256 the page shows in the font, the character of the font file pdfjs draws for it (-1: unknown). */
  draws: z.record(z.string(), z.number().int().min(-1)),
  /** Whether every glyph of the font came with its own code as its character (no ToUnicode, no encoding mapped it). */
  codeAsText: z.boolean(),
  /** The embedded font file as pdfjs kept it, in base64, or null when it has none or exceeds maxFontBytes or maxFontsBytes. */
  file: z.string().nullable(),
}).strict();
// The page can contain millions of path indices. Validate the JSON array in
// place with the same non-negative safe-integer constraint, without cloning it.
const PathIndices = z.custom<number[]>((value) =>
  Array.isArray(value) && value.every(n => Number.isSafeInteger(n) && n >= 0));
const OutputSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true), version: z.literal(VECTOR_EXTRACTION_VERSION), page: z.number().int().positive(), pages: z.number().int().positive(),
    width: z.number().positive(), height: z.number().positive(), userUnit: z.number().positive(), rotate: z.number().int(),
    view: z.array(z.number()).length(4), layers: z.array(LayerSchema), groups: z.array(GroupKeySchema),
    texts: z.array(RawTextSchema), fonts: z.array(GlyphFontSchema), pathRuns: PathIndices, points: z.string(),
    counts: z.object({
      operators: z.number().int(), strokePaths: z.number().int(), fillPaths: z.number().int(), clipPaths: z.number().int(),
      images: z.number().int(), imageCoverage: z.number().min(0).max(1),
    }).strict(),
    timings: z.object({ operators_ms: z.number(), walk_ms: z.number(), text_ms: z.number() }).strict(),
    memory: z.object({ max_rss_kb: z.number().nonnegative(), heap_used_mb: z.number().nonnegative() }).strict(),
  }).strict(),
  /** `partial`: the page can be opened but not read whole. */
  z.object({ ok: z.literal(false), partial: z.boolean(), error: z.string() }).strict(),
]);

export type VectorLayer = z.infer<typeof LayerSchema>;
export type VectorGroupKey = z.infer<typeof GroupKeySchema>;
export type VectorText = z.infer<typeof TextSchema>;
/** One stroked subpath: points[start .. start + count) of the page's point buffer, as x, y pairs. */
export type VectorPath = { group: number; start: number; count: number; closed: boolean;
  /** Closed and drawn over its own fill (TI-751): a pipe exported as a filled polygon and its outline. */
  filled?: boolean;
  /** Bit 1 for the printed start and 2 for the printed end trimmed by a clip. */
  clipped?: number };

export type VectorPageExtraction = {
  page: number;
  pages: number;
  /** Page space: sheet points (1/72 in) after /Rotate and userUnit, origin top left, y down. */
  width: number;
  height: number;
  userUnit: number;
  rotate: number;
  layers: VectorLayer[];
  groups: VectorGroupKey[];
  texts: VectorText[];
  paths: VectorPath[];
  /** x0, y0, x1, y1… in page space. */
  points: Float32Array;
  /** The scales the main drawing may have by the views AutoCAD wrote in the file (cad-page.ts): none when that is not sure, absent without views. */
  viewScales?: number[];
  counts: { operators: number; strokePaths: number; fillPaths: number; clipPaths: number; images: number; imageCoverage: number };
  timings: { operators_ms: number; walk_ms: number; text_ms: number; total_ms: number };
  /** Peak resident memory of the extraction process (its own rusage), for the bounds of TI-662's load criterion. */
  memory: { max_rss_kb: number; heap_used_mb: number };
};

/** Whether each group of the page is drawn on a layer that is shown (or on none). */
export function shownGroups({ layers, groups }: Pick<VectorPageExtraction, "layers" | "groups">): boolean[] {
  const hidden = new Set(layers.filter((layer) => !layer.visible).map((layer) => layer.id));
  return groups.map((group) => group.layer === null || !hidden.has(group.layer));
}

/** A validated page before allocating one object per path. Each run is
 * [group, repetitions, points per path, flags], in drawing order. */
type PageWithRuns<T> = Omit<VectorPageExtraction, "paths"> & { pathRuns: T; pathCount: number };
export type CompactVectorPage = PageWithRuns<Uint32Array>;

/** Decode the worker's flags identically for an entire page or a single zone. */
export function vectorPathOfRun(group: number, start: number, count: number, flags: number): VectorPath {
  return flags > 2 ? { group, start, count, closed: false, clipped: flags - 2 }
    : flags === 2 ? { group, start, count, closed: true, filled: true }
    : { group, start, count, closed: flags === 1 };
}

export class VectorExtractionError extends Error {
  /** `incomplete`: the page opens but cannot be read whole; its message says why to the person, and reading again changes nothing. */
  constructor(readonly reason: "timeout" | "too_large" | "incomplete" | "failed" | "invalid_output", message: string) {
    super(message);
    this.name = "VectorExtractionError";
  }
}

function decode(raw: z.infer<typeof OutputSchema> & { ok: true }, totalMs: number): PageWithRuns<number[]> {
  const bytes = Buffer.from(raw.points, "base64");
  if (bytes.byteLength % 8 !== 0 || bytes.byteLength > VECTOR_EXTRACTION_LIMITS.maxPoints * 8) {
    throw new VectorExtractionError("invalid_output", "Tampon de points invalide.");
  }
  const points = new Float32Array(bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer
    : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  // Each run describes consecutive paths of the same style, size and end
  // flags. Prove complete coverage of the point buffer before expanding it.
  const runs = raw.pathRuns;
  if (runs.length % 4 !== 0) throw new VectorExtractionError("invalid_output", "Index des tracés invalide.");
  let pathsCount = 0, used = 0;
  for (let i = 0; i < runs.length; i += 4) {
    const group = runs[i], repeat = runs[i + 1], count = runs[i + 2], closed = runs[i + 3];
    used += repeat * count;
    if (group >= raw.groups.length || repeat < 1 || count < 2 || closed > 5 || used * 2 > points.length) {
      throw new VectorExtractionError("invalid_output", "Tracé hors du tampon de points.");
    }
    pathsCount += repeat;
  }
  if (used * 2 !== points.length) throw new VectorExtractionError("invalid_output", "Tampon de points incomplet.");
  return {
    page: raw.page, pages: raw.pages, width: raw.width, height: raw.height, userUnit: raw.userUnit, rotate: raw.rotate,
    layers: raw.layers, groups: raw.groups, pathRuns: runs, pathCount: pathsCount, points, counts: raw.counts,
    texts: decodeGlyphIndexTexts(raw.texts, raw.fonts.map(({ file, ...font }) =>
      glyphIndexFont({ ...font, file: file === null ? null : Buffer.from(file, "base64") })))
      .map(({ str, x, y, width, height, angle, color }) => ({ str, x, y, width, height, angle, ...(color && { color }) })),
    timings: { ...raw.timings, total_ms: Math.round(totalMs) }, memory: raw.memory,
  };
}

function expandPage({ pathRuns: runs, pathCount, ...page }: PageWithRuns<number[]>): VectorPageExtraction {
  const paths = new Array<VectorPath>(pathCount);
  let start = 0, next = 0;
  for (let i = 0; i < runs.length; i += 4) {
    const group = runs[i], repeat = runs[i + 1], count = runs[i + 2], flags = runs[i + 3];
    for (let n = 0; n < repeat; n++) {
      paths[next++] = vectorPathOfRun(group, start, count, flags);
      start += count;
    }
  }
  return { ...page, paths };
}

/** What the process is told: where PDFium and pdf.js are, and the limits of what it returns. */
function extractionSettings() {
  // Resolved through Node's own require: bundlers rewrite static imports of node:module.
  const requireFromProject = process.getBuiltinModule("node:module").createRequire(join(process.cwd(), "package.json"));
  const pdfjs = (file: string) => pathToFileURL(requireFromProject.resolve(["pdfjs-dist", "legacy", "build", file].join("/"))).href;
  const pdfium = join(dirname(requireFromProject.resolve(["@hyzyla", "pdfium", "package.json"].join("/"))), "dist");
  return {
    pdfjs: { moduleUrl: pdfjs("pdf.mjs"), workerUrl: pdfjs("pdf.worker.mjs"), folder: join(process.cwd(), "node_modules/pdfjs-dist") },
    pdfium: { moduleUrl: pathToFileURL(join(pdfium, "index.esm.js")).href, wasmPath: join(pdfium, "pdfium.wasm") },
    marker: MARKER, version: VECTOR_EXTRACTION_VERSION, gridSteps: PDF_PATH_GRID_STEPS_PER_POINT, nearWhite: NEAR_WHITE,
    maxPoints: VECTOR_EXTRACTION_LIMITS.maxPoints, maxTexts: VECTOR_EXTRACTION_LIMITS.maxTexts, textMax: GLYPH_INDEX_TEXT_MAX,
    maxFontBytes: VECTOR_EXTRACTION_LIMITS.maxFontBytes, maxFontsBytes: VECTOR_EXTRACTION_LIMITS.maxFontsBytes,
  };
}

type ExtractionOptions = { timeoutMs?: number; clock?: () => number; includeFilledSymbols?: boolean; signal?: AbortSignal };

function startExtractionWorker(bytes: Uint8Array) {
  const child = spawn(process.execPath, [
    `--max-old-space-size=${VECTOR_EXTRACTION_HEAP_MB}`, `--wasm-max-mem-pages=${WASM_PAGES}`,
    // The process's files stay out of the bundle: next.config.ts traces them.
    join(process.cwd(), "src/lib/takeoff/vectors/extraction-child/main.mjs"), JSON.stringify(extractionSettings()),
  ], {
    stdio: ["pipe", "pipe", "ignore", "ipc"],
    cwd: process.cwd(),
    // The reader needs no key, token or server secret.
    env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "development" },
  });
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const stdin = child.stdin!;
  stdin.on("error", () => undefined);
  stdin.end(Buffer.from(bytes));
  return { child, stdout: child.stdout!, exited };
}

function readExtractionReply(line: string, page: number, elapsedMs: number) {
  let parsed: z.infer<typeof OutputSchema>;
  try {
    parsed = OutputSchema.parse(JSON.parse(line.slice(MARKER.length)));
  } catch {
    throw new VectorExtractionError("invalid_output", `Réponse invalide de l’extraction vectorielle (page ${page}).`);
  }
  if (!parsed.ok) {
    const budget = /budget/.test(parsed.error);
    const what = /text budget/.test(parsed.error) ? "de textes" : "de tracés";
    throw new VectorExtractionError(budget ? "too_large" : parsed.partial ? "incomplete" : "failed",
      budget ? `La page ${page} dépasse le volume ${what} lu par l’extraction.`
        : parsed.partial ? `La page ${page} ne peut pas être lue en entier : ${parsed.error}`
        : `Extraction vectorielle impossible (page ${page}) : ${parsed.error}`);
  }
  if (parsed.page !== page) throw new VectorExtractionError("invalid_output", `Page inattendue de l’extraction vectorielle (page ${page}).`);
  return decode(parsed, elapsedMs);
}

/** Sequential page reads of one document. An interrupted or failed page drops its process; the next read reopens the bytes. */
function createReader<T>(bytes: Uint8Array, project: (page: PageWithRuns<number[]>) => T) {
  let worker: ReturnType<typeof startExtractionWorker> | null = null;
  let interrupt: (() => void) | null = null;
  let closed = false;
  let stopping: Promise<void> | null = null;

  function stop() {
    if (!worker) return;
    stopping = worker.exited;
    worker.child.kill("SIGKILL");
    worker = null;
  }
  async function close() {
    closed = true;
    interrupt?.();
    stop();
    await stopping;
  }

  async function read(page: number, options: ExtractionOptions = {}): Promise<T> {
    if (bytes.byteLength === 0 || bytes.byteLength > VECTOR_EXTRACTION_LIMITS.maxInputBytes) {
      throw new VectorExtractionError("too_large", "Le PDF est vide ou dépasse la taille lue par l’extraction vectorielle.");
    }
    const interrupted = () => new VectorExtractionError("timeout", `Extraction vectorielle de la page ${page} interrompue.`);
    if (worker && !worker.child.connected) stop();
    if (stopping) await stopping;
    if (closed || options.signal?.aborted) throw interrupted();
    if (interrupt) throw new VectorExtractionError("failed", "Une autre page est en cours de lecture.");
    const clock = options.clock ?? (() => performance.now());
    const startedAt = clock();
    const timeoutMs = options.timeoutMs ?? VECTOR_EXTRACTION_TIMEOUT_MS_PER_PAGE;
    worker ??= startExtractionWorker(bytes);
    const { child, stdout } = worker;
    stopping = null;
    return new Promise((resolve, reject) => {
      let size = 0;
      const done = () => {
        interrupt = null;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        child.removeListener("error", failed);
        child.removeListener("close", failed);
        stdout.removeListener("data", countBytes);
        lines.close();
      };
      const fail = (error: VectorExtractionError) => {
        if (interrupt !== abort) return;
        done();
        stop();
        reject(error);
      };
      const abort = () => fail(interrupted());
      const failed = () => fail(new VectorExtractionError("failed", `L’extraction vectorielle de la page ${page} s’est arrêtée sans résultat.`));
      const countBytes = (chunk: Buffer) => {
        size += chunk.length;
        if (size > VECTOR_EXTRACTION_LIMITS.maxOutputBytes) {
          fail(new VectorExtractionError("too_large", `La page ${page} dépasse le volume de tracés lu par l’extraction.`));
        }
      };
      const deadline = timeoutMs % 1000 === 0 ? `${timeoutMs / 1000} s` : `${timeoutMs} ms`;
      const timer = setTimeout(() => fail(new VectorExtractionError("timeout",
        `Extraction vectorielle de la page ${page} interrompue après ${deadline}.`)), timeoutMs);
      stdout.on("data", countBytes);
      const lines = createInterface({ input: stdout });
      lines.on("line", (line) => {
        if (interrupt !== abort || !line.startsWith(MARKER)) return;
        try {
          const value = project(readExtractionReply(line, page, clock() - startedAt));
          done();
          resolve(value);
        } catch (error) {
          fail(error instanceof VectorExtractionError ? error : new VectorExtractionError("invalid_output", String(error)));
        }
      });
      interrupt = abort;
      child.once("error", failed);
      child.once("close", failed);
      options.signal?.addEventListener("abort", abort, { once: true });
      child.send({ page, includeFilledSymbols: options.includeFilledSymbols === true }, (error) => { if (error) failed(); });
    });
  }
  return { read, close };
}

export function createVectorDocumentReader(bytes: Uint8Array) {
  const { read, close } = createReader(bytes, expandPage);
  return { read: async (page: number, options?: ExtractionOptions) => withCadPage(bytes, await read(page, options)), close };
}

async function extractOne<T>(bytes: Uint8Array, page: number, options: ExtractionOptions, project: (page: PageWithRuns<number[]>) => T) {
  const reader = createReader(bytes, project);
  try {
    return await reader.read(page, options);
  } finally {
    await reader.close();
  }
}

/** Extracts an individual page with the same isolation, deadline and geometry as a document reader. */
export async function extractVectorPage(bytes: Uint8Array, page: number, options: ExtractionOptions = {}) {
  return withCadPage(bytes, await extractOne(bytes, page, options, expandPage));
}

/** Keep the validated runs only when a whole-page index would exceed a limit.
 * The worker's own point, text and byte budgets still apply to the entire page. */
export function extractVectorPageForZones(bytes: Uint8Array, page: number, options: ExtractionOptions,
  limits: { paths: number; points: number }): Promise<VectorPageExtraction | CompactVectorPage> {
  return extractOne(bytes, page, options, (decoded) =>
    decoded.pathCount > limits.paths || decoded.points.length / 2 > limits.points
      ? { ...decoded, pathRuns: new Uint32Array(decoded.pathRuns) }
      : expandPage(decoded));
}
