import "server-only";

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DESIGN_TOKENS } from "../design-tokens.ts";

/**
 * Shared server-side PDF page reader: text (`getTextContent`) and a JPEG
 * thumbnail per page, rendered with PDF.js and the optional `@napi-rs/canvas`.
 *
 * Callers: intake classification (first pages), takeoff page triage (every
 * page), the takeoff bench, and the legend extract of the vector groups'
 * Decisions calls (a page-space `crop`, enlarged up to `maxScale`), and the object reading's zones (`crops`: several
 * PNG pictures of one page, masked, framed and numbered before they leave the process). Parsing and rasterization run in a separate Node
 * process that is killed at the deadline, even during native decoding. The V8
 * heap limit does not bound native buffers; input size, page count, text,
 * bitmap size and stdout have their own bounds. No file is written to disk and
 * the child receives no secret (only PATH and NODE_ENV).
 *
 * The function never throws: a corrupt PDF, a missing canvas module or the
 * deadline yield `status` `partial`/`failed`, issues, and `image: null`.
 *
 * Text comes from a reading that stops at the first content error
 * (`stopAtErrors`). Pictures come from a second reading of the same bytes,
 * opened at the first render, that does not stop: under `stopAtErrors` an
 * embedded image above `maxEmbeddedImagePixels` throws, and PDF.js resolves the
 * render with the operators read before it, so the text and strokes painted
 * after the image were missing without any error (TI-715). pdfjs-dist 6.5.438
 * reports through `console.warn` what that reading leaves out; re-read these
 * messages on a pdfjs upgrade:
 * - left out of the picture, counted in `droppedImages`: an image above the
 *   bound, never decoded ("Image exceeded maximum allowed size and was
 *   removed."), and an image PDF.js cannot decode ("Unable to decode image",
 *   also skipped under `stopAtErrors`);
 * - the errors `stopAtErrors` throws while building the drawing (inline image,
 *   pattern, colour space, shading, XObject, ExtGState, marked content, glyph
 *   path, content sub-stream): the picture fails closed, `render_failed`, where
 *   the first reading resolved a partial one. The first such warning cancels
 *   the render. An annotation's appearance warns them too, though
 *   `stopAtErrors` drops only that annotation: a page with annotations is
 *   drawn again without them, and fails only if that render fails too; when
 *   that render lacks no image, the strict reading draws the page with its
 *   annotations, dropping the broken one as it always did;
 * - any other warning is one `stopAtErrors` also only warns about (a font file
 *   that cannot be read, an operator or annotation PDF.js ignores).
 * After a failed render the drawing reading is reopened, so that work it may
 * still run does not count against the next render.
 */

export type PdfPageImage = {
  mimeType: "image/jpeg";
  /** Raw base64, without data URL prefix. */
  data: string;
  width: number;
  height: number;
  bytes: number;
  /**
   * Almost no ink (under 0.05 % of sampled pixels darker than near-white): an
   * empty page, or a page whose only content is an image the render left out
   * (a scan above `maxEmbeddedImagePixels`, see `droppedImages`). Callers
   * relying on the picture must treat it as missing.
   */
  blank: boolean;
};

export type PdfPageImageIssue = "canvas_unavailable" | "too_large" | "render_failed" | "not_requested";

type PageBox = { x0: number; y0: number; x1: number; y1: number };

/**
 * What is drawn over a crop, in page space. `lines` and the box of a label are in points, a stroke's width in pixels. A label is
 * tied to the point it names; its text fills its box.
 */
export type PdfCropOverlay = {
  strokes: Array<{ color: string; widthPx: number; lines: Array<{ x0: number; y0: number; x1: number; y1: number }> }>;
  labels: Array<{ text: string; color: string; box: PageBox; to: { x: number; y: number } }>;
};

/** One picture of the `crops` mode. Boxes are in page space (points after /Rotate and UserUnit, origin top left, y down). */
export type PdfPageCrop = {
  /** What the picture shows. It may pass the page's edges: white there, whatever the page draws outside its own box. */
  box: PageBox;
  /** Pixels per point. */
  scale: number;
  /** Outlined in pink, the line outside the box so that it covers nothing of it. */
  frame: PageBox;
  /** Veil what surrounds the frame in light grey, and print this code in the margin above it: a zone, not an example. */
  code?: string;
  /** Parts of the page whose pixels that are not pure white are counted one by one (`partsInk`). */
  parts?: PageBox[];
  /** The picture is then twice as high: above, the page greyed under these strokes and labels, below, the page as it is without them. */
  overlay?: PdfCropOverlay;
};

export type PdfCropImage = {
  mimeType: "image/png";
  /** Raw base64, without data URL prefix. */
  data: string;
  width: number;
  height: number;
  bytes: number;
  /** Pixels of the frame that are not paper, counted after the masks and before the veil, the outline and the code. */
  inkPixels: number;
  /**
   * The pixels of each of the crop's `parts` that are not pure white, counted after the masks. A line of any width is
   * drawn at least one pixel wide; a filled shape much thinner than a pixel only tints it.
   */
  partsInk?: number[];
};

export type PdfRenderedPage = {
  page: number;
  text: string;
  textTruncated: boolean;
  /** Independent text excerpt from the requested region, in PDF reading order. */
  regionText?: string;
  /** Optional second spatial excerpt, independent of the primary region and page text budgets. */
  alternateRegionText?: string;
  /** The items of `textItems`'s region, in PDF reading order, when requested. */
  textItems?: PdfTextItems;
  image: PdfPageImage | null;
  imageIssue: PdfPageImageIssue | null;
  /** The pictures of the `crops` mode, in the order asked; null where one could not be drawn (`imageIssue` says why). */
  crops?: Array<PdfCropImage | null>;
  /**
   * Embedded images the picture lacks: above `maxEmbeddedImagePixels` (never
   * decoded) or undecodable. What the page paints around them is drawn; a
   * caller relying on the picture knows a raster (a scan, a background) is
   * missing from it. 0 without a picture. Counted per paint from PDF.js's
   * warnings: an undecodable image shared by several pages is reported on the
   * first only. With `crops`, the images the page lacks, wherever they are: PDF.js does not say where.
   */
  droppedImages: number;
  renderMs: number;
  /** The page itself could not be read (`truncate` mode only; `fail` aborts the document). */
  failed: boolean;
};

