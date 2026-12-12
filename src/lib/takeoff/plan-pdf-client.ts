import type { PDFDocumentLoadingTask, PDFPageProxy } from "pdfjs-dist";
import { SegmentIndex } from "./vectors/geometry";
import { createGlyphIndexReader, type GlyphIndexReader } from "./vectors/glyph-index-reader";
import { holdsControl } from "./vectors/glyph-index-text";
import { cartoucheScale, readPageScale, parseCote } from "./vectors/scale";

/** The reader of each opened plan's pages set in a font coded by glyph index (glyph-index-reader.ts). */
const glyphIndexReaders = new WeakMap<PDFDocumentLoadingTask, GlyphIndexReader>();

export async function openPlanPdf(url: string, renderText: "screen" | "outlines" = "screen"): Promise<PDFDocumentLoadingTask> {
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
  const task = pdfjs.getDocument({ url, ...options });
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
  return task;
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

export async function inspectPlanPage(page: PDFPageProxy, source: PDFDocumentLoadingTask) {
  const { texts, ...viewport } = await readPlanTexts(page, source);
  const scale = readPageScale({
    texts,
    index: new SegmentIndex([], viewport.width),
    width: viewport.width,
    height: viewport.height,
  });
  const multiple = cartoucheScale(texts).multipleScales;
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
      !multiple && !needsDimensions && (scale.status === "verified" || scale.status === "format")
        ? scale.denominator
        : null,
    candidates: scale.candidates ?? [],
    multiple,
    kind,
    width: viewport.width,
    height: viewport.height,
    words,
  };
}
