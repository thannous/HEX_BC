import "server-only";

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

import { OCR_MODELS } from "@/lib/imports/pdf-zone-reader-ocr-models";
import {
  LABEL_OCR_TIMEOUT_MS_PER_PAGE, OCR_IMAGE_MAX_PAGE_SHARE, OCR_IMAGE_MIN_SIDE_PT, OCR_MAX_IMAGE_PIXELS, OCR_MIN_SOURCE_DPI, OCR_MIN_VISIBLE_SHARE, OCR_PAGE_MAX_IMAGES, OCR_RENDER_DPI,
  OCR_RENDER_MAX_PIXELS, OCR_RENDER_MAX_SIDE_PX, ocrPageTexts, type OcrText,
} from "./count-mark-label-ocr";
import type { Schematic } from "./count-mark-blocks";

/**
 * Reads the words printed inside the raster images of one PDF page (count-mark-label-ocr.ts) with two child programs, one
 * after the other: « crop » draws the page's images from their decoded pixels (pdf.js decodes every image of the page),
 * then « read » runs PP-OCRv5 Latin on onnxruntime's WebAssembly backend (one thread) over those crops, the models read
 * from disk and checked against their pinned size and sha256. Apart, neither adds its memory to the other's. Both are a
 * plain file run by Node (count-mark-label-ocr-child.mjs, traced for the deployed function in next.config.ts), so that no
 * bundler rewrites it.
 *
 * Each program is killed at its deadline, or as soon as its resident memory passes its budget (polled every 200 ms): the
 * heap flag bounds neither the WebAssembly memory nor the canvases nor the decoded pictures. It writes a line per crop or
 * image as it finishes one, so that a killed program leaves what it finished; the page is then not complete. One page is
 * read at a time in a server process: a page whose deadline passes while it waits for its turn reads nothing.
 */

/** The crops are drawn within this time, or half of a longer page's; the reading gets the rest. */
const CROP_TIMEOUT_MS = 15_000;
const LABEL_OCR_MODEL = OCR_MODELS["v5-latin"];
const LABEL_OCR_HEAP_MB = 1536;
/**
 * The resident memory each program may reach. The crops of a real plan of 10 images (5 of 4960 × 3507 px) peak at 1.57 GB,
 * as pdf.js decodes all of a page's images with its operator list; reading its 5 crops peaks at 0.84 GB.
 */
export const LABEL_OCR_CROP_MEMORY_BYTES = 2 * 1024 ** 3;
export const LABEL_OCR_READ_MEMORY_BYTES = 1.5 * 1024 ** 3;
const MEMORY_POLL_MS = 200;
/** The reading keeps this much of its time to answer, and starts no image with less than the second left. */
const CHILD_MARGIN_MS = 1_500;
const CHILD_IMAGE_MINIMUM_MS = 2_500;
const MAX_INPUT_BYTES = 64 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const MARKER = "__LABEL_OCR__";

const WordSchema = z.object({ text: z.string().max(500), confidence: z.number().finite(),
  box: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite(), height: z.number().finite() }) });
const Place = { x0: z.number().finite(), y0: z.number().finite(), x1: z.number().finite(), y1: z.number().finite(),
  pixels: z.number().int().positive(),
  scale: z.number().positive(), sourceDpi: z.number().positive() };
const LineSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("crop"), crop: z.object({ ...Place, png: z.string().max(32 * 1024 * 1024) }) }),
  z.object({ kind: z.literal("image"), image: z.object({ ...Place, letter: z.string().regex(/^[A-Z]$/).nullable(),
    words: z.array(WordSchema).max(20_000) }) }),
  z.object({ kind: z.literal("done"), complete: z.boolean() }),
  z.object({ kind: z.literal("error"), error: z.string() }),
]);
type Line = z.infer<typeof LineSchema>;

/**
 * What one page's images read: their words as text runs of the page, whether every image was read, and why not (for the
 * server log: a reason, never the plan's content); each image read as a schematic (its place in visible-page points, the
 * letter after its « TYPE: » word if one reads, count-mark-blocks.ts).
 */
export type PageImageWords = { texts: OcrText[]; complete: boolean; failure: string | null; schematics?: Schematic[] };