/**
 * A text item of the `textItems` region, in displayed page points (after /Rotate and CropBox, origin top left, y
 * down): (x, y) is the start of its baseline. `width` (advance along x) and `height` (font size) are 0 when the item
 * does not run left to right on the displayed page (`leftToRight` false). `eol` is PDF.js's end of line.
 */
export type PdfTextItem = { str: string; eol: boolean; x: number; y: number; width: number; height: number; leftToRight: boolean };
/**
 * `truncated`: the region held more than `maxChars` characters (the items stop before the first that would pass it), or
 * the page more than `maxTextItemsPerPage` items (the region's items past that bound are missing).
 * `pageWidth` and `pageHeight`: the displayed page, in points.
 */
export type PdfTextItems = { items: PdfTextItem[]; truncated: boolean; pageWidth: number; pageHeight: number };

export type PdfRenderResult = {
  status: "complete" | "partial" | "failed";
  pageCount: number | null;
  pages: PdfRenderedPage[];
  /** Requested pages beyond the document. */
  missingPages: number[];
  timedOut: boolean;
  canvasAvailable: boolean;
  durationMs: number;
};

export type PdfRenderImageOptions =
  | {
      /** Render a thumbnail right after the text of every requested page. */
      mode: "each";
      maxEdgePx?: number;
      /** Tried in order until the JPEG fits `maxBytes`; otherwise `too_large`. */
      jpegQualities?: number[];
      maxBytes?: number;
      /**
       * Render only this box, in page space (the viewport at scale 1: points after /Rotate and UserUnit, origin
       * top left, y down, as the vector extraction reads it), clamped to the page.
       */
      crop?: { x0: number; y0: number; x1: number; y1: number } | null;
      /** Largest scale of a crop (a small box is enlarged up to it, within maxEdgePx); a whole page is never enlarged. */
      maxScale?: number;
      /** Restrict to retained frames, intersect with the union of inclusions, then erase exclusions before encoding.
       * Points refer to the displayed page, after rotation, normalized from the top left. */
      mask?: { mode: "include" | "exclude" | "frame"; outline: { x: number; y: number }[] }[];
    }
  | {
      /** After the text pass, render `page` only if the trimmed text is shorter. */
      mode: "if_text_below";
      minTextChars: number;
      page: number;
      maxEdgePx?: number;
      jpegQualities?: number[];
      maxBytes?: number;
    }
  | {
      /** Several PNG pictures of the one page asked, drawn from a single reading of it; its text is not read. */
      mode: "crops";
      /** At most PDF_CROP_LIMITS.count, none wider or taller than PDF_CROP_LIMITS.edgePx. */
      crops: PdfPageCrop[];
      /** Boxes painted white in every picture, before anything else is done with it. */
      masks?: PageBox[];
      maxBytes?: number;
      /** Each picture has its own `scale`. */
      maxEdgePx?: undefined;
    };

type TextRegion = { x0: number; y0: number; x1: number; y1: number; maxChars: number };

export type PdfRenderOptions = {
  /** 1-based page numbers, read in this order. */
  pages: number[];
  maxTextCharsPerPage?: number;
  /** Stop reading further pages once the cumulated text reaches it (sampling). */
  maxTotalTextChars?: number | null;
  /** `fail` aborts the document (historical intake bound); `truncate` keeps the first items. */
  textItemOverflow?: "fail" | "truncate";
  maxTextItemsPerPage?: number;
  /** Collect a second excerpt by text origin in normalized display coordinates (top left = 0,0). */
  textRegion?: TextRegion;
  alternateTextRegion?: TextRegion;
  /**
   * List the items whose origin lies in this region (normalized display coordinates) with their place on the
   * displayed page (`textItems`). `minWidthPt` and `minHeightPt` grow the region toward the top left until it spans
   * that many points of the displayed page, so that a box of a given physical size is read whatever the sheet format;
   * the growth never goes past half the page's width or height.
   */
  textItems?: { x0: number; y0: number; x1: number; y1: number; maxChars: number; minWidthPt?: number; minHeightPt?: number };
  image?: PdfRenderImageOptions | null;
  limits?: Partial<PdfRenderLimits>;
  /** Stop as soon as the document reports more pages (`status: "failed"`, `pageCount` set). */
  maxDocumentPages?: number;
  /** Kills the reading when it aborts, as at its deadline (`timedOut`, the pages read so far kept). */
  signal?: AbortSignal;
};

export type PdfRenderLimits = {
  maxInputBytes: number;
  maxPages: number;
  timeoutMs: number;
  maxHeapMb: number;
  /** PDF.js `maxImageSize`, in pixels, for embedded images. */
  maxEmbeddedImagePixels: number;
};

/** Historical intake bounds (first two pages, text first, one thumbnail at most). */
export const PDF_RENDER_DEFAULT_LIMITS: PdfRenderLimits = {
  maxInputBytes: 50 * 1024 * 1024,
  maxPages: 2000,
  timeoutMs: 15_000,
  maxHeapMb: 192,
  maxEmbeddedImagePixels: 8_000_000,
};

