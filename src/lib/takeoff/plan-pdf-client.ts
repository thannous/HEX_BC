import type { PDFDocumentLoadingTask, PDFPageProxy, PDFWorker } from "pdfjs-dist";
import { drawingTitleKind } from "../affaires/drawing-evidence";
import { SegmentIndex } from "./vectors/geometry";
import { createGlyphIndexReader, type GlyphIndexReader } from "./vectors/glyph-index-reader";
import { holdsControl } from "./vectors/glyph-index-text";
import { deniedByViews, cartoucheScale, readPageScale, parseCote } from "./vectors/scale";

/** The reader of each opened plan's pages set in a font coded by glyph index (glyph-index-reader.ts). */
const glyphIndexReaders = new WeakMap<PDFDocumentLoadingTask, GlyphIndexReader>();

export type PlanPdfLocation = string | { url: string; bytes: number | null };

// One pair of canvases, never a global worker or a shared document. Large plans
// benefit from decoding in parallel. For small PDFs startup dominates the work.
export function createPlanPdfPair() {
  let worker: PDFWorker | null = null;
  let users = 0;
  return (pdfjs: typeof import("pdfjs-dist")) => {
    worker ??= new pdfjs.PDFWorker();
    users++;
    return {
      worker,
      release() {
        if (--users === 0) {
          const last = worker;
          worker = null;
          last?.destroy();
        }
      },
    };
  };
}

export async function openPlanPdf(url: string, renderText: "screen" | "outlines" = "screen"): Promise<PDFDocumentLoadingTask> {
  return (await openPlanPage(url, renderText)).pdf;
}

export async function openPlanPage(source: PlanPdfLocation, renderText: "screen" | "outlines",
  pair?: ReturnType<typeof createPlanPdfPair>) {
  const url = typeof source === "string" ? source : source.url;
  const bytes = typeof source === "string" ? null : source.bytes;
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();
  const root = new URL("/assets/pdfjs/", window.location.origin).href;
  const options = {
    // In a pixel comparison, LCD antialiasing can add coloured edges to black text.
    // Use PDF outlines (including the bundled standard fonts) at every zoom and rotation.
    useSystemFonts: renderText === "screen",
    disableFontFace: renderText === "outlines",
    cMapUrl: root + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: root + "standard_fonts/",
    wasmUrl: root + "wasm/",
    iccUrl: root + "iccs/",
  };
  const shared = renderText === "outlines" && bytes != null && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= 64 * 1024
    ? pair?.(pdfjs) : undefined;
  let task: PDFDocumentLoadingTask;
  try {
    task = pdfjs.getDocument({ url, ...options, worker: shared?.worker });
  } catch (error) {
    // Invalid input may throw before PDF.js starts listening to worker.promise.
    // Destroying a still-starting worker can then reject it after we return.
    void shared?.worker.promise.catch(() => undefined);
    shared?.release();
    throw error;
  }
  // Opened only for a page whose texts hold glyph indices, on the bytes the viewer read (no second download, no expired
  // link), with the font files kept and stopping at errors as the server does.
  const openAnnex = () => {
    const annex = task.promise
      .then((document) => document.getData())
      .then((data) => pdfjs.getDocument({ data, ...options, fontExtraProperties: true, stopAtErrors: true }));
    return {
      promise: annex.then((opened) => opened.promise),
      destroy: () => annex.then((opened) => opened.destroy(), () => undefined),
    };
  };
  glyphIndexReaders.set(task, createGlyphIndexReader(pdfjs, openAnnex, () => task.destroyed));
  // Passing a PDFWorker to getDocument leaves its lifetime to the caller.
  // Wait for this document's transport to close before releasing its worker.
  let closing: Promise<void> | undefined;
  return {
    pdf: task,
    destroy: () => closing ??= task.destroy().finally(() => shared?.release()),
  };
}