function runtime() {
  // Resolved through Node's own require, as the vector extraction does: bundlers rewrite static imports of node:module.
  const requireFromProject = process.getBuiltinModule("node:module").createRequire(join(process.cwd(), "package.json"));
  const modules = join(process.cwd(), "node_modules");
  const file = (path: string) => pathToFileURL(join(modules, path)).href;
  return {
    pdfUrl: pathToFileURL(requireFromProject.resolve(["pdfjs-dist", "legacy", "build", "pdf.mjs"].join("/"))).href,
    packageRoot: join(modules, "pdfjs-dist"),
    canvasPath: requireFromProject.resolve("@napi-rs/canvas"),
    // The Node entries the OCR's own imports resolve to, so that the child sets up the very modules the reader uses.
    ortUrl: file("onnxruntime-web/dist/ort.node.min.mjs"),
    ocvUrl: file("ppu-ocv/index.canvas-web.js"),
    ocrUrl: file("ppu-paddle-ocr/web/index.js"),
    // Only the locator bundles these models (next.config.ts). Tracing a
    // computed folder under public would copy every locale and template.
    modelRoot: join(/* turbopackIgnore: true */ process.cwd(), "public", LABEL_OCR_MODEL.directory),
    program: join(process.cwd(), "src/lib/takeoff/count-mark-label-ocr-child.mjs"),
  };
}

type ProgramEnd = { lines: Line[]; ended: "done" | "timeout" | "memory" | "failed"; detail: string | null };

/** The resident memory of a process, in bytes (ps, on macOS and Linux); null when it cannot be read. */
async function residentBytes(pid: number) {
  const { execFile } = await import("node:child_process");
  return new Promise<number | null>((resolve) => {
    execFile("ps", ["-o", "rss=", "-p", String(pid)], { timeout: 1_000 }, (error, stdout) => {
      const kilobytes = Number.parseInt(String(stdout).trim(), 10);
      resolve(error || !Number.isFinite(kilobytes) ? null : kilobytes * 1024);
    });
  });
}

/** Runs one mode of the child program, its input on stdin; ends with the lines it wrote, however it stopped. */
async function runProgram(mode: "crop" | "read", argument: object, stdin: Uint8Array, limits: { timeoutMs: number; memoryBytes: number }) {
  const { spawn } = await import("node:child_process");
  const { program, ...paths } = runtime();
  const child = spawn(process.execPath, [`--max-old-space-size=${LABEL_OCR_HEAP_MB}`, program,
    JSON.stringify({ ...paths, ...argument, mode, marker: MARKER })], {
    stdio: ["pipe", "pipe", "ignore"],
    cwd: process.cwd(),
    // The reader needs no key, token or server secret.
    env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "development" },
  });
  return new Promise<ProgramEnd>((resolve) => {
    const lines: Line[] = [];
    let pending = "";
    let size = 0;
    let settled = false;
    let polling = false;
    const finish = (ended: ProgramEnd["ended"], detail: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      child.kill("SIGKILL");
      resolve({ lines, ended, detail });
    };
    const timer = setTimeout(() => finish("timeout", `${mode}: deadline of ${limits.timeoutMs} ms`), limits.timeoutMs);
    const watch = setInterval(() => {
      if (polling || settled || !child.pid) return;
      polling = true;
      void residentBytes(child.pid).then((bytes) => {
        polling = false;
        if (bytes !== null && bytes > limits.memoryBytes) finish("memory", `${mode}: ${Math.round(bytes / 1024 ** 2)} MB resident`);
      });
    }, MEMORY_POLL_MS);
    const take = (text: string) => {
      if (!text.startsWith(MARKER)) return;
      try {
        const parsed = LineSchema.safeParse(JSON.parse(text.slice(MARKER.length)));
        if (parsed.success) lines.push(parsed.data);
      } catch {
        // A line cut by a kill is not a line.
      }
    };
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > MAX_OUTPUT_BYTES) {
        finish("failed", `${mode}: output over ${MAX_OUTPUT_BYTES} bytes`);
        return;
      }
      const parts = (pending + chunk.toString("utf8")).split("\n");
      pending = parts.pop() ?? "";
      for (const part of parts) take(part);
    });
    child.once("close", (code, signal) => {
      if (settled) return;
      take(pending);
      const last = lines.at(-1);
      if (last?.kind === "done") finish("done", null);
      else finish("failed", last?.kind === "error" ? `${mode}: ${last.error}` : `${mode}: stopped (${signal ?? code})`);
    });
    child.once("error", () => finish("failed", `${mode}: did not start`));
    child.stdin.on("error", () => undefined);
    child.stdin.end(Buffer.from(stdin));
  });
}

let busy = false;
const waiting: Array<() => void> = [];

/**
 * The turn of one page's OCR in this server process (one page at a time): resolves with the function that ends it, or
 * with null as soon as `deadline` (an instant of performance.now) passes while waiting, the waiter then out of the line.
 */