export const PDF_THUMBNAIL_DEFAULTS = { maxEdgePx: 1200, jpegQualities: [75], maxBytes: 1_500_000 } as const;
/** The `crops` mode: pictures per process, their longest side, the bytes of one PNG. */
export const PDF_CROP_LIMITS = { count: 8, edgePx: 3200, maxBytes: 16_000_000 } as const;
/** How a crop is marked: the veil of its margin, its outline, its code. The colours the reading was tried with. */
const CROP_STYLE = { veil: "rgba(205, 210, 220, 0.62)", outline: "rgb(255, 0, 200)", outlinePx: 3, ink: 250 } as const;
/** The veil of the page under an overlay: its lines stay readable, behind the strokes drawn over them. */
const OVERLAY_STYLE = { grey: "rgb(128, 128, 128)", veil: "rgba(255, 255, 255, 0.45)" } as const;
export const PDF_TEXT_DEFAULTS = { maxTextCharsPerPage: 12_000, maxTextItemsPerPage: 20_000 } as const;
/** The characters read of one text item of a page: a longer item is cut there, without the page's text being marked truncated. */
export const PDF_TEXT_ITEM_MAX_CHARS = 2_000;

const MARK = "__PDF_PAGE_RENDER__";
// Base64 thumbnail (≤ 4/3 × maxBytes) + bounded text, JSON-escaped, per line.
const LINE_OVERHEAD_BYTES = 256 * 1024;

/**
 * What a drawing reading (`stopAtErrors: false`) warns, as pdfjs-dist 6.5.438 words it (module comment): the images it
 * leaves out, and the content errors that fail its picture closed. Shared with the vector groups' images
 * (group-evidence-render-server.ts, TI-704).
 */
export const PDF_DRAWING_WARNINGS = {
  leftOut: ["Image exceeded maximum allowed size and was removed.", 'Unable to decode image "'].map((text) => `Warning: ${text}`),
  contentErrors: ["Unable to decode inline image: ", "handleTilingType - ignoring pattern: ", "ensureStateFont: ",
    "_handleColorSpace - ignoring ColorSpace: ", "parseShading - ignoring shading: ", "getOperatorList - ignoring XObject: ",
    "getOperatorList - ignoring Shading: ", "getOperatorList - ignoring ExtGState: ", "getOperatorList - ignoring beginMarkedContentProps: ",
    "getOperatorList - ignoring errors during ", "buildFontPaths - ignoring ", "getContentStream - ignoring sub-stream "].map((text) => `Warning: ${text}`),
} as const;

