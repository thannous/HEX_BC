import "server-only";

import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { DESIGN_TOKENS } from "@/lib/design-tokens";
import { PDF_DRAWING_WARNINGS } from "@/lib/pdf/page-render-server";
import { GROUP_EVIDENCE_IMAGES, type EvidenceImagePlan, type GroupImagePlan } from "@/lib/takeoff/vectors/group-evidence-images";

// The images of the v2 group questions (TI-704), drawn once per page: one
// Node child process opens the PDF and analyses the page once (indexOperators:
// its operator list, kept light, and the box of what each draws, while it
// draws the whole page for panel D), then draws only the windows asked
// (`operationsFilter`: the operators outside a window are skipped) and the
// panels of group-evidence-images.ts, one JPEG per group and per legend
// block. Measured on the heaviest development page (16 MB): a
// 160 pt window in 80 ms instead of 870 ms for the whole page drawn again,
// pixel for pixel the same; the experiment redrew the page for every window
// (2.8 s a group).
// - The session starts before the plan is known (startGroupEvidenceRender):
//   the child loads PDF.js and canvas at once; `ready` resolves once it has
//   the PDF, so that it analyses the page while the caller computes the
//   evidence; `draw` then sends the plan; `cancel` ends a session whose plan
//   never comes.
// - PDF.js can place the operators itself (`recordOperations`), but copies its
//   whole table for every thousand of them that arrive: a very heavy sheet took
//   eight times longer with it, and more memory than the process has.
// - A group's own boxes say how large its windows A and C are (160 and 800 pt
//   for the questions asked pen by pen, less on a small sheet's card).
// - Every panel is drawn as measured: A and C are windows at their own scale
//   and origin, D the page's one drawing. The model is sensitive to them: C cut
//   from a page drawing (shifted under a pixel) changed Decisions' margins on
//   non-networks by up to 0.4 on the development plans, its networks alike.
// - Pictures follow the page reader's drawing reading (page-render-server.ts,
//   TI-715): `stopAtErrors` off so that a raster above
//   maxEmbeddedImagePixels is left out (counted in `dropped_images`) without
//   losing what is painted after it; a content error (PDF_DRAWING_WARNINGS)
//   fails the page's images closed; a page with annotations is then drawn
//   once more without them.
// - The child reads its header, the PDF and then its plan on stdin, gets no
//   environment but PATH and NODE_ENV, writes one bounded line per image, and
//   is killed at its deadline (counted from its start, longer by
//   perImageMs for each image of its plan). Nothing here throws:
//   no canvas, a JPEG over budget, a deadline or a crash give the issue and
//   no image; the caller sends no call for that page.
// - TI-704 latency (the page under 15 s): each image is handed over as soon
//   as it is drawn (draw's listener), so that a call leaves once its own
//   images are drawn, never waiting for the page's last one. A window two
//   groups share (the same focus cell) is drawn once and kept: the same
//   canvas, pixel for pixel (22 groups of the heaviest development page hold
//   15 windows, the windows being some 90 % of a group's drawing).
// - startGroupEvidenceRenders splits a page between processes (each analyses
//   the page, then draws its share; the groups of one window in one), only
//   in local mode on the creator's machine, started with the extraction
//   (groupEvidenceRenderPlan): a process holds up to 1.8 GB on the heaviest
//   development page, a server function one at a time, after the extraction.

export const GROUP_EVIDENCE_RENDER = {
  timeoutMs: 60_000, perImageMs: 1_500, heapMb: 768, maxInputBytes: 64 * 1024 * 1024, maxEmbeddedImagePixels: 8_000_000,
  /** Windows a process keeps for the groups that share them (about 1 MB each). */
  windowCache: 64,
  /** Drawing processes of one page at most (startGroupEvidenceRenders). */
  maxSessions: 3,
} as const;

export type GroupImage = { mimeType: "image/jpeg"; data: string; width: number; height: number; bytes: number };
export type GroupRenderIssue = "canvas_unavailable" | "render_failed" | "too_large" | "timeout";
export type GroupRenderOmissions = {
  /** Embedded PDF images missing from the drawing. */
  dropped_images: number;
  /** An annotation error made the renderer redraw the page without annotations. */
  annotations_omitted?: true;
};
export type GroupEvidenceImages = GroupRenderOmissions & {
  legends: Array<GroupImage | null>;
  groups: Array<GroupImage | null>;
  issue: GroupRenderIssue | null;
  /** The page's one analysis and its drawings, each legend's and each group's drawing and encoding, in the child. */
  render_ms: { page: number | null; legends: Array<number | null>; groups: Array<number | null> };
  duration_ms: number;
  /** Windows (A or C) a group took from an earlier group of the same focus instead of drawing them. */
  reused_windows?: number;
};
/** An image as soon as it is drawn: a legend block's or a group's, by its index in the plan. */
export type GroupImageEvent = { kind: "legends" | "groups"; index: number; image: GroupImage };
/**
 * A page's drawing session: `ready` once the child has the PDF (it then analyses the page), `draw` sends the plan
 * (once) and hands each image to `onImage` as it is drawn, `sent` once the plan has reached the child (a caller that
 * computes for long after draw waits for it: the plan, some MB, only leaves while its event loop runs), `cancel` ends it
 * where it is (nothing once it has ended).
 */