export function waitForOcrTurn(deadline: number): Promise<(() => void) | null> {
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else busy = false;
  };
  const own = () => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      release();
    };
  };
  if (!busy) {
    busy = true;
    return Promise.resolve(own());
  }
  return new Promise((resolve) => {
    const start = () => {
      clearTimeout(timer);
      resolve(own());
    };
    const timer = setTimeout(() => {
      const at = waiting.indexOf(start);
      if (at >= 0) waiting.splice(at, 1);
      resolve(null);
    }, Math.max(0, deadline - performance.now()));
    waiting.push(start);
  });
}

/**
 * Reads one page's (1-based) images within `timeoutMs` (the wait for another page included). Never throws: a program
 * stopped early leaves the images it finished, and the page is then not complete, with the reason.
 */
export async function readPageImageWords(bytes: Uint8Array, page: number,
  options: { timeoutMs?: number; memoryBytes?: { crop: number; read: number } } = {}): Promise<PageImageWords> {
  const memory = options.memoryBytes ?? { crop: LABEL_OCR_CROP_MEMORY_BYTES, read: LABEL_OCR_READ_MEMORY_BYTES };
  const timeoutMs = options.timeoutMs ?? LABEL_OCR_TIMEOUT_MS_PER_PAGE;
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_INPUT_BYTES) return { texts: [], complete: false, failure: "pdf size" };
  const deadline = performance.now() + timeoutMs;
  if (deadline - performance.now() < CHILD_IMAGE_MINIMUM_MS) return { texts: [], complete: false, failure: "no time left" };
  const done = await waitForOcrTurn(deadline - CHILD_IMAGE_MINIMUM_MS);
  if (!done) return { texts: [], complete: false, failure: "no time left after waiting for another page" };
  try {
    const left = () => deadline - performance.now();
    const cropped = await runProgram("crop", { page, dpi: OCR_RENDER_DPI, maxSidePx: OCR_RENDER_MAX_SIDE_PX,
      maxPixels: OCR_RENDER_MAX_PIXELS, maxImagePixels: OCR_MAX_IMAGE_PIXELS,
      limits: { minSidePt: OCR_IMAGE_MIN_SIDE_PT, maxPageShare: OCR_IMAGE_MAX_PAGE_SHARE, minSourceDpi: OCR_MIN_SOURCE_DPI,
        maxImages: OCR_PAGE_MAX_IMAGES, minVisibleShare: OCR_MIN_VISIBLE_SHARE } }, bytes,
    { timeoutMs: Math.max(1, Math.min(Math.max(CROP_TIMEOUT_MS, timeoutMs / 2), left())), memoryBytes: memory.crop });
    const crops = cropped.lines.flatMap((line) => (line.kind === "crop" ? [line.crop] : []));
    const cropEnd = cropped.lines.at(-1);
    const allCropped = cropped.ended === "done" && cropEnd?.kind === "done" && cropEnd.complete;
    const cropFailure = allCropped ? null : cropped.detail ?? "crop: image limit reached or image unavailable";
    if (!crops.length) return { texts: [], complete: allCropped, failure: cropFailure };
    const readFor = left();
    const input = new TextEncoder().encode(crops.map((crop) => JSON.stringify(crop)).join("\n") + "\n");
    const read = readFor < CHILD_IMAGE_MINIMUM_MS ? { lines: [] as Line[], ended: "timeout" as const, detail: "read: no time left" }
      : await runProgram("read", { budgetMs: Math.max(0, readFor - CHILD_MARGIN_MS), imageMinimumMs: CHILD_IMAGE_MINIMUM_MS,
        maxSidePx: OCR_RENDER_MAX_SIDE_PX, models: LABEL_OCR_MODEL.assets }, input,
      { timeoutMs: Math.max(1, readFor), memoryBytes: memory.read });
    const images = read.lines.flatMap((line) => (line.kind === "image" ? [line.image] : []));
    const finished = read.lines.find((line) => line.kind === "done");
    const complete = allCropped && read.ended === "done" && finished?.kind === "done" && finished.complete && images.length === crops.length;
    return { texts: ocrPageTexts(images), complete,
      schematics: images.map((image) => ({ box: { x0: image.x0, y0: image.y0, x1: image.x1, y1: image.y1 }, letter: image.letter,
        pixels: image.pixels })),
      failure: complete ? null : cropFailure ?? read.detail ?? "read: stopped before its last image" };
  } finally {
    done();
  }
}