const CHILD_SCRIPT = String.raw`
const input = JSON.parse(process.argv[1]);
const received = require("node:fs").readFileSync(0);
// The overlays follow the PDF: a dense one is longer than an argument may be.
const bytes = received.subarray(0, received.length - input.overlayBytes);
if (input.overlayBytes) JSON.parse(received.subarray(bytes.length).toString()).forEach((overlay, index) => { input.image.crops[index].overlay = overlay; });
const MARK = ${JSON.stringify(MARK)};
const send = message => process.stdout.write(MARK + JSON.stringify(message) + "\n");
// What the drawing reading leaves out, as pdfjs-dist 6.5.438 warns it (module comment of page-render-server.ts).
const LEFT_OUT = ${JSON.stringify(PDF_DRAWING_WARNINGS.leftOut)};
const CONTENT_ERRORS = ${JSON.stringify(PDF_DRAWING_WARNINGS.contentErrors)};
// The render being drawn; only counts are kept, so a page cannot grow the heap with warnings.
let drawing = null;
// pdfjs.AnnotationMode, once pdfjs is loaded.
let AnnotationMode = null;
console.warn = (...args) => {
  const seen = drawing;
  if (!seen) return;
  const message = args.map(String).join(" ");
  if (LEFT_OUT.some(prefix => message.startsWith(prefix))) seen.dropped++;
  else if (!seen.failed && CONTENT_ERRORS.some(prefix => message.startsWith(prefix))) {
    seen.failed = true;
    // Its picture is discarded: stop drawing it, outside PDF.js's own call but before its next step (PDF.js and its
    // in-process worker advance by microtasks, so a setImmediate would wait for the whole page). The worker itself
    // stops when the reading is reset.
    queueMicrotask(() => { if (!seen.done && seen.task) seen.task.cancel(); });
  }
};
// One render of the drawing reading: { canvas, dropped } or { failed, annotated } on a content error.
// options.placed (one picture of the crops mode) is placed as asked, past the page's edges too, and the page stays
// open so that the next crop reuses its operators.
async function draw(graphics, pdf, number, options, annotationMode) {
  const seen = { dropped: 0, failed: false, done: false, task: null };
  let page = null;
  try {
    drawing = seen;
    page = await pdf.getPage(number);
    const original = page.getViewport({ scale: 1 });
    let viewport, width, height;
    const mask = options.mask;
    const included = mask?.filter(area => area.mode === "include") ?? [];
    const frames = mask?.filter(area => area.mode === "frame") ?? [];
    const points = (included.length ? included : frames).flatMap(area => area.outline);
    const crop = mask ? {
      x0: points.length ? Math.min(...points.map(p => p.x)) * original.width : 0,
      y0: points.length ? Math.min(...points.map(p => p.y)) * original.height : 0,
      x1: points.length ? Math.max(...points.map(p => p.x)) * original.width : original.width,
      y1: points.length ? Math.max(...points.map(p => p.y)) * original.height : original.height,
    } : options.crop ? {
      x0: Math.max(0, Math.min(original.width, options.crop.x0)), y0: Math.max(0, Math.min(original.height, options.crop.y0)),
      x1: Math.max(0, Math.min(original.width, options.crop.x1)), y1: Math.max(0, Math.min(original.height, options.crop.y1)),
    } : null;
    if (options.placed) {
      const { box, scale } = options.placed;
      viewport = page.getViewport({ scale, offsetX: -box.x0 * scale, offsetY: -box.y0 * scale });
      width = Math.round((box.x1 - box.x0) * scale);
      height = Math.round((box.y1 - box.y0) * scale);
    } else if (crop && crop.x1 - crop.x0 > 0 && crop.y1 - crop.y0 > 0) {
      // The viewport's offset moves the crop's top left corner (page space, after /Rotate) to the canvas origin.
      const scale = Math.min(options.maxScale || 1, options.maxEdgePx / Math.max(crop.x1 - crop.x0, crop.y1 - crop.y0));
      viewport = page.getViewport({ scale, offsetX: -crop.x0 * scale, offsetY: -crop.y0 * scale });
      width = Math.round((crop.x1 - crop.x0) * scale);
      height = Math.round((crop.y1 - crop.y0) * scale);
    } else {
      viewport = page.getViewport({ scale: Math.min(1, options.maxEdgePx / Math.max(original.width, original.height)) });
      width = Math.ceil(viewport.width);
      height = Math.ceil(viewport.height);
    }
    const canvas = graphics.createCanvas(Math.max(1, width), Math.max(1, height));
    seen.task = page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport, annotationMode });
    try { await seen.task.promise; } catch (error) { if (!seen.failed) throw error; }
    seen.done = true;
    drawing = null;
    if (!seen.failed && mask) {
      // A fresh opaque surface has no text layer, hidden vectors or PDF annotations outside the mask.
      const masked = graphics.createCanvas(canvas.width, canvas.height);
      const ctx = masked.getContext("2d");
      ctx.fillStyle = ${JSON.stringify(DESIGN_TOKENS.paper)};
      ctx.fillRect(0, 0, masked.width, masked.height);
      const path = area => {
        for (const [i, p] of area.outline.entries()) {
          const x = p.x * viewport.width + viewport.offsetX;
          const y = p.y * viewport.height + viewport.offsetY;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
      };
      // Reviewed frames are disjoint rectangles. A manual outline can narrow them, never extend them.
      if (frames.length) {
        ctx.beginPath();
        for (const frame of frames) path(frame);
        ctx.clip();
      }
      if (!included.length) ctx.drawImage(canvas, 0, 0);
      // Each polygon contributes separately, irrespective of winding or overlaps.
      for (const area of included) {
        ctx.save();
        ctx.beginPath();
        path(area);
        ctx.clip();
        ctx.drawImage(canvas, 0, 0);
        ctx.restore();
      }
      for (const area of mask) if (area.mode === "exclude") {
        ctx.beginPath();
        path(area);
        ctx.fill();
      }
      return { canvas: masked, dropped: seen.dropped };
    }
    if (!seen.failed) return { canvas, dropped: seen.dropped, page: { width: original.width, height: original.height } };
    return { failed: true, annotated: annotationMode !== AnnotationMode.DISABLE && (await page.getAnnotations()).length > 0 };
  } finally { seen.done = true; drawing = null; if (page && (seen.failed || !options.placed)) page.cleanup(); }
}
// The page drawn as completely as PDF.js can, or null when its content is broken.
async function drawWhole(graphics, strictReading, drawingReading, number, options) {
  let drawn = await draw(graphics, await drawingReading.open(), number, options, AnnotationMode.ENABLE);
  if (!drawn.failed) return drawn;
  // Its work may still be running: a new reading keeps it away from the next render.
  await drawingReading.reset();
  // Under stopAtErrors PDF.js drops an annotation whose appearance fails and draws the page: the page is drawn
  // without its annotations, and fails only if that fails too.
  if (drawn.annotated) {
    drawn = await draw(graphics, await drawingReading.open(), number, options, AnnotationMode.DISABLE);
    // With nothing left out of it, the strict reading draws the page whole and drops only the broken annotation, as it
    // always did; a picture that lacks an image keeps no annotation, and droppedImages already marks it incomplete.
    if (!drawn.failed && drawn.dropped === 0) {
      const annotated = await draw(graphics, strictReading, number, options, AnnotationMode.ENABLE).catch(() => null);
      if (annotated && !annotated.failed) drawn = annotated;
    }
  }
  if (!drawn.failed) return drawn;
  await drawingReading.reset();
  return null;
}
async function renderImage(graphics, strictReading, drawingReading, number, options) {
  if (!graphics) return { issue: "canvas_unavailable" };
  try {
    const drawn = await drawWhole(graphics, strictReading, drawingReading, number, options);
    if (!drawn) return { issue: "render_failed" };
    const { canvas, dropped } = drawn;
    // An empty sheet (nothing drawn, or only an image left out) is flagged.
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let sampled = 0, ink = 0;
    for (let index = 0; index < pixels.length; index += 16) {
      sampled++;
      if (pixels[index] < 235 || pixels[index + 1] < 235 || pixels[index + 2] < 235) ink++;
    }
    const blank = sampled === 0 || ink / sampled < 0.0005;
    for (const quality of options.jpegQualities) {
      const jpeg = canvas.encodeSync("jpeg", quality);
      if (jpeg.length <= options.maxBytes) return { image: { mimeType: "image/jpeg", data: jpeg.toString("base64"), width: canvas.width, height: canvas.height, bytes: jpeg.length, blank }, droppedImages: dropped };
    }
    return { issue: "too_large" };
  } catch {
    await drawingReading.reset();
    return { issue: "render_failed" };
  }
}
// PDF.js's own font, so that a code is printed on a machine without fonts too.
function printedFont(graphics) {
  const family = "MergeOneCode";
  if (!graphics.GlobalFonts.has(family) && !graphics.GlobalFonts.registerFromPath(input.packageRoot + "/standard_fonts/LiberationSans-Bold.ttf", family)) throw new Error("code font");
  return family;
}
// One picture of the crops mode: the page, then what must not leave painted white, then the marks around the frame.
function finishCrop(graphics, canvas, page, crop, options) {
  const ctx = canvas.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  const place = box => ({ x0: (box.x0 - crop.box.x0) * crop.scale, y0: (box.y0 - crop.box.y0) * crop.scale,
    x1: (box.x1 - crop.box.x0) * crop.scale, y1: (box.y1 - crop.box.y0) * crop.scale });
  // Everything but the hole; the four bands never overlap, so a veil has one density.
  const around = hole => {
    const x0 = Math.max(0, Math.min(canvas.width, hole.x0)), x1 = Math.max(x0, Math.min(canvas.width, hole.x1));
    const y0 = Math.max(0, Math.min(canvas.height, hole.y0)), y1 = Math.max(y0, Math.min(canvas.height, hole.y1));
    ctx.fillRect(0, 0, canvas.width, y0);
    ctx.fillRect(0, y1, canvas.width, canvas.height - y1);
    ctx.fillRect(0, y0, x0, y1 - y0);
    ctx.fillRect(x1, y0, canvas.width - x1, y1 - y0);
  };
  const outward = box => ({ x0: Math.floor(box.x0), y0: Math.floor(box.y0), x1: Math.ceil(box.x1), y1: Math.ceil(box.y1) });
  ctx.fillStyle = ${JSON.stringify(DESIGN_TOKENS.paper)};
  around(outward(place({ x0: 0, y0: 0, x1: page.width, y1: page.height })));
  for (const mask of options.masks) {
    const { x0, y0, x1, y1 } = outward(place(mask));
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  }
  const inPixels = box => { const { x0, y0, x1, y1 } = place(box); return { x0: Math.round(x0), y0: Math.round(y0), x1: Math.round(x1), y1: Math.round(y1) }; };
  const inkOf = (box, paper) => {
    const left = Math.max(0, box.x0), top = Math.max(0, box.y0);
    const wide = Math.min(canvas.width, box.x1) - left, high = Math.min(canvas.height, box.y1) - top;
    let ink = 0;
    if (wide > 0 && high > 0) {
      const pixels = ctx.getImageData(left, top, wide, high).data;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < paper || pixels[i + 1] < paper || pixels[i + 2] < paper) ink++;
    }
    return ink;
  };
  const frame = inPixels(crop.frame);
  const inkPixels = inkOf(frame, ${CROP_STYLE.ink}), partsInk = crop.parts?.map(part => inkOf(inPixels(part), 255));
  if (crop.code) {
    ctx.fillStyle = ${JSON.stringify(CROP_STYLE.veil)};
    around(frame);
  }
  const line = ${CROP_STYLE.outlinePx};
  ctx.fillStyle = ${JSON.stringify(CROP_STYLE.outline)};
  ctx.fillRect(frame.x0 - line, frame.y0 - line, frame.x1 - frame.x0 + 2 * line, line);
  ctx.fillRect(frame.x0 - line, frame.y1, frame.x1 - frame.x0 + 2 * line, line);
  ctx.fillRect(frame.x0 - line, frame.y0, line, frame.y1 - frame.y0);
  ctx.fillRect(frame.x1, frame.y0, line, frame.y1 - frame.y0);
  if (crop.code) {
    const size = Math.round(Math.min(112, frame.y0 * 0.45));
    ctx.font = size + "px " + printedFont(graphics);
    ctx.textBaseline = "middle";
    const width = Math.ceil(ctx.measureText(crop.code).width + size * 0.6), height = Math.round(size * 1.35);
    const y = Math.round((frame.y0 - height) / 2);
    ctx.fillStyle = ${JSON.stringify(DESIGN_TOKENS.paper)};
    ctx.fillRect(frame.x0, y, width, height);
    ctx.fillStyle = ${JSON.stringify(DESIGN_TOKENS.foreground)};
    ctx.fillText(crop.code, frame.x0 + size * 0.3, y + height / 2);
  }
  const picture = crop.overlay ? overlaid(graphics, canvas, crop, place) : canvas;
  const png = picture.encodeSync("png"), { width, height } = picture;
  if (picture !== canvas) picture.width = picture.height = 1;
  if (png.length > options.maxBytes) return { issue: "too_large" };
  return { image: { mimeType: "image/png", data: png.toString("base64"), width, height, bytes: png.length, inkPixels, partsInk } };
}
// The page under its overlay, and the page itself below, on one picture.
function overlaid(graphics, canvas, crop, place) {
  const { width, height } = canvas, picture = graphics.createCanvas(width, 2 * height), ctx = picture.getContext("2d");
  ctx.drawImage(canvas, 0, 0);
  // Without its colours, so that the only ones are the overlay's, and pale.
  ctx.globalCompositeOperation = "saturation";
  ctx.fillStyle = ${JSON.stringify(OVERLAY_STYLE.grey)};
  ctx.fillRect(0, 0, width, height);
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = ${JSON.stringify(OVERLAY_STYLE.veil)};
  ctx.fillRect(0, 0, width, height);
  ctx.lineCap = "round";
  const line = ({ x0, y0, x1, y1 }) => { ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); };
  for (const stroke of crop.overlay.strokes) {
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.widthPx;
    ctx.beginPath();
    for (const segment of stroke.lines) line(place(segment));
    ctx.stroke();
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 2;
  const labels = crop.overlay.labels.map(({ text, color, box, to }) => ({ text, color, ...place(box), to: place({ x0: to.x, y0: to.y, x1: to.x, y1: to.y }) }));
  for (const { color, x0, y0, x1, y1, to } of labels) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    line({ x0: (x0 + x1) / 2, y0: (y0 + y1) / 2, x1: to.x0, y1: to.y0 });
    ctx.stroke();
  }
  for (const { text, color, x0, y0, x1, y1 } of labels) {
    ctx.fillStyle = ${JSON.stringify(DESIGN_TOKENS.paper)};
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeStyle = color;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.fillStyle = ${JSON.stringify(DESIGN_TOKENS.foreground)};
    ctx.font = Math.round((y1 - y0) * 0.86) + "px " + printedFont(graphics);
    ctx.fillText(text, (x0 + x1) / 2, (y0 + y1) / 2);
  }
  // Over what the strokes drew past their half.
  ctx.drawImage(canvas, 0, height);
  ctx.fillStyle = ${JSON.stringify(DESIGN_TOKENS.foreground)};
  ctx.fillRect(0, height - 2, width, 4);
  return picture;
}
/** Each picture leaves as its own message; what the page lacks is known once it has been read, and holds for them all. */
async function renderCrops(graphics, strictReading, drawingReading, number, options) {
  if (!graphics) return { issue: "canvas_unavailable" };
  let issue = null, dropped = 0;
  for (const [index, crop] of options.crops.entries()) {
    try {
      const drawn = await drawWhole(graphics, strictReading, drawingReading, number, { placed: crop });
      if (!drawn) return { issue: "render_failed" };
      dropped = Math.max(dropped, drawn.dropped);
      const finished = finishCrop(graphics, drawn.canvas, drawn.page, crop, options);
      // 36 MB of pixels each: given back now, not when the heap is next swept.
      drawn.canvas.width = drawn.canvas.height = 1;
      if (finished.issue) issue = finished.issue;
      else send({ crop: { index, image: finished.image } });
    } catch {
      await drawingReading.reset();
      return { issue: "render_failed", droppedImages: dropped };
    }
  }
  return { issue, droppedImages: dropped };
}
function readTextRegion(page, items, region) {
  const viewport = page.getViewport({ scale: 1 });
  let text = "";
  for (const item of items) {
    if (typeof item.str !== "string" || !item.str) continue;
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    if (x < region.x0 * viewport.width || x > region.x1 * viewport.width ||
        y < region.y0 * viewport.height || y > region.y1 * viewport.height) continue;
    // A partial item could turn a printed level such as R+14 into R+1.
    if (text.length + item.str.length > region.maxChars) break;
    text += item.str + (item.hasEOL ? "\n" : " ");
  }
  return text.trim();
}
function readTextItems(page, items, region, pageTruncated) {
  const viewport = page.getViewport({ scale: 1 });
  const right = region.x1 * viewport.width, bottom = region.y1 * viewport.height;
  // The growth stops at half the page: on a small sheet, the corner would otherwise reach the drawing's notes.
  const left = Math.max(0, Math.min(region.x0 * viewport.width, right - Math.min(region.minWidthPt || 0, viewport.width / 2)));
  const top = Math.max(0, Math.min(region.y0 * viewport.height, bottom - Math.min(region.minHeightPt || 0, viewport.height / 2)));
  const round = value => Math.round(value * 10) / 10;
  const placed = [];
  let chars = 0;
  for (const item of items) {
    if (typeof item.str !== "string" || !item.str) continue;
    const [a, b, , , e, f] = item.transform;
    const [x, y] = viewport.convertToViewportPoint(e, f);
    if (x < left || x > right || y < top || y > bottom) continue;
    chars += item.str.length;
    if (chars > region.maxChars) return { items: placed, truncated: true, pageWidth: round(viewport.width), pageHeight: round(viewport.height) };
    // The end of the baseline, on the displayed page: only text running left to right gets a width and a height.
    const length = Math.hypot(a, b);
    const [endX, endY] = length && item.width > 0
      ? viewport.convertToViewportPoint(e + a / length * item.width, f + b / length * item.width) : [x, y];
    const leftToRight = endX - x > 0 && Math.abs(endY - y) <= 0.02 * (endX - x);
    placed.push({ str: item.str, eol: Boolean(item.hasEOL), x: round(x), y: round(y),
      width: leftToRight ? round(endX - x) : 0, height: leftToRight ? round(item.height) : 0, leftToRight });
  }
  return { items: placed, truncated: pageTruncated, pageWidth: round(viewport.width), pageHeight: round(viewport.height) };
}

async function run() {
  let graphics = null;
  if (input.canvasPath) { try { graphics = require(input.canvasPath); } catch {} }
  const pdfjs = await import(input.pdfUrl);
  AnnotationMode = pdfjs.AnnotationMode;
  // pdfjs takes ownership of the array it is given: each reading gets its own copy. verbosity 1 (warnings) feeds console.warn.
  const open = stopAtErrors => pdfjs.getDocument({ data: new Uint8Array(bytes),
    standardFontDataUrl: input.packageRoot + "/standard_fonts/",
    cMapUrl: input.packageRoot + "/cmaps/", cMapPacked: true,
    wasmUrl: input.packageRoot + "/wasm/", iccUrl: input.packageRoot + "/iccs/", useWorkerFetch: false, verbosity: 1,
    useSystemFonts: true, maxImageSize: input.maxEmbeddedImagePixels, stopAtErrors });
  const task = open(true);
  // The drawing reading opens at the first render; its opening warnings are no page's.
  let drawingTask = null;
  const drawingReading = {
    open: () => (drawingTask ??= open(false)).promise,
    reset: async () => { const current = drawingTask; drawingTask = null; if (current) await current.destroy().catch(() => {}); },
  };
  try {
    const pdf = await task.promise;
    send({ document: { pageCount: pdf.numPages, canvas: Boolean(graphics) } });
    let total = "";
    for (const number of input.pages) {
      if (number > pdf.numPages) { send({ missing: number }); continue; }
      if (input.maxTotalTextChars !== null && total.length >= input.maxTotalTextChars) break;
      const started = Date.now();
      let page = null;
      if (input.image && input.image.mode === "crops") {
        const { issue, droppedImages } = await renderCrops(graphics, pdf, drawingReading, number, input.image);
        send({ page: { page: number, text: "", textTruncated: false, image: null, imageIssue: issue || null, droppedImages: droppedImages || 0, renderMs: Date.now() - started, failed: false } });
        continue;
      }
      try {
        page = await pdf.getPage(number);
        const limit = input.maxTotalTextChars === null ? input.maxTextCharsPerPage : Math.min(input.maxTextCharsPerPage, input.maxTotalTextChars - total.length);
        const content = await page.getTextContent();
        let truncated = false;
        if (content.items.length > input.maxTextItemsPerPage) {
          if (input.textItemOverflow === "fail") throw new Error("PDF item budget");
          truncated = true;
        }
        const items = content.items.slice(0, input.maxTextItemsPerPage);
        let text = "";
        for (const item of items) {
          if (typeof item.str === "string") text += item.str.slice(0, ${PDF_TEXT_ITEM_MAX_CHARS}) + (item.hasEOL ? "\n" : " ");
          if (text.length >= limit) { if (text.length > limit) truncated = true; text = text.slice(0, limit); break; }
        }
        total += text;
        const regionText = input.textRegion ? readTextRegion(page, items, input.textRegion) : undefined;
        const alternateRegionText = input.alternateTextRegion ? readTextRegion(page, items, input.alternateTextRegion) : undefined;
        const textItems = input.textItems
          ? readTextItems(page, items, input.textItems, content.items.length > input.maxTextItemsPerPage) : undefined;
        page.cleanup();
        const rendered = input.image && input.image.mode === "each" ? await renderImage(graphics, pdf, drawingReading, number, input.image) : { issue: "not_requested" };
        send({ page: { page: number, text, textTruncated: truncated, regionText, alternateRegionText, textItems, image: rendered.image || null, imageIssue: rendered.issue || null, droppedImages: rendered.droppedImages || 0, renderMs: Date.now() - started, failed: false } });
      } catch (error) {
        // Intake keeps its historical rule (the document stops); a triage reads the next pages.
        if (input.textItemOverflow === "fail") throw error;
        send({ page: { page: number, text: "", textTruncated: false, image: null, imageIssue: "render_failed", droppedImages: 0, renderMs: Date.now() - started, failed: true } });
      } finally { if (page) page.cleanup(); }
    }
    if (input.image && input.image.mode === "if_text_below" && total.trim().length < input.image.minTextChars && graphics && input.image.page <= pdf.numPages) {
      const rendered = await renderImage(graphics, pdf, drawingReading, input.image.page, input.image);
      send({ image: { page: input.image.page, image: rendered.image || null, imageIssue: rendered.issue || null, droppedImages: rendered.droppedImages || 0 } });
    }
    send({ done: true });
  } finally {
    await task.destroy();
    await drawingReading.reset();
  }
}
run().catch(() => send({ failed: true }));
`;

