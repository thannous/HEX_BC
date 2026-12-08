import "server-only";

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

import { OCR_MODEL_ASSETS, OCR_MODEL_DIRECTORY } from "@/lib/imports/pdf-zone-reader-ocr-models";
import {
  OCR_IMAGE_MAX_PAGE_SHARE, OCR_IMAGE_MIN_SIDE_PT, OCR_MIN_SOURCE_DPI, OCR_PAGE_MAX_IMAGES, OCR_RENDER_DPI, OCR_RENDER_MAX_SIDE_PX,
  ocrPageTexts, type OcrText,
} from "./count-mark-label-ocr";
import type { Schematic } from "./count-mark-blocks";

/**
 * Reads the words printed inside the raster images of one PDF page (count-mark-label-ocr.ts), in a child process killed at
 * its deadline, as the vector extraction is. The child is a plain file run by Node (count-mark-label-ocr-child.mjs, traced
 * for the deployed functions in next.config.ts), so that no bundler rewrites it: PP-OCRv5 Latin on onnxruntime's WebAssembly backend (one thread), the models
 * read from disk and checked against their pinned size and sha256, each image's place on the page rendered by pdf.js on
 * @napi-rs/canvas and read whole. The child stops starting an image when its own budget runs out and says so: what it
 * read is kept, and the page is then not complete.
 */

export const LABEL_OCR_TIMEOUT_MS_PER_PAGE = 30_000;
/** The child's JavaScript heap; the WebAssembly memory and the canvases come on top (about 2.5 GB at most measured). */
const LABEL_OCR_HEAP_MB = 1536;
/** The child keeps this much of its time to answer, and starts no image with less than the second left. */
const CHILD_MARGIN_MS = 1_500;
const CHILD_IMAGE_MINIMUM_MS = 2_500;
const MAX_INPUT_BYTES = 64 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const MARKER = "__LABEL_OCR__";


const WordSchema = z.object({ text: z.string().max(500), confidence: z.number().finite(),
  box: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite(), height: z.number().finite() }) });
const OutputSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), complete: z.boolean(), images: z.array(z.object({ x0: z.number().finite(), y0: z.number().finite(),
    x1: z.number().finite(), y1: z.number().finite(), letter: z.string().regex(/^[A-Z]$/).nullable(),
    scale: z.number().positive(), sourceDpi: z.number().positive(), words: z.array(WordSchema).max(20_000) })).max(OCR_PAGE_MAX_IMAGES) }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

/**
 * What one page's images read: their words as text runs of the page, whether every image was read, and each image read
 * as a schematic (its place in visible-page points, the letter after its « TYPE: » word if one reads, count-mark-blocks.ts).
 */
export type PageImageWords = { texts: OcrText[]; complete: boolean; schematics?: Schematic[] };

export class LabelOcrError extends Error {
  constructor(readonly reason: "timeout" | "failed" | "too_large", message: string) {
    super(message);
    this.name = "LabelOcrError";
  }
}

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
    modelRoot: join(process.cwd(), "public", OCR_MODEL_DIRECTORY),
    program: join(process.cwd(), "src/lib/takeoff/count-mark-label-ocr-child.mjs"),
  };
}

/** Reads one page's (1-based) images; throws LabelOcrError, never a partial answer of a killed child. */
export async function readPageImageWords(bytes: Uint8Array, page: number, options: { timeoutMs?: number } = {}): Promise<PageImageWords> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_INPUT_BYTES) throw new LabelOcrError("too_large", "PDF vide ou trop lourd pour la lecture des images.");
  const timeoutMs = Math.min(options.timeoutMs ?? LABEL_OCR_TIMEOUT_MS_PER_PAGE, LABEL_OCR_TIMEOUT_MS_PER_PAGE);
  const { spawn } = await import("node:child_process");
  const { program, ...paths } = runtime();
  const child = spawn(process.execPath, [
    `--max-old-space-size=${LABEL_OCR_HEAP_MB}`, program,
    JSON.stringify({ ...paths, marker: MARKER, page, budgetMs: Math.max(0, timeoutMs - CHILD_MARGIN_MS), imageMinimumMs: CHILD_IMAGE_MINIMUM_MS,
      dpi: OCR_RENDER_DPI, maxSidePx: OCR_RENDER_MAX_SIDE_PX, models: OCR_MODEL_ASSETS,
      limits: { minSidePt: OCR_IMAGE_MIN_SIDE_PT, maxPageShare: OCR_IMAGE_MAX_PAGE_SHARE, minSourceDpi: OCR_MIN_SOURCE_DPI,
        maxImages: OCR_PAGE_MAX_IMAGES } }),
  ], {
    stdio: ["pipe", "pipe", "ignore"],
    cwd: process.cwd(),
    // The reader needs no key, token or server secret.
    env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "development" },
  });
  return new Promise<PageImageWords>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (outcome: { value: PageImageWords } | { error: LabelOcrError }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      if ("value" in outcome) resolve(outcome.value);
      else reject(outcome.error);
    };
    const timer = setTimeout(() => finish({ error: new LabelOcrError("timeout", `Lecture des images de la page ${page} interrompue.`) }), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > MAX_OUTPUT_BYTES) {
        finish({ error: new LabelOcrError("too_large", `La page ${page} dépasse le volume de mots lu dans ses images.`) });
        return;
      }
      chunks.push(chunk);
    });
    child.once("close", () => {
      if (settled) return;
      const line = Buffer.concat(chunks).toString("utf8").split("\n").find((entry) => entry.startsWith(MARKER));
      const parsed = line ? OutputSchema.safeParse((() => {
        try {
          return JSON.parse(line.slice(MARKER.length));
        } catch {
          return null;
        }
      })()) : null;
      if (!parsed?.success) {
        finish({ error: new LabelOcrError("failed", `La lecture des images de la page ${page} s’est arrêtée sans résultat.`) });
        return;
      }
      if (!parsed.data.ok) {
        finish({ error: new LabelOcrError("failed", `Lecture des images impossible (page ${page}) : ${parsed.data.error}`) });
        return;
      }
      finish({ value: { texts: ocrPageTexts(parsed.data.images), complete: parsed.data.complete,
        schematics: parsed.data.images.map((image) => ({ box: { x0: image.x0, y0: image.y0, x1: image.x1, y1: image.y1 }, letter: image.letter })) } });
    });
    child.once("error", () => finish({ error: new LabelOcrError("failed", "Le processus de lecture des images n’a pas démarré.") }));
    child.stdin.on("error", () => undefined);
    child.stdin.end(Buffer.from(bytes));
  });
}