/**
 * The text layer of a plan page as the vector reader sees it: each piece of text pdf.js gives, its baseline start in
 * the page shown (scale 1, rotation applied, top-left origin), its width, its glyphs' height and its angle. A scan has
 * none. Texts set in a font embedded without its character table are given back their characters when the font
 * proves them, as the server's vector reading does (glyph-index-text.ts); `source` is the task openPlanPdf opened.
 */
export async function readPlanTexts(page: PDFPageProxy, source?: PDFDocumentLoadingTask) {
  const viewport = page.getViewport({ scale: 1 }),
    content = await page.getTextContent();
  const items = content.items.flatMap((item) => ("str" in item ? [item] : []));
  const shown = items.map((item) => item.str);
  const reader = source && glyphIndexReaders.get(source);
  const decoded =
    source && reader && shown.some(holdsControl) && (await isPageOf(source, page))
      ? await reader.read(page.pageNumber, shown)
      : null;
  const texts = items.map((item, index) => {
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const [a, b, c, d] = viewport.transform,
      [xx, xy, yx, yy] = item.transform;
    return {
      str: decoded?.[index] ?? item.str,
      x,
      y,
      width: item.width * page.userUnit,
      height: Math.hypot(a * yx + c * yy, b * yx + d * yy),
      angle: Math.atan2(b * xx + d * xy, a * xx + c * xy),
    };
  });
  return { texts, width: viewport.width, height: viewport.height };
}

/** Whether the page is the task's own (pdf.js gives the page it already loaded): another document's is left as read. */
async function isPageOf(source: PDFDocumentLoadingTask, page: PDFPageProxy) {
  if (source.destroyed) return false;
  try {
    return (await (await source.promise).getPage(page.pageNumber)) === page;
  } catch {
    return false;
  }
}

const originals = new WeakMap<PDFDocumentLoadingTask, Promise<Uint8Array>>();
async function inspectedViews(source: PDFDocumentLoadingTask, page: number) {
  let bytes = originals.get(source);
  if (!bytes) {
    bytes = source.promise.then(document => document.getData());
    originals.set(source, bytes);
  }
  const { imageViewScales } = await import("./vectors/cad-page");
  return imageViewScales(await bytes, page);
}

export async function inspectPlanPage(page: PDFPageProxy, source: PDFDocumentLoadingTask) {
  const { texts, ...viewport } = await readPlanTexts(page, source);
  const scale = readPageScale({
    texts,
    index: new SegmentIndex([], viewport.width),
    width: viewport.width,
    height: viewport.height,
  });
  const multiple = cartoucheScale(texts).multipleScales;
  const candidates = scale.candidates ?? [];
  const views = candidates.length ? await inspectedViews(source, page.pageNumber).catch(() => []) : undefined;
  const denied = !multiple && candidates.length === 1 && deniedByViews(candidates[0], views);
  // A text-only preview cannot verify dimension lines. Leave a numerical drawing to the estimator or the vector reader.
  const needsDimensions = texts.some((t) => parseCote(t.str) !== null);
  const words = texts.map((item) => item.str).join(" ");
  const written = /\b(?:CCTP|CCAP|DPGF|BPU|cahier des clauses|règlement de consultation)\b/i.test(words);
  const drawing =
    scale.candidates?.length ||
    /\b(?:plan de niveau|plan de masse|coupe [A-Z]-[A-Z]|cartouche|plan architectural)\b/i.test(words);
  const kind = written === Boolean(drawing) ? "inconnu" : written ? "écrit" : "plan";
  return {
    denominator:
      !denied && !multiple && !needsDimensions && (scale.status === "verified" || scale.status === "format")
        ? scale.denominator
        : null,
    viewKind: drawingTitleKind(texts.map(item => item.str)),
    candidates: denied ? [] : candidates,
    denied,
    multiple,
    kind,
    width: viewport.width,
    height: viewport.height,
    words,
  };
}