function resolveRuntime() {
  const requireFromProject = process
    .getBuiltinModule("node:module")
    .createRequire(join(process.cwd(), "package.json"));
  const packageRoot = join(process.cwd(), "node_modules/pdfjs-dist");
  const pdfUrl = pathToFileURL(requireFromProject.resolve(["pdfjs-dist", "legacy", "build", "pdf.mjs"].join("/"))).href;
  let canvasPath: string | null = null;
  try {
    canvasPath = requireFromProject.resolve("@napi-rs/canvas");
  } catch {
    /* Text extraction remains available. */
  }
  return { packageRoot, pdfUrl, canvasPath };
}

const isPageBox = (box: PageBox) => [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite) && box.x1 > box.x0 && box.y1 > box.y0;

function drawableCrop({ box, frame, scale, code, parts = [], overlay }: PdfPageCrop) {
  const fits = (side: number, times = 1) => Math.round(side * scale) >= 1 && times * Math.round(side * scale) <= PDF_CROP_LIMITS.edgePx;
  return [box, frame, ...parts].every(isPageBox) && fits(box.x1 - box.x0) && fits(box.y1 - box.y0, overlay ? 2 : 1) && (code === undefined || /^[A-Z0-9]{4}$/.test(code));
}

type ChildMessage = {
  document?: { pageCount: number; canvas: boolean };
  page?: PdfRenderedPage;
  missing?: number;
  image?: { page: number; image: PdfPageImage | null; imageIssue: PdfPageImageIssue | null; droppedImages: number };
  crop?: { index: number; image: PdfCropImage };
  done?: true;
  failed?: true;
};