export type GroupEvidenceSession = {
  ready?: Promise<void>;
  draw(plan: Omit<EvidenceImagePlan, "page">, onImage?: (event: GroupImageEvent) => void): Promise<GroupEvidenceImages>;
  sent?: () => Promise<void>;
  cancel(): void;
};

const MARK = "__GROUP_EVIDENCE__";

const CHILD_SCRIPT = String.raw`
const MARK = ${JSON.stringify(MARK)};
const send = (message) => process.stdout.write(MARK + JSON.stringify(message) + "\n");
const LEFT_OUT = ${JSON.stringify(PDF_DRAWING_WARNINGS.leftOut)};
const CONTENT_ERRORS = ${JSON.stringify(PDF_DRAWING_WARNINGS.contentErrors)};
const LAYOUT = ${JSON.stringify(GROUP_EVIDENCE_IMAGES)};
// stdin: a header line, the PDF (header.bytes), then the plan line.
const parts = [];
let size = 0, stage = "header", header = null, pdfBytes = null;
let resolvePlan;
const planReady = new Promise((resolve) => { resolvePlan = resolve; });
let resolvePdf;
const pdfReady = new Promise((resolve) => { resolvePdf = resolve; });
let resolveHeader;
const headerReady = new Promise((resolve) => { resolveHeader = resolve; });
const take = () => { const all = Buffer.concat(parts, size); parts.length = 0; size = 0; return all; };
const keep = (rest) => { if (rest.length > 0) { parts.push(rest); size += rest.length; } };
let planLine = false;
process.stdin.on("data", (chunk) => {
  parts.push(chunk);
  size += chunk.length;
  // Only the new chunk is searched for the plan's end: the plan may be megabytes long.
  if (stage === "plan" && chunk.indexOf(10) >= 0) planLine = true;
  if (stage === "header") {
    const all = take();
    const end = all.indexOf(10);
    if (end < 0) { keep(all); return; }
    header = JSON.parse(all.subarray(0, end).toString("utf8"));
    keep(all.subarray(end + 1));
    stage = "pdf";
    resolveHeader();
  }
  if (stage === "pdf") {
    if (size < header.bytes) return;
    const all = take();
    pdfBytes = new Uint8Array(all.subarray(0, header.bytes));
    const rest = all.subarray(header.bytes);
    keep(rest);
    planLine = rest.indexOf(10) >= 0;
    stage = "plan";
    resolvePdf();
  }
  if (stage === "plan" && planLine) {
    const all = take();
    stage = "done";
    resolvePlan(JSON.parse(all.subarray(0, all.indexOf(10)).toString("utf8")));
  }
});
process.stdin.on("end", () => resolvePlan(null));
// The render being drawn: only counts are kept.
let seen = null;
console.warn = (...args) => {
  const current = seen;
  if (!current) return;
  const message = args.map(String).join(" ");
  if (LEFT_OUT.some((prefix) => message.startsWith(prefix))) current.dropped++;
  else if (!current.failed && CONTENT_ERRORS.some((prefix) => message.startsWith(prefix))) {
    current.failed = true;
    queueMicrotask(() => { if (!current.done && current.task) current.task.cancel(); });
  }
};
const white = (canvas) => { const context = canvas.getContext("2d"); context.fillStyle = "#ffffff"; context.fillRect(0, 0, canvas.width, canvas.height); return context; };
async function run() {
  // Canvas and PDF.js load while the PDF is still coming.
  await headerReady;
  let graphics = null;
  if (header.canvasPath) { try { graphics = require(header.canvasPath); } catch {} }
  if (!graphics) { send({ canvas: false }); process.exit(0); }
  const pdfjsLoading = import(header.pdfUrl);
  await pdfReady;
  let font = "sans-serif";
  try { if (graphics.GlobalFonts.registerFromPath(header.fontPath, "GroupEvidenceSans")) font = "GroupEvidenceSans"; } catch {}
  const encode = (canvas, qualities) => {
    for (const quality of qualities) {
      const jpeg = canvas.encodeSync("jpeg", quality);
      if (jpeg.length <= header.maxBytes) return { mimeType: "image/jpeg", data: jpeg.toString("base64"), width: canvas.width, height: canvas.height, bytes: jpeg.length };
    }
    return null;
  };
  const pdfjs = await pdfjsLoading;
  const open = () => pdfjs.getDocument({ data: new Uint8Array(pdfBytes), standardFontDataUrl: header.packageRoot + "/standard_fonts/",
    cMapUrl: header.packageRoot + "/cmaps/", cMapPacked: true, wasmUrl: header.packageRoot + "/wasm/", iccUrl: header.packageRoot + "/iccs/",
    useWorkerFetch: false, verbosity: 1, useSystemFonts: true, maxImageSize: header.maxEmbeddedImagePixels, stopAtErrors: false });
  const started = Date.now();
  let task = open();
  let pdf = await task.promise;
  let page = await pdf.getPage(header.page);
  const size = page.getViewport({ scale: 1 });
  const P = LAYOUT.panelPx, C = LAYOUT.captionPx, inner = P - C;
  const pageScale = Math.min(P / size.width, inner / size.height);
  // The operators of the page, read once each as it is drawn whole: kept lighter, and what each draws placed on the page. PDF.js
  // can place them (recordOperations), but copies its whole table for every thousand operators that arrive, and a file may have millions.
  const indexOperators = () => {
    const OPS = pdfjs.OPS;
    const named = (...names) => new Set(names.map((name) => OPS[name]));
    // They set what a restore gives back, and draw nothing.
    const settings = named("setLineWidth", "setLineCap", "setLineJoin", "setMiterLimit", "setDash", "setRenderingIntent", "setFlatness", "setStrokeColorSpace", "setFillColorSpace",
      "setStrokeColor", "setStrokeColorN", "setFillColor", "setFillColorN", "setStrokeGray", "setFillGray", "setStrokeRGBColor", "setFillRGBColor", "setStrokeCMYKColor", "setFillCMYKColor",
      "setStrokeTransparent", "setFillTransparent", "dependency", "beginCompat", "endCompat", "markPoint", "markPointProps");
    const unitImages = named("paintImageXObject", "paintImageMaskXObject", "paintInlineImageXObject", "paintSolidColorImageMask");
    // What is drawn, in the order of the operators: a stroke, or all that stands between a save and its restore.
    let count = 0, first = new Uint32Array(4096), end = new Uint32Array(4096), boxes = new Float32Array(4 * 4096);
    const larger = (old) => { const next = new old.constructor(2 * old.length); next.set(old); return next; };
    const place = (operator) => {
      if (count === first.length) { first = larger(first); end = larger(end); boxes = larger(boxes); }
      first[count] = operator;
      return count++;
    };
    const everywhere = () => ({ x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity }), nowhere = () => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
    // A box that is no number stays one, and is never outside of anything.
    const widen = (into, box) => { into.x0 = Math.min(into.x0, box.x0); into.y0 = Math.min(into.y0, box.y0); into.x1 = Math.max(into.x1, box.x1); into.y1 = Math.max(into.y1, box.y1); };
    const close = (at, operator, box) => { end[at] = operator + 1; boxes.set([box.x0, box.y0, box.x1, box.y1], 4 * at); };
    const times = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
    let state = { matrix: page.getViewport({ scale: 1 }).transform, line: 1, miter: 10 }, clipping = false, marked = 0, lost = false;
    const open = [];
    const drawn = (box) => { if (open.length > 0) widen(open[open.length - 1].box, box); };
    const boxOf = (x0, y0, x1, y1, line) => {
      const m = state.matrix, box = nowhere(), around = line / 2 * Math.max(1, state.miter) * Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]));
      for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
        const px = m[0] * x + m[2] * y + m[4], py = m[1] * x + m[3] * y + m[5];
        widen(box, { x0: px - around, y0: py - around, x1: px + around, y1: py + around });
      }
      return box;
    };
    // A CAD file sets its pen again before every stroke: the same operands are kept once. Its strokes each come with two buffers
    // of their own: they are packed into larger ones, with their exact values.
    const operands = new Map();
    let block = new Float32Array(0), offset = 0;
    const store = (values) => { const start = offset; block.set(values, start); offset += values.length; return block.subarray(start, offset); };
    const lighten = (list, operator, kind, args) => {
      if (kind === OPS.constructPath) {
        const commands = args[1]?.[0], bounds = args[2];
        if (commands instanceof Float32Array && commands.length <= 64 && bounds instanceof Float32Array && bounds.length === 4 && commands.buffer !== bounds.buffer) {
          if (offset + commands.length + 4 > block.length) { block = new Float32Array(32 * 1024); offset = 0; }
          args[1][0] = store(commands);
          args[2] = store(bounds);
        }
      } else if (settings.has(kind) && args.length <= 2 && args.every((value) => typeof value !== "object" || (Array.isArray(value) && value.length <= 8))) {
        const key = kind + " " + args.join(" "), kept = operands.get(key);
        if (kept) list.argsArray[operator] = kept;
        else if (operands.size < 10_000) operands.set(key, args);
      }
    };
    // PDF.js would keep every stroke's path for the next drawing: a window draws a few of them.
    const noPaths = { get: () => undefined, set: () => undefined };
    let next = 0;
    const read = (operator, list) => {
      // PDF.js asks again for an operator that waited for a font or an image.
      if (operator < next) return true;
      next = operator + 1;
      if (operator === 0) list.pathCache = noPaths;
      const kind = list.fnArray[operator], args = list.argsArray[operator];
      if (args) lighten(list, operator, kind, args);
      if (lost) return true;
      if (kind === OPS.save || kind === OPS.paintFormXObjectBegin || kind === OPS.beginGroup) {
        // A mask is no drawing of its own: what follows it is hidden by it, wherever it is.
        open.push({ at: kind === OPS.beginGroup && args?.[0]?.smask ? null : place(operator), box: nowhere(), state, marked });
        const matrix = kind === OPS.paintFormXObjectBegin ? args?.[0] : null;
        state = { ...state, ...(matrix ? { matrix: times(state.matrix, matrix) } : {}) };
      } else if (kind === OPS.restore || kind === OPS.paintFormXObjectEnd || kind === OPS.endGroup) {
        const group = open.pop();
        if (group) {
          // Marked content that goes over its limits says what is shown after it.
          if (group.marked !== marked) group.box = everywhere();
          if (group.at !== null) close(group.at, operator, group.box);
          drawn(group.box);
          state = group.state;
        }
        clipping = false;
      } else if (kind === OPS.transform) state = { ...state, matrix: times(state.matrix, args) };
      else if (kind === OPS.setLineWidth) state = { ...state, line: Math.abs(args[0]) };
      else if (kind === OPS.setMiterLimit) state = { ...state, miter: args[0] };
      else if (kind === OPS.setGState) {
        for (const [name, value] of args[0]) if (name === "LW") state = { ...state, line: Math.abs(value) }; else if (name === "ML") state = { ...state, miter: value };
      } else if (kind === OPS.clip || kind === OPS.eoClip) clipping = true;
      else if (kind === OPS.beginMarkedContent || kind === OPS.beginMarkedContentProps) marked++;
      else if (kind === OPS.endMarkedContent) marked--;
      // A path that clips says where the next ones are seen: it is never left out.
      else if (kind === OPS.constructPath && clipping) clipping = false;
      else if ((kind === OPS.constructPath && args[2]) || unitImages.has(kind)) {
        const box = kind === OPS.constructPath ? boxOf(...args[2], state.line) : boxOf(0, 0, 1, 1, 0);
        close(place(operator), operator, box);
        drawn(box);
      } else if (kind === OPS.beginAnnotation) {
        // From here on the page's own state is reset: nothing more is left out, nor what is still open (it has no end).
        lost = true;
      } else if (!settings.has(kind)) drawn(everywhere());
      return true;
    };
    // The operators a window can do without: none of theirs meets it.
    const outside = (window) => {
      let at = 0, until = 0;
      return (operator) => {
        if (operator < until) return false;
        while (at < count && first[at] < operator) at++;
        if (at === count || first[at] !== operator || end[at] === 0) return true;
        if (!(boxes[4 * at] > window.x1 || boxes[4 * at + 1] > window.y1 || boxes[4 * at + 2] < window.x0 || boxes[4 * at + 3] < window.y0)) return true;
        until = end[at];
        return false;
      };
    };
    return { read, outside };
  };
  // The page drawn whole for panel D, its operators read on the way: the page's one analysis.
  const drawWhole = async (scale, annotationMode) => {
    const canvas = graphics.createCanvas(Math.max(1, Math.ceil(size.width * scale)), Math.max(1, Math.ceil(size.height * scale)));
    const context = white(canvas);
    seen = { dropped: 0, failed: false, done: false, task: null };
    const index = indexOperators();
    seen.task = page.render({ canvas, canvasContext: context, viewport: page.getViewport({ scale }), annotationMode, operationsFilter: index.read });
    try { await seen.task.promise; } catch (error) { if (!seen.failed) throw error; }
    seen.done = true;
    const result = { canvas, dropped: seen.dropped, failed: seen.failed, outside: index.outside };
    seen = null;
    return result;
  };
  let annotationMode = pdfjs.AnnotationMode.ENABLE;
  let first = await drawWhole(pageScale, annotationMode);
  if (first.failed && (await page.getAnnotations()).length > 0) {
    // As the page reader: a broken annotation is left out, on a new reading (the failed one may still be working).
    await task.destroy().catch(() => {});
    task = open();
    pdf = await task.promise;
    page = await pdf.getPage(header.page);
    annotationMode = pdfjs.AnnotationMode.DISABLE;
    first = await drawWhole(pageScale, annotationMode);
  }
  if (first.failed) { send({ issue: "render_failed" }); return; }
  const pageCanvas = first.canvas;
  send({ page_ms: Date.now() - started, dropped: first.dropped, annotations_omitted: annotationMode === pdfjs.AnnotationMode.DISABLE });
  const plan = await planReady;
  if (!plan) { await task.destroy().catch(() => {}); return; }
  // A window of the page at a scale: only the operators whose box meets it are drawn.
  const drawWindow = async (window, scale, width, height) => {
    const canvas = graphics.createCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
    const context = white(canvas);
    // The thinnest line is a pixel wide, its corners a few more.
    const around = 8 / scale;
    const operationsFilter = first.outside({ x0: window.x0 - around, y0: window.y0 - around, x1: window.x1 + around, y1: window.y1 + around });
    seen = { dropped: 0, failed: false, done: false, task: null };
    seen.task = page.render({ canvas, canvasContext: context, viewport: page.getViewport({ scale, offsetX: -window.x0 * scale, offsetY: -window.y0 * scale }),
      annotationMode, operationsFilter });
    try { await seen.task.promise; } catch (error) { if (!seen.failed) throw error; }
    seen.done = true;
    const failed = seen.failed;
    seen = null;
    if (failed) throw new Error("content error");
    // Past the edges of the page nothing is printed, whatever the file draws there (a title block cropped off the sheet):
    // white, as in the page reader's crops. A side the window does not cross fills nothing.
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.fillStyle = ${JSON.stringify(DESIGN_TOKENS.paper)};
    const right = Math.ceil((size.width - window.x0) * scale), bottom = Math.ceil((size.height - window.y0) * scale);
    context.fillRect(0, 0, canvas.width, Math.floor(-window.y0 * scale));
    context.fillRect(0, 0, Math.floor(-window.x0 * scale), canvas.height);
    context.fillRect(0, bottom, canvas.width, canvas.height - bottom);
    context.fillRect(right, 0, canvas.width - right, canvas.height);
    return canvas;
  };
  // A window two groups share (the same focus) is drawn once and kept: the same canvas, pixel for pixel.
  const windows = new Map();
  let reused = 0;
  const keptWindow = async (window, scale, width, height) => {
    const key = [window.x0, window.y0, window.x1, window.y1, scale, width, height].join(" ");
    const kept = windows.get(key);
    if (kept) { reused++; return kept; }
    const canvas = await drawWindow(window, scale, width, height);
    if (windows.size >= header.windowCache) windows.delete(windows.keys().next().value);
    windows.set(key, canvas);
    return canvas;
  };
  for (const [index, legend] of plan.legends.entries()) {
    const begun = Date.now();
    const box = legend.box;
    const canvas = await drawWindow(box, legend.scale, (box.x1 - box.x0) * legend.scale, (box.y1 - box.y0) * legend.scale);
    const image = encode(canvas, LAYOUT.legend.jpegQualities);
    send(image ? { legend: index, image, render_ms: Date.now() - begun } : { legend: index, issue: "too_large", render_ms: Date.now() - begun });
  }
  const fade = (context, alpha) => { context.fillStyle = "rgba(255,255,255," + alpha + ")"; context.fillRect(0, 0, P, P); };
  const strokeGroup = (context, paths, x0, y0, scale, minWidth, trueWidth) => {
    for (const pass of [0, 1]) {
      for (const path of paths) {
        if (pass === 0 && !path.outline) continue;
        const width = Math.max(minWidth, trueWidth ? path.width * scale : 0);
        context.strokeStyle = pass === 0 ? LAYOUT.outline.color : path.color;
        context.lineWidth = pass === 0 ? width + LAYOUT.outline.extraPx : width;
        context.beginPath();
        for (let point = 0; point < path.points.length; point += 2) {
          const x = (path.points[point] - x0) * scale, y = C + (path.points[point + 1] - y0) * scale;
          if (point === 0) context.moveTo(x, y); else context.lineTo(x, y);
        }
        context.stroke();
      }
    }
  };
  const panel = (sheet, px, py, label, draw) => {
    const canvas = graphics.createCanvas(P, P);
    const context = white(canvas);
    context.lineJoin = "round";
    context.lineCap = "round";
    draw(context);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, P, C);
    context.fillStyle = "#000000";
    context.font = LAYOUT.captionFontPx + "px " + font;
    context.textBaseline = "middle";
    context.fillText(label, 6, C / 2);
    context.strokeStyle = LAYOUT.border;
    context.lineWidth = 1;
    context.strokeRect(0.5, 0.5, P - 1, P - 1);
    sheet.drawImage(canvas, px, py);
  };
  const frame = (context, x, y, width, height) => {
    context.strokeStyle = LAYOUT.frame.color;
    context.lineWidth = LAYOUT.frame.widthPx;
    context.strokeRect(x, y, width, height);
  };
  for (const [index, group] of plan.groups.entries()) {
    const begun = Date.now();
    const sheetCanvas = graphics.createCanvas(2 * P, 2 * P);
    const sheet = white(sheetCanvas);
    const sideOf = (box) => Math.round(100 * (box.y1 - box.y0)) / 100, detailPt = sideOf(group.detail), contextPt = sideOf(group.context);
    const detailScale = inner / detailPt, contextScale = inner / contextPt;
    // A: the real plan over the pipe-scale window, its width the panel's at that scale, centred on the group's focus.
    const detailWidth = P / detailScale;
    const dx0 = group.detail.x0 + (detailPt - detailWidth) / 2, dy0 = group.detail.y0;
    const real = await keptWindow({ x0: dx0, y0: dy0, x1: dx0 + detailWidth, y1: group.detail.y1 }, detailScale, P, inner);
    panel(sheet, 0, 0, "A " + group.alias + " : plan réel, tronçon (" + detailPt + " pt)", (context) => context.drawImage(real, 0, C));
    panel(sheet, P, 0, "B " + group.alias + " : même vue, groupe dans sa couleur", (context) => {
      context.drawImage(real, 0, C);
      fade(context, LAYOUT.fade.detail);
      strokeGroup(context, group.paths, dx0, dy0, detailScale, LAYOUT.minLineWidthPx.detail, true);
    });
    // C: the surroundings, a window at their own scale.
    const contextWidth = P / contextScale;
    const cx0 = group.context.x0 + (contextPt - contextWidth) / 2, cy0 = group.context.y0;
    const around = await keptWindow({ x0: cx0, y0: cy0, x1: cx0 + contextWidth, y1: group.context.y1 }, contextScale, P, inner);
    panel(sheet, 0, P, "C " + group.alias + " : environs (" + contextPt + " pt), groupe en couleur", (context) => {
      context.drawImage(around, 0, C);
      fade(context, LAYOUT.fade.context);
      strokeGroup(context, group.paths, cx0, cy0, contextScale, LAYOUT.minLineWidthPx.context, false);
      frame(context, (dx0 - cx0) * contextScale, C + (dy0 - cy0) * contextScale, detailWidth * contextScale, detailPt * contextScale);
    });
    // D: the whole page, its drawing at its own scale.
    panel(sheet, P, P, "D " + group.alias + " : page entière, groupe en couleur", (context) => {
      context.drawImage(pageCanvas, 0, C);
      fade(context, LAYOUT.fade.page);
      strokeGroup(context, group.paths, 0, 0, pageScale, LAYOUT.minLineWidthPx.page, false);
      frame(context, group.context.x0 * pageScale, C + group.context.y0 * pageScale, contextPt * pageScale, contextPt * pageScale);
    });
    const image = encode(sheetCanvas, LAYOUT.jpegQualities);
    send(image ? { group: index, image, render_ms: Date.now() - begun } : { group: index, issue: "too_large", render_ms: Date.now() - begun });
  }
  send({ done: true, reused });
  await task.destroy().catch(() => {});
}
run().catch(() => send({ failed: true }));
`;

function resolveRuntime() {
  // Resolved through Node's own require, as page-render-server.ts does: bundlers rewrite static imports of node:module.
  const requireFromProject = process.getBuiltinModule("node:module").createRequire(join(process.cwd(), "package.json"));
  const packageRoot = join(process.cwd(), "node_modules/pdfjs-dist");
  const pdfUrl = pathToFileURL(requireFromProject.resolve(["pdfjs-dist", "legacy", "build", "pdf.mjs"].join("/"))).href;
  let canvasPath: string | null = null;
  try {
    canvasPath = requireFromProject.resolve("@napi-rs/canvas");
  } catch {
    canvasPath = null;
  }
  return { packageRoot, pdfUrl, canvasPath, fontPath: join(packageRoot, "standard_fonts/LiberationSans-Regular.ttf") };
}

type ChildMessage = {
  canvas?: boolean; issue?: GroupRenderIssue; page_ms?: number; dropped?: number; annotations_omitted?: boolean;
  legend?: number; group?: number; image?: GroupImage; render_ms?: number; done?: true; failed?: true; reused?: number;
};

type RenderOptions = {
  timeoutMs?: number;
  /** Test seam: null stands for a server without the canvas module. */
  canvasPath?: string | null;
  maxBytes?: number;
  /** Optional smaller heap for a constrained drawing process. */
  maxHeapMb?: number;
};