export async function renderPdfPages(bytes: ArrayBuffer | Uint8Array, options: PdfRenderOptions): Promise<PdfRenderResult> {
  const started = Date.now();
  const limits = { ...PDF_RENDER_DEFAULT_LIMITS, ...options.limits };
  const result: PdfRenderResult = {
    status: "failed", pageCount: null, pages: [], missingPages: [], timedOut: false, canvasAvailable: false, durationMs: 0,
  };
  const done = () => ({ ...result, durationMs: Date.now() - started });
  const pages = [...new Set(options.pages)].filter((page) => Number.isInteger(page) && page >= 1);
  if (!bytes.byteLength || bytes.byteLength > limits.maxInputBytes || pages.length === 0 || pages.length > limits.maxPages) return done();
  if (options.image?.mode === "each" && options.image.mask) {
    const mask = options.image.mask;
    if (pages.length !== 1 || !mask.length || options.image.crop || mask.some(area =>
      !["include", "exclude", "frame"].includes(area.mode) || area.outline.length < 3 ||
      area.outline.some(({ x, y }) => !(x >= 0 && x <= 1 && y >= 0 && y <= 1)))) return done();
  }
  const cropped = options.image?.mode === "crops" ? options.image : null;
  if (cropped && (pages.length !== 1 || cropped.crops.length < 1 || cropped.crops.length > PDF_CROP_LIMITS.count || !cropped.crops.every(drawableCrop)
    || !(cropped.masks ?? []).every(isPageBox))) return done();
  if (options.signal?.aborted) return { ...done(), timedOut: true };
  // JSON leaves out what is undefined: without an overlay, the reading is asked for as it always was.
  const overlays = cropped?.crops.some(({ overlay }) => overlay) ? Buffer.from(JSON.stringify(cropped.crops.map(({ overlay }) => overlay ?? null))) : Buffer.alloc(0);
  const image = cropped ? { mode: cropped.mode, crops: cropped.crops.map((crop) => ({ ...crop, overlay: undefined })), masks: cropped.masks ?? [], maxBytes: cropped.maxBytes ?? PDF_CROP_LIMITS.maxBytes }
    : options.image && options.image.mode !== "crops"
    ? { ...PDF_THUMBNAIL_DEFAULTS, ...options.image, jpegQualities: options.image.jpegQualities?.length ? options.image.jpegQualities : [...PDF_THUMBNAIL_DEFAULTS.jpegQualities] }
    : null;
  // A listed item repeats its string and adds its place (under 100 bytes): at most one item per character.
  const maxTextChars = (options.maxTextCharsPerPage ?? PDF_TEXT_DEFAULTS.maxTextCharsPerPage) + (options.textRegion?.maxChars ?? 0)
    + (options.alternateTextRegion?.maxChars ?? 0) + (options.textItems?.maxChars ?? 0) * 14;
  const maxLineBytes = LINE_OVERHEAD_BYTES + Math.ceil(((image?.maxBytes ?? 0) * 4) / 3) + 8 * maxTextChars;
  const maxOutputBytes = maxLineBytes * (pages.length + 2 + (cropped?.crops.length ?? 0));
  const crops: Array<PdfCropImage | null> = cropped ? cropped.crops.map(() => null) : [];
  try {
    const { spawn } = await import("node:child_process");
    const runtime = resolveRuntime();
    const child = spawn(
      process.execPath,
      [
        `--max-old-space-size=${Math.max(64, Math.floor(limits.maxHeapMb))}`,
        "-e",
        CHILD_SCRIPT,
        JSON.stringify({
          ...runtime,
          pages,
          maxTextCharsPerPage: options.maxTextCharsPerPage ?? PDF_TEXT_DEFAULTS.maxTextCharsPerPage,
          maxTotalTextChars: options.maxTotalTextChars ?? null,
          maxTextItemsPerPage: options.maxTextItemsPerPage ?? PDF_TEXT_DEFAULTS.maxTextItemsPerPage,
          textItemOverflow: options.textItemOverflow ?? "truncate",
          textRegion: options.textRegion,
          alternateTextRegion: options.alternateTextRegion,
          textItems: options.textItems,
          maxEmbeddedImagePixels: limits.maxEmbeddedImagePixels,
          image,
          overlayBytes: overlays.length,
        }),
      ],
      {
        stdio: ["pipe", "pipe", "ignore"],
        cwd: process.cwd(),
        // The document reader does not need API keys, tokens or server secrets.
        env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "development" },
      },
    );
    return await new Promise<PdfRenderResult>((resolve) => {
      let pending = "";
      let outputBytes = 0;
      let settled = false;
      const decoder = new TextDecoder();
      const finish = (status?: PdfRenderResult["status"]) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        options.signal?.removeEventListener("abort", abort);
        child.kill("SIGKILL");
        result.status = status ?? (result.pages.length ? "partial" : "failed");
        resolve(done());
      };
      const timeout = setTimeout(() => {
        result.timedOut = true;
        finish();
      }, limits.timeoutMs);
      const abort = () => {
        result.timedOut = true;
        finish();
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      child.stdout.on("data", (chunk: Buffer) => {
        if (settled) return;
        outputBytes += chunk.byteLength;
        if (outputBytes > maxOutputBytes) return finish();
        pending += decoder.decode(chunk, { stream: true });
        if (pending.length > maxLineBytes) return finish();
        let end: number;
        while ((end = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          if (!line.startsWith(MARK)) continue;
          let message: ChildMessage;
          try {
            message = JSON.parse(line.slice(MARK.length)) as ChildMessage;
          } catch {
            return finish();
          }
          if (message.document) {
            result.pageCount = message.document.pageCount;
            result.canvasAvailable = message.document.canvas;
            if (options.maxDocumentPages !== undefined && message.document.pageCount > options.maxDocumentPages) return finish("failed");
          } else if (message.page) {
            result.pages.push(cropped ? { ...message.page, crops } : message.page);
          } else if (message.crop) {
            crops[message.crop.index] = message.crop.image;
          } else if (typeof message.missing === "number") {
            result.missingPages.push(message.missing);
          } else if (message.image) {
            const target = result.pages.find((page) => page.page === message.image!.page);
            if (target) Object.assign(target, { image: message.image.image, imageIssue: message.image.imageIssue, droppedImages: message.image.droppedImages });
          } else if (message.done) {
            return finish("complete");
          } else {
            return finish();
          }
        }
      });
      child.once("error", () => finish());
      child.once("close", () => finish());
      child.stdin.on("error", () => finish());
      child.stdout.on("error", () => finish());
      child.stdin.write(Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)));
      child.stdin.end(overlays);
    });
  } catch {
    return done();
  }
}