/**
 * Starts a page's drawing session: the child analyses the page at once, the plan follows with `draw` (one plan per
 * session). Never throws: every failure is the issue of the images `draw` gives.
 */
export function startGroupEvidenceRender(bytes: Uint8Array, page: number, options: RenderOptions = {}): GroupEvidenceSession {
  const started = Date.now();
  const maxBytes = options.maxBytes ?? GROUP_EVIDENCE_IMAGES.maxBytes;
  const maxLine = 64 * 1024 + Math.ceil((maxBytes * 4) / 3);
  const state = {
    issue: null as GroupRenderIssue | null, ended: false, dropped: 0, annotationsOmitted: false, pageMs: null as number | null,
    images: { legends: new Map<number, GroupImage>(), groups: new Map<number, GroupImage>() },
    times: { legends: new Map<number, number>(), groups: new Map<number, number>() },
    imageIssue: null as GroupRenderIssue | null,
    reused: 0,
  };
  let plan: Omit<EvidenceImagePlan, "page"> | null = null;
  let listener: ((event: GroupImageEvent) => void) | null = null;
  let resolveEnd: () => void = () => {};
  const ended = new Promise<void>((resolve) => {
    resolveEnd = resolve;
  });
  let child: import("node:child_process").ChildProcessByStdio<import("node:stream").Writable, import("node:stream").Readable, null> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let resolveReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  let resolveSent: () => void = () => {};
  const sent = new Promise<void>((resolve) => {
    resolveSent = resolve;
  });
  const finish = (issue: GroupRenderIssue | null) => {
    if (state.ended) return;
    state.ended = true;
    state.issue ??= issue;
    if (timer) clearTimeout(timer);
    child?.kill("SIGKILL");
    resolveReady();
    resolveSent();
    resolveEnd();
  };
  const timeoutMs = options.timeoutMs ?? GROUP_EVIDENCE_RENDER.timeoutMs;
  /**
   * The deadline, counted from the start, then from the plan for its `images` (a session may start with the page's
   * extraction, TI-704): longer by perImageMs each. A given timeoutMs never moves.
   */
  const arm = (images: number) => {
    if (state.ended) return;
    if (timer) clearTimeout(timer);
    const from = options.timeoutMs === undefined && images > 0 ? Math.max(started, Date.now()) : started;
    const extra = options.timeoutMs === undefined ? images * GROUP_EVIDENCE_RENDER.perImageMs : 0;
    timer = setTimeout(() => finish("timeout"), Math.max(0, from + timeoutMs + extra - Date.now()));
  };
  const result = (): GroupEvidenceImages => {
    const legends = (plan?.legends ?? []).map((_, index) => state.images.legends.get(index) ?? null);
    const groups = (plan?.groups ?? []).map((_, index) => state.images.groups.get(index) ?? null);
    const timedOut = state.issue === "timeout";
    return {
      legends: timedOut ? legends.map(() => null) : legends, groups: timedOut ? groups.map(() => null) : groups,
      issue: state.issue ?? state.imageIssue, dropped_images: state.dropped,
      ...(state.annotationsOmitted && { annotations_omitted: true as const }),
      render_ms: { page: state.pageMs, legends: (plan?.legends ?? []).map((_, index) => state.times.legends.get(index) ?? null),
        groups: (plan?.groups ?? []).map((_, index) => state.times.groups.get(index) ?? null) },
      duration_ms: Date.now() - started, reused_windows: state.reused,
    };
  };
  const runtime = resolveRuntime();
  const canvasPath = options.canvasPath === undefined ? runtime.canvasPath : options.canvasPath;
  if (!canvasPath) finish("canvas_unavailable");
  else if (!bytes.byteLength || bytes.byteLength > GROUP_EVIDENCE_RENDER.maxInputBytes) finish("render_failed");
  else {
    try {
      const { spawn } = process.getBuiltinModule("node:child_process");
      const heapMb = Math.max(1, Math.min(options.maxHeapMb ?? GROUP_EVIDENCE_RENDER.heapMb, GROUP_EVIDENCE_RENDER.heapMb));
      child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, "-e", CHILD_SCRIPT], {
        stdio: ["pipe", "pipe", "ignore"],
        cwd: process.cwd(),
        // The drawing needs no key, token or server secret.
        env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "development" },
      });
      const running = child;
      arm(0);
      let pending = "";
      let outputBytes = 0;
      const decoder = new TextDecoder();
      running.stdout.on("data", (chunk: Buffer) => {
        if (state.ended) return;
        outputBytes += chunk.byteLength;
        const expected = plan ? plan.legends.length + plan.groups.length : 0;
        if (outputBytes > maxLine * (expected + 4)) return finish("render_failed");
        pending += decoder.decode(chunk, { stream: true });
        if (pending.length > maxLine) return finish("render_failed");
        let end: number;
        while ((end = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          if (!line.startsWith(MARK)) continue;
          let message: ChildMessage;
          try {
            message = JSON.parse(line.slice(MARK.length)) as ChildMessage;
          } catch {
            return finish("render_failed");
          }
          if (message.canvas === false) return finish("canvas_unavailable");
          if (message.failed) return finish("render_failed");
          if (message.issue && message.legend === undefined && message.group === undefined) return finish(message.issue);
          if (message.page_ms !== undefined) {
            state.pageMs = message.page_ms;
            state.annotationsOmitted = message.annotations_omitted === true;
            state.dropped = Math.max(0, Math.floor(message.dropped ?? 0));
          }
          if (message.done) {
            state.reused = Math.max(0, Math.floor(message.reused ?? 0));
            const complete = plan !== null && plan.legends.every((_, index) => state.images.legends.has(index))
              && plan.groups.every((_, index) => state.images.groups.has(index));
            return finish(complete ? null : state.imageIssue ?? "render_failed");
          }
          const kind = message.legend !== undefined ? "legends" as const : message.group !== undefined ? "groups" as const : null;
          const index = message.legend ?? message.group;
          const size = kind === null || !plan ? 0 : plan[kind].length;
          if (kind === null || index === undefined || !Number.isInteger(index) || index < 0 || index >= size) continue;
          if (message.render_ms !== undefined) state.times[kind].set(index, message.render_ms);
          if (message.image) {
            state.images[kind].set(index, message.image);
            // Handed over as drawn: the caller's call may leave before the page's last image.
            try {
              listener?.({ kind, index, image: message.image });
            } catch {
              // A listener's error is the caller's own, never the drawing's.
            }
          } else state.imageIssue ??= message.issue ?? "render_failed";
        }
      });
      running.once("error", () => finish("render_failed"));
      running.once("close", () => finish("render_failed"));
      running.stdin.on("error", () => finish("render_failed"));
      running.stdout.on("error", () => finish("render_failed"));
      const header = JSON.stringify({ ...runtime, canvasPath, page, maxBytes, bytes: bytes.byteLength,
        maxEmbeddedImagePixels: GROUP_EVIDENCE_RENDER.maxEmbeddedImagePixels, windowCache: GROUP_EVIDENCE_RENDER.windowCache });
      running.stdin.write(`${header}\n`);
      // Ready once the child has read the PDF: the caller then computes while the child analyses the page.
      running.stdin.write(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), () => resolveReady());
    } catch {
      finish("render_failed");
    }
  }
  let drawn: Promise<GroupEvidenceImages> | null = null;
  return {
    ready,
    draw(next, onImage) {
      if (drawn) return drawn;
      listener = onImage ?? null;
      plan = { legends: next.legends, groups: next.groups.map((group) => ({ ...group })) };
      arm(plan.legends.length + plan.groups.length);
      if (!state.ended && child) {
        try {
          child.stdin.end(`${JSON.stringify({ legends: plan.legends, groups: plan.groups.map((group) => ({ alias: group.alias, detail: group.detail,
            context: group.context, paths: group.paths })) })}\n`, () => resolveSent());
        } catch {
          finish("render_failed");
        }
      } else resolveSent();
      drawn = ended.then(result);
      return drawn;
    },
    sent: () => (drawn ? sent : Promise.resolve()),
    cancel() {
      finish(state.issue);
    },
  };
}

/**
 * How a page is drawn (TI-704): its processes, and whether they start with its extraction or once it has ended. On a
 * server, one process once the extraction has ended (a process holds up to 1.8 GB on the heaviest development page, the
 * extraction 1.3 GB: a function's memory holds one at a time). In local mode, on the creator's machine, with the
 * extraction: one process per 8 GiB of memory (beside a development server and a browser), two cores left to the job
 * and its extraction, GROUP_EVIDENCE_RENDER.maxSessions at most.
 */
export function groupEvidenceRenderPlan(mode: "server" | "local", machine: { cores: number; memoryBytes: number } = {
  cores: availableParallelism(), memoryBytes: totalmem(),
}): { sessions: number; withExtraction: boolean } {
  if (mode === "server") return { sessions: 1, withExtraction: false };
  return { sessions: Math.max(1, Math.min(GROUP_EVIDENCE_RENDER.maxSessions, machine.cores - 2, Math.floor(machine.memoryBytes / 2 ** 33))),
    withExtraction: true };
}

/** What a window drawn, a window kept and a legend block cost a process, measured on the heaviest development page (about 330, 45 and 80 ms). */
const SHARE_COST = { window: 1, kept: 0.15, legend: 0.25 } as const;
const windowsOf = (group: Pick<GroupImagePlan, "detail" | "context">) => [group.detail.x0, group.detail.y0, group.detail.x1, group.detail.y1,
  group.context.x0, group.context.y0, group.context.x1, group.context.y1].join(" ");

/**
 * The process of each group of a plan, in its order: the groups of one window to the process that draws it (it keeps the
 * window), any other to the least busy one (the first on a tie); the first process draws the `legends` blocks first.
 */
export function renderShares(groups: ReadonlyArray<Pick<GroupImagePlan, "detail" | "context">>, sessions: number, legends = 0): number[] {
  const count = Math.max(1, Math.floor(sessions));
  const load = Array.from({ length: count }, (_, share) => (share === 0 ? legends * SHARE_COST.legend : 0));
  const owner = new Map<string, number>();
  return groups.map((group) => {
    const key = windowsOf(group);
    const known = owner.get(key);
    if (known !== undefined) {
      load[known] += SHARE_COST.kept;
      return known;
    }
    const share = load.indexOf(Math.min(...load));
    owner.set(key, share);
    load[share] += SHARE_COST.window;
    return share;
  });
}

/**
 * A page's drawing split between `sessions` processes (renderShares), each started at once and analysing the page:
 * the same images as one process, each handed over as drawn under its index in the whole plan. One process failing
 * stops the others. One session is startGroupEvidenceRender itself. Never throws.
 */
export function startGroupEvidenceRenders(bytes: Uint8Array, page: number, options: RenderOptions & { sessions?: number } = {}): GroupEvidenceSession {
  const { sessions = 1, ...rest } = options;
  const count = Math.max(1, Math.min(GROUP_EVIDENCE_RENDER.maxSessions, Math.floor(sessions)));
  if (count === 1) return startGroupEvidenceRender(bytes, page, rest);
  const children = Array.from({ length: count }, () => startGroupEvidenceRender(bytes, page, rest));
  const cancel = () => {
    for (const child of children) child.cancel();
  };
  let drawn: Promise<GroupEvidenceImages> | null = null;
  let planned: Promise<void> = Promise.resolve();
  return {
    ready: Promise.all(children.map((child) => child.ready)).then(() => undefined),
    sent: () => planned,
    draw(plan, onImage) {
      if (drawn) return drawn;
      const shares = renderShares(plan.groups, count, plan.legends.length);
      const own = children.map((_, share) => shares.flatMap((owner, index) => (owner === share ? [index] : [])));
      const parts = children.map((child, share) => {
        const legends = share === 0 ? plan.legends : [];
        if (legends.length === 0 && own[share].length === 0) {
          child.cancel();
          return Promise.resolve(null);
        }
        return child.draw({ legends, groups: own[share].map((index) => plan.groups[index]) },
          onImage && ((event) => onImage(event.kind === "legends" ? event : { ...event, index: own[share][event.index] })))
          .then((images) => {
            // A process that fails leaves the page without all its images: the others stop drawing.
            if (images.issue !== null || images.legends.some((image) => image === null) || images.groups.some((image) => image === null)) cancel();
            return images;
          });
      });
      planned = Promise.all(children.map((child) => child.sent?.())).then(() => undefined);
      drawn = Promise.all(parts).then((done): GroupEvidenceImages => {
        const groups: Array<GroupImage | null> = plan.groups.map(() => null);
        const groupsMs: Array<number | null> = plan.groups.map(() => null);
        done.forEach((part, share) => own[share].forEach((index, local) => {
          groups[index] = part?.groups[local] ?? null;
          groupsMs[index] = part?.render_ms.groups[local] ?? null;
        }));
        const pages = done.flatMap((part) => (part?.render_ms.page === null || part === null ? [] : [part.render_ms.page]));
        return {
          legends: plan.legends.map((_, index) => done[0]?.legends[index] ?? null), groups,
          issue: done.find((part) => part !== null && part.issue !== null)?.issue ?? null,
          dropped_images: Math.max(0, ...done.map((part) => part?.dropped_images ?? 0)),
          ...(done.some(part => part?.annotations_omitted) && { annotations_omitted: true as const }),
          render_ms: { page: pages.length ? Math.max(...pages) : null, legends: plan.legends.map((_, index) => done[0]?.render_ms.legends[index] ?? null),
            groups: groupsMs },
          duration_ms: Math.max(0, ...done.map((part) => part?.duration_ms ?? 0)),
          reused_windows: done.reduce((total, part) => total + (part?.reused_windows ?? 0), 0),
        };
      });
      return drawn;
    },
    cancel,
  };
}
