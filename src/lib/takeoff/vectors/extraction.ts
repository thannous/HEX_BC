import "server-only";

import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { z } from "zod";

import { withCadPage, type CadView } from "@/lib/takeoff/vectors/cad-page";
import { NEAR_WHITE } from "@/lib/takeoff/vectors/colors";
import { PDF_PATH_GRID_STEPS_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import {
  decodeGlyphIndexTexts, GLYPH_INDEX_FONT_LIMITS, GLYPH_INDEX_TEXT_MAX, glyphIndexFont,
} from "@/lib/takeoff/vectors/glyph-index-text";

// Server extraction of one PDF page's vectors (TI-662 step 1): the stroked
// paths, their style and layer, and the text with positions. pdfjs-dist legacy
// runs in a separate process that is killed at the deadline (15 s per page,
// native decoding included): a page past it fails explicitly, never measured
// from a partial reading. The process gets no environment but PATH and
// NODE_ENV, reads the PDF from a pipe and writes one JSON line.
// pdfjs 6.4 semantics the walk relies on:
// - a path is OPS.constructPath [paintOp, [Float32Array | null], minMax]; the
//   buffer holds DrawOPS (not exported): 0 moveTo, 1 lineTo, 2 curveTo,
//   3 quadraticCurveTo, 4 closePath. Only stroke painting ops are measured
//   (stroke, closeStroke, fillStroke, eoFillStroke, closeFillStroke,
//   closeEOFillStroke). The symbol reader may also ask for small closed fills. Neither path measures clipping;
// - a closed stroked subpath is flagged as drawn over its own fill (TI-751: a pipe exported as a filled polygon
//   and its outline) when its paint also fills it (fillStroke family, at ca above 0), or when an earlier fill-only
//   paint (f, f*), printed (no hidden level, ca above 0, outside a group painted at ca 0) and shown whole by its clip,
//   drew a subpath with the same bounding box to FILL_MATCH_PT. A pattern fill is a fill. Only the last FILL_MEMORY fill subpaths are
//   remembered. A stroke a clip cuts into open pieces is neither closed nor flagged;
// - only the visible page is read: the viewport is the CropBox (pdfjs's
//   page.view), and what the drawing holds outside it (a stroke crossing its
//   edge, a cartouche cropped off the sheet) is not printed. Strokes are cut to
//   it; getTextContent already leaves out a text whose origin lies outside it;
// - a clip is OPS.clip or OPS.eoClip right before the constructPath of its
//   path; it applies after that path is painted, follows save / restore, and a
//   form's BBox clips its content. Strokes are cut to the clip within the page
//   (a rectangle exactly, another clip shape by its bounding box); a subpath
//   inside it, to the 0.01 pt of the rounding, is kept as drawn;
// - image coverage is the union of the image footprints inside the clip, read
//   on a 256 x 256 grid of the page; an image under a marked content that the
//   default configuration hides (config.isVisible, pdfjs's own canvas rule:
//   every open level must be shown) is counted but covers nothing;
// - coordinates are in the current user space: the CTM follows save, restore,
//   transform and paintFormXObjectBegin (its matrix) / paintFormXObjectEnd,
//   then page.getViewport({ scale: 1 }).transform, which includes userUnit and
//   /Rotate. Page space is in points of the sheet (1/72 in), y down;
// - the line width and dash also come from setGState (LW, D); every colour
//   space reaches the list as setStrokeRGBColor with a hex string, a pattern as
//   setStrokeColorN (kept as « pattern »);
// - opacity comes from setGState too (CA for strokes, ca for fills and
//   images): a stroke at CA 0 is not printed and not extracted, though its path
//   still clips (W S); an image at ca 0 covers nothing. A transparency group
//   form arrives as beginGroup [{ matrix, bbox, … }] … endGroup around its
//   paintFormXObjectBegin (whose bbox is then null): its BBox clips it, and,
//   as pdfjs's canvas does, a group painted at ca 1 that needs no isolation
//   keeps the alpha in force, while any other group resets CA and ca to 1
//   for its content and is painted at the outer ca (nothing printed at 0);
//   the group form of a soft mask is never painted;
// - layers: beginMarkedContentProps is ["OC", { type, id }], ["OC", { type:
//   "OCMD" }] without id or ["OC", null]; the id is a key of
//   getOptionalContentConfig(). Every beginMarkedContent* pushes (OC or not),
//   endMarkedContent pops; a path belongs to the innermost OC with an id; an
//   image XObject's or a form's /OC arrives as such a marked content around it;
//   a stroke an outer level hides (an ON layer nested in an OFF one, an OCMD of
//   an OFF layer) is not printed and not extracted; a stroke of a layer that is
//   itself OFF is kept in that layer's group, which the page model never measures;
// - getOperatorList({ annotationMode: AnnotationMode.DISABLE }); no
//   disableWorker (removed in 6.x): the legacy build runs its fake worker in
//   the process.
// Curves are flattened (2 to 16 chords by size). Points are rounded to 0.01 pt;
// a printed stroke with a coordinate that is not finite or beyond 10^7 pt fails
// the page, even outside the crop. pdfjs stops at a content error
// (stopAtErrors) instead of returning what it read.

// 6 (TI-751): a closed stroke drawn over its own fill is flagged (closed value 2, VectorPath.filled).
// 7: the texts of a font embedded without its character table are given back their characters (glyph-index-text.ts).
// 8: mark a subpath cut by the clip, so a gap there is never mistaken for a pipe crossing.
export const VECTOR_EXTRACTION_VERSION = 8;
export const VECTOR_EXTRACTION_TIMEOUT_MS_PER_PAGE = 15_000;
/** V8 heap of the extraction process, measured on the heaviest plans of the bench (TI-662 load criterion). */
export const VECTOR_EXTRACTION_HEAP_MB = 1536;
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
/** Fill-only subpaths remembered to flag a closed stroke drawn over its own fill: the last ones painted. */
const FILL_MEMORY = 20_000;
/** A fill and a closed stroke whose bounding boxes agree to this distance (pt) on every side are one ring. */
const FILL_MATCH_PT = 0.05;

// The worker source exceeds Windows' command line limit. On Windows, node -
// reads only our script on stdin. fd 3 remains IPC and fd 4 carries the PDF.
const SCRIPT_ON_STDIN = process.platform === "win32";
/**
 * The two sides of pdfjs run in this one process and still exchange structured clones, as between two threads: on an A0
 * plan, half of the reading was spent copying its list of operators. This port hands a block of that list over as it
 * is. pdfjs empties the two arrays it has just sent and fills them again, so these are copied; the values they hold are
 * never written again. Everything else is cloned as pdfjs expects. extraction.test.ts compares the operators read
 * through this port with those of pdfjs's own, whatever its version.
 */
export const IN_PROCESS_PORT_SOURCE = String.raw`() => {
  const listeners = new Set();
  const delivered = Promise.resolve();
  return {
    postMessage(message, transfer) {
      const block = message.chunk;
      const data = Array.isArray(block?.fnArray) && Array.isArray(block.argsArray)
        ? { ...message, chunk: { ...block, fnArray: block.fnArray.slice(), argsArray: block.argsArray.slice() } }
        : structuredClone(message, transfer ? { transfer } : undefined);
      delivered.then(() => { for (const listener of listeners) listener({ data }); });
    },
    addEventListener(name, listener, options) {
      listeners.add(listener);
      options?.signal?.addEventListener("abort", () => listeners.delete(listener), { once: true });
    },
    removeEventListener(name, listener) { listeners.delete(listener); },
  };
}`;
const VECTOR_EXTRACTION_SCRIPT = String.raw`
const input = JSON.parse(process.argv[${SCRIPT_ON_STDIN ? 2 : 1}]);
const write = (message) => process.stdout.write("${MARKER}" + JSON.stringify(message) + "\n");
async function openDocument() {
  const bytes = require("node:fs").readFileSync(${SCRIPT_ON_STDIN ? 4 : 0});
  const [pdfjs, { WorkerMessageHandler }] = await Promise.all([import(input.pdfUrl), import(input.workerUrl)]);
  const port = (${IN_PROCESS_PORT_SOURCE})();
  WorkerMessageHandler.initializeFromPort(port);
  // Give pdfjs the exact input buffer. Small, pooled Buffers stay isolated.
  const data = bytes.byteLength === bytes.buffer.byteLength ? new Uint8Array(bytes.buffer) : new Uint8Array(bytes);
  const task = pdfjs.getDocument({ data, worker: new pdfjs.PDFWorker({ port, verbosity: 0 }), standardFontDataUrl: input.packageRoot + "/standard_fonts/",
    cMapUrl: input.packageRoot + "/cmaps/", cMapPacked: true, wasmUrl: input.packageRoot + "/wasm/", iccUrl: input.packageRoot + "/iccs/",
    useWorkerFetch: false, isEvalSupported: false, enableScripting: false, useSystemFonts: false, verbosity: 0, stopAtErrors: true,
    // For a font whose texts hold control characters (glyph-index-text.ts): the widths it declares, the code and the
    // character of each glyph shown, and the font file, which pdfjs would otherwise drop once the font is loaded.
    fontExtraProperties: true });
  return { pdfjs, pdf: await task.promise };
}
let document;
async function read({ page: pageNumber, includeFilledSymbols }) {
  const { pdfjs, pdf } = await (document ??= openDocument());
  const { OPS, Util, AnnotationMode } = pdfjs;
  if (pageNumber < 1 || pageNumber > pdf.numPages) throw new Error("page " + pageNumber + " out of 1.." + pdf.numPages);
  const page = await pdf.getPage(pageNumber);
  try {
    const viewport = page.getViewport({ scale: 1 });
    const config = await pdf.getOptionalContentConfig();
    const layers = [];
    for (const [id, group] of config) layers.push({ id: String(id), name: String(group.name ?? ""), visible: group.visible !== false });
    const offLayers = new Set(layers.filter((entry) => !entry.visible).map((entry) => entry.id));
    const t0 = performance.now();
    const ops = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
    const t1 = performance.now();
    const STROKE = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
    const FILL = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
    const evenOdd = new Set([OPS.eoFill, OPS.eoFillStroke, OPS.closeEOFillStroke]);
    const nearWhite = (color) => {
      const rgb = Number.parseInt(color.slice(1), 16);
      const r = (rgb >> 16) / 255, g = ((rgb >> 8) & 255) / 255, b = (rgb & 255) / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b), lightness = (max + min) / 2;
      const limits = ${JSON.stringify(NEAR_WHITE)};
      const saturation = max === min ? 0 : (max - min) / (lightness > 0.5 ? 2 - max - min : max + min);
      return lightness >= limits.whiteLightness || (lightness >= limits.lightness && saturation < limits.saturation);
    };
    const IMAGE = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject]);
    const vt = viewport.transform;
    // clip: the visible box in page space ([x0, y0, x1, y1], y down), the page itself (the CropBox) at first. A
    // rectangular clip is exact; any other clip path is taken as its bounding box (what lies outside is never printed).
    const PAGE = [0, 0, viewport.width, viewport.height];
    const EDGE = 0.01;
    // clear: inside a transparency group painted at ca 0, where nothing is printed.
    let state = { ctm: [1, 0, 0, 1, 0, 0], color: "#000000", pattern: false, fillColor: "#000000", fillPattern: false, width: 1, dash: null, clip: PAGE, strokeAlpha: 1, fillAlpha: 1, clear: false, font: null };
    // What each font shows (glyph-index-text.ts): for each code under 256, the character of the font file pdfjs draws
    // (-1 when one code draws two), and whether every glyph came with its own code as its character.
    const fontShows = new Map();
    let pendingClip = false;
    // The bounding boxes of the last FILL_MEMORY printed fill-only subpaths, bucketed by the point of their
    // corner (x0, y0), oldest first in each bucket.
    const FILL_MEMORY = ${FILL_MEMORY}, FILL_MATCH_PT = ${FILL_MATCH_PT};
    const fillBuckets = new Map();
    const fillOrder = [];
    let fillOldest = 0;
    const fillKey = (x, y) => Math.floor(x) + ":" + Math.floor(y);
    const rememberFill = (box) => {
      if (!box.every(Number.isFinite)) return;
      const key = fillKey(box[0], box[1]);
      const bucket = fillBuckets.get(key);
      if (bucket) bucket.push(box); else fillBuckets.set(key, [box]);
      fillOrder.push(key);
      if (fillOrder.length - fillOldest > FILL_MEMORY) {
        const old = fillOrder[fillOldest++], oldBucket = fillBuckets.get(old);
        oldBucket.shift();
        if (!oldBucket.length) fillBuckets.delete(old);
        if (fillOldest >= FILL_MEMORY) { fillOrder.splice(0, fillOldest); fillOldest = 0; }
      }
    };
    const overFill = (box) => {
      const xs = new Set([Math.floor(box[0] - FILL_MATCH_PT), Math.floor(box[0] + FILL_MATCH_PT)]);
      const ys = new Set([Math.floor(box[1] - FILL_MATCH_PT), Math.floor(box[1] + FILL_MATCH_PT)]);
      for (const x of xs) for (const y of ys) {
        for (const other of fillBuckets.get(x + ":" + y) || []) {
          if (Math.abs(other[0] - box[0]) <= FILL_MATCH_PT && Math.abs(other[1] - box[1]) <= FILL_MATCH_PT
            && Math.abs(other[2] - box[2]) <= FILL_MATCH_PT && Math.abs(other[3] - box[3]) <= FILL_MATCH_PT) return true;
        }
      }
      return false;
    };
    const GRID = 256;
    const covered = new Uint8Array(GRID * GRID);
    const intersect = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
    const inRange = (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) throw new Error("coordinate out of range");
    };
    const boxOf = (coords) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let k = 0; k < coords.length; k += 2) {
        x0 = Math.min(x0, coords[k]); x1 = Math.max(x1, coords[k]); y0 = Math.min(y0, coords[k + 1]); y1 = Math.max(y1, coords[k + 1]);
      }
      return [x0, y0, x1, y1];
    };
    // Liang-Barsky: the part of a segment inside the box, or null.
    const clipSegment = (x0, y0, x1, y1, b) => {
      let t0 = 0, t1 = 1;
      const dx = x1 - x0, dy = y1 - y0;
      const p = [-dx, dx, -dy, dy], q = [x0 - b[0], b[2] - x0, y0 - b[1], b[3] - y0];
      for (let k = 0; k < 4; k++) {
        if (p[k] === 0) { if (q[k] < 0) return null; continue; }
        const r = q[k] / p[k];
        if (p[k] < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
      }
      return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy, t0 > 0, t1 < 1];
    };
    // A fill rule acts on a whole paint operation. Merge matching closed outlines first so
    // they contribute their net parity or winding to both their own edge and nested contours.
    const mergeCoincidentContours = (contours, even, compare) => {
      const byBounds = new Map();
      const groups = [];
      const snap = (value) => Math.round(value * 1e6);
      const samePoint = (a, b) => a && a[0] === b[0] && a[1] === b[1];
      const isSubdivision = (a, b, c) => {
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const nextX = c[0] - b[0], nextY = c[1] - b[1];
        return dx * nextY === dy * nextX && dx * nextX + dy * nextY > 0;
      };
      const outline = (coords) => {
        const vertices = [];
        for (let k = 0; k < coords.length; k += 2) {
          const point = [snap(coords[k]), snap(coords[k + 1])];
          if (samePoint(vertices.at(-1), point)) continue;
          while (vertices.length >= 2 && isSubdivision(vertices.at(-2), vertices.at(-1), point)) vertices.pop();
          vertices.push(point);
        }
        if (samePoint(vertices.at(-1), vertices[0])) vertices.pop();
        // The contour can start in the middle of an edge, wherever the PDF moved first.
        let start = 0;
        while (vertices.length - start > 2) {
          if (isSubdivision(vertices.at(-2), vertices.at(-1), vertices[start])) vertices.pop();
          else if (isSubdivision(vertices.at(-1), vertices[start], vertices[start + 1])) start++;
          else break;
        }
        return vertices.slice(start).map(([x, y]) => x + ":" + y);
      };
      const orientation = (a, b) => {
        const length = a.length;
        if (length !== b.length) return 0;
        for (let start = 0; start < length; start++) {
          compare();
          if (a[0] !== b[start]) continue;
          for (const step of [1, -1]) {
            let at = 1;
            for (; at < length; at++) {
              compare();
              if (a[at] !== b[(start + step * at + length) % length]) break;
            }
            if (at === length) return step;
          }
        }
        return 0;
      };
      for (const contour of contours) {
        const key = contour.box.map(snap).join(":");
        const bucket = byBounds.get(key) || [];
        let relative = 0;
        const same = bucket.find((other) => {
          compare();
          contour.outline ??= outline(contour.coords);
          other.outline ??= outline(other.coords);
          relative = orientation(other.outline, contour.outline);
          return relative !== 0;
        });
        if (same) {
          same.winding += relative;
          same.copies += 1;
          if (!same.strokePath.closed && contour.strokePath.closed) same.strokePath = contour.strokePath;
        } else {
          contour.copies = 1;
          // The signed count is relative to the first contour's traversal.
          contour.winding = 1;
          bucket.push(contour);
          byBounds.set(key, bucket);
          groups.push(contour);
        }
      }
      const painted = [], cancelled = [];
      for (const contour of groups) {
        const weight = even ? contour.copies % 2 : contour.winding;
        if (weight === 0) cancelled.push(contour.strokePath);
        else painted.push({ ...contour, direction: contour.direction * weight });
      }
      return { painted, cancelled };
    };
    const stack = [];
    const marked = [];
    // Whether each open marked content is shown: an OC as the default configuration says (an OCMD by its policy or
    // expression), any other mark always. Content is printed only when every open level is shown.
    const shown = [];
    const groupIndex = new Map();
    let lastStyle = [], lastGroup;
    const groups = [];
    const pathRuns = [];
    let points = new Float32Array(1 << 16);
    let used = 0;
    const counts = { operators: ops.fnArray.length, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0 };
    const push = (x, y) => {
      inRange(x, y);
      if (used + 2 > points.length) {
        if (points.length >= input.maxPoints * 2) throw new Error("point budget");
        const next = new Float32Array(Math.min(points.length * 2, input.maxPoints * 2));
        next.set(points); points = next;
      }
      points[used++] = Math.round(x * ${PDF_PATH_GRID_STEPS_PER_POINT}) / ${PDF_PATH_GRID_STEPS_PER_POINT};
      points[used++] = Math.round(y * ${PDF_PATH_GRID_STEPS_PER_POINT}) / ${PDF_PATH_GRID_STEPS_PER_POINT};
    };
    const dashOf = (array, phase) => (array && array.length ? Array.from(array).map((v) => Math.round(v * 100) / 100).join(",") + "@" + Math.round((phase || 0) * 100) / 100 : null);
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i], args = ops.argsArray[i];
      switch (fn) {
        case OPS.save: stack.push({ ...state }); break;
        case OPS.restore: if (stack.length) state = stack.pop(); break;
        case OPS.transform: state.ctm = Util.transform(state.ctm, args); break;
        case OPS.paintFormXObjectBegin: {
          stack.push({ ...state });
          if (args[0]) state.ctm = Util.transform(state.ctm, args[0]);
          // The form's BBox, in its own space, clips its content.
          const bbox = args[1];
          if (bbox && bbox.length === 4) {
            const f = Util.transform(vt, state.ctm);
            const corners = [];
            for (const [x, y] of [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[2], bbox[3]], [bbox[0], bbox[3]]]) corners.push(f[0] * x + f[2] * y + f[4], f[1] * x + f[3] * y + f[5]);
            state.clip = intersect(state.clip, boxOf(corners));
          }
          break;
        }
        case OPS.beginGroup: {
          const group = args[0] || {};
          stack.push({ ...state });
          if (group.bbox && group.bbox.length === 4) {
            const f = Util.transform(Util.transform(vt, state.ctm), group.matrix || [1, 0, 0, 1, 0, 0]);
            const b = group.bbox, corners = [];
            for (const [x, y] of [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]]) corners.push(f[0] * x + f[2] * y + f[4], f[1] * x + f[3] * y + f[5]);
            state.clip = intersect(state.clip, boxOf(corners));
          }
          // A soft mask's group form (/SMask /G) is only ever used as a mask: pdfjs's canvas never paints it.
          if (group.smask) state.clear = true;
          const simple = (!group.needsIsolation || (!group.isolated && !group.hasSoftMask)) && !group.knockout && !group.isGray && state.fillAlpha === 1;
          if (!simple) {
            if (!(state.fillAlpha > 0)) state.clear = true;
            state.strokeAlpha = 1; state.fillAlpha = 1;
          }
          break;
        }
        case OPS.endGroup: if (stack.length) state = stack.pop(); break;
        case OPS.clip: case OPS.eoClip: pendingClip = true; break;
        case OPS.paintFormXObjectEnd: if (stack.length) state = stack.pop(); break;
        case OPS.setFont: state.font = typeof args[0] === "string" ? args[0] : null; break;
        case OPS.showText: {
          if (!state.font || !Array.isArray(args[0])) break;
          let seen = fontShows.get(state.font);
          if (!seen) { seen = { draws: {}, codeAsText: true }; fontShows.set(state.font, seen); }
          for (const glyph of args[0]) {
            if (!glyph || typeof glyph !== "object") continue;
            const code = glyph.originalCharCode, char = typeof glyph.fontChar === "string" ? glyph.fontChar.codePointAt(0) : undefined;
            if (typeof code !== "number" || glyph.unicode !== String.fromCharCode(code)) { seen.codeAsText = false; continue; }
            if (code >= 256) continue;
            const drawn = char === undefined ? -1 : char;
            seen.draws[code] = seen.draws[code] === undefined || seen.draws[code] === drawn ? drawn : -1;
          }
          break;
        }
        case OPS.setLineWidth: state.width = args[0]; break;
        case OPS.setDash: state.dash = dashOf(args[0], args[1]); break;
        case OPS.setGState:
          for (const [key, value] of args[0]) {
            if (key === "LW") state.width = value;
            else if (key === "D") state.dash = dashOf(value[0], value[1]);
            else if (key === "CA") state.strokeAlpha = Number(value);
            else if (key === "ca") state.fillAlpha = Number(value);
            // An ExtGState /Font sets the font without a setFont operator.
            else if (key === "Font" && Array.isArray(value)) state.font = typeof value[0] === "string" ? value[0] : null;
          }
          break;
        case OPS.setStrokeRGBColor: state.color = String(args[0]).toLowerCase(); state.pattern = false; break;
        case OPS.setStrokeColorN: state.pattern = true; break;
        case OPS.setFillRGBColor: state.fillColor = String(args[0]).toLowerCase(); state.fillPattern = false; break;
        case OPS.setFillColorN: state.fillPattern = true; break;
        case OPS.beginMarkedContent: marked.push(undefined); shown.push(true); break;
        case OPS.beginMarkedContentProps:
          marked.push(args[0] === "OC" ? (args[1] && args[1].id !== undefined && args[1].id !== null ? String(args[1].id) : null) : undefined);
          shown.push(args[0] !== "OC" || config.isVisible(args[1]));
          break;
        case OPS.endMarkedContent: marked.pop(); shown.pop(); break;
        case OPS.constructPath: {
          const paint = args[0];
          // The clip (W) named before this path applies after it is painted.
          const clipping = pendingClip;
          pendingClip = false;
          if (paint === OPS.endPath) counts.clipPaths++;
          const strokeOperation = STROKE.has(paint);
          if (strokeOperation) counts.strokePaths++;
          else if (FILL.has(paint)) counts.fillPaths++;
          const visibleStroke = strokeOperation && state.strokeAlpha > 0;
          const lightStroke = includeFilledSymbols && visibleStroke && !state.pattern && nearWhite(state.color);
          // Symbol matching uses filled interiors for both f and B. A light interior with a dark border is still an outline.
          const filled = includeFilledSymbols && FILL.has(paint) && !state.fillPattern && state.fillAlpha > 0
            && (!nearWhite(state.fillColor) || !visibleStroke || lightStroke);
          const stroked = visibleStroke && !filled;
          // A printed fill-only paint: its subpaths may lie under a closed stroke drawn after it (TI-751).
          const fillUnder = FILL.has(paint) && !strokeOperation && state.fillAlpha > 0 && !state.clear && !shown.includes(false);
          const buffer = args[1] && args[1][0];
          if (!buffer || (!stroked && !filled && !clipping && !fillUnder)) break;
          const m = Util.transform(vt, state.ctm);
          const tx = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
          // Subpaths in page space, with curves flattened.
          const subpaths = [];
          let current = null, cx = 0, cy = 0, sx = 0, sy = 0;
          const end = (closed) => {
            if (current && current.length >= 4) subpaths.push({ coords: current, closed });
            current = null;
          };
          for (let j = 0; j < buffer.length;) {
            const op = buffer[j++];
            if (op === 0) {
              end(false);
              [cx, cy] = tx(buffer[j++], buffer[j++]); sx = cx; sy = cy; current = [cx, cy];
            } else if (op === 1) {
              if (!current) current = [cx, cy];
              [cx, cy] = tx(buffer[j++], buffer[j++]); current.push(cx, cy);
            } else if (op === 2 || op === 3) {
              if (!current) current = [cx, cy];
              const p1 = tx(buffer[j++], buffer[j++]);
              const p2 = tx(buffer[j++], buffer[j++]);
              const p3 = op === 2 ? tx(buffer[j++], buffer[j++]) : null;
              const last = p3 || p2;
              const hull = Math.hypot(p1[0] - cx, p1[1] - cy) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) + (p3 ? Math.hypot(p3[0] - p2[0], p3[1] - p2[1]) : 0);
              // Keep the symbol geometry consistent across paint operators and scales.
              const steps = includeFilledSymbols ? 8 : Math.max(2, Math.min(16, Math.ceil(hull / 2)));
              for (let k = 1; k <= steps; k++) {
                const t = k / steps, u = 1 - t;
                const x = p3 ? u * u * u * cx + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0] : u * u * cx + 2 * u * t * p1[0] + t * t * p2[0];
                const y = p3 ? u * u * u * cy + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1] : u * u * cy + 2 * u * t * p1[1] + t * t * p2[1];
                current.push(x, y);
              }
              cx = last[0]; cy = last[1];
            } else if (op === 4) {
              if (current) { current.push(sx, sy); cx = sx; cy = sy; end(true); }
            } else {
              throw new Error("DrawOPS " + op);
            }
          }
          end(false);
          const insideClip = (own) => {
            const box = state.clip;
            return own[0] >= box[0] - EDGE && own[1] >= box[1] - EDGE && own[2] <= box[2] + EDGE && own[3] <= box[3] + EDGE;
          };
          // Only a fill its clip shows whole lies under a stroke of its ring: one it hides or cuts covers none or part of it.
          if (fillUnder) for (const sub of subpaths) {
            const box = boxOf(sub.coords);
            if (insideClip(box)) rememberFill(box);
          }
          if (stroked || filled) {
            const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
            let layer = null;
            for (let k = marked.length - 1; k >= 0; k--) if (marked[k] !== undefined) { layer = marked[k]; if (layer !== null) break; }
            // Hidden by an outer level (pdfjs's canvas paints only when every open level is shown), and not as an OFF
            // layer's own stroke; or fully transparent (CA 0). Either way the path still clips what follows.
            if ((shown.includes(false) && (layer === null || !offLayers.has(layer))) || state.clear) {
              if (clipping) { const all = subpaths.flatMap((sub) => sub.coords); if (all.length >= 2) state.clip = intersect(state.clip, boxOf(all)); }
              break;
            }
            const strokeWidth = Math.round(state.width * scale * 100) / 100;
            const strokeColor = state.pattern ? "pattern" : state.color;
            // The stroke and either paint of a small compound fill use independent groups.
            // closed: 0 open, 1 closed, 2 closed and drawn over its own fill, 3..5 open with 2 + the cut-end mask (start 1, end 2).
            const emit = (coords, closed, isFill = false, knockout = false, ambiguousFill = false, compoundFill = null, fillRule = null) => {
              if (coords.length < 4) return;
              const width = isFill ? 0 : strokeWidth;
              const color = isFill ? state.fillColor : strokeColor;
              const dash = isFill ? null : state.dash;
              // Most strokes follow one of their own group: its key is only written when something of it changed.
              const style = [layer, color, width, dash, isFill, knockout, ambiguousFill, compoundFill, fillRule];
              let group = style.every((value, index) => value === lastStyle[index]) ? lastGroup : undefined;
              const key = group === undefined ? JSON.stringify(style) : "";
              group ??= groupIndex.get(key);
              if (group === undefined) {
                group = groups.length;
                groupIndex.set(key, group);
                groups.push({ layer, color, width, dash, ...(isFill ? { fill: true } : {}), ...(knockout ? { knockout: true } : {}), ...(ambiguousFill ? { ambiguousFill: true } : {}), ...(compoundFill === null ? {} : { compoundFill }), ...(fillRule === null ? {} : { fillRule }) });
              }
              lastStyle = style;
              lastGroup = group;
              const begin = used / 2;
              for (let k = 0; k < coords.length; k += 2) push(coords[k], coords[k + 1]);
              // The vertices of successive paths are contiguous. A run carries
              // [group, repetitions, vertex count per path, end flags].
              const prev = pathRuns.length - 4, count = used / 2 - begin, flags = Number(closed);
              if (prev >= 0 && pathRuns[prev] === group && pathRuns[prev + 2] === count && pathRuns[prev + 3] === flags) {
                pathRuns[prev + 1]++;
              } else pathRuns.push(group, 1, count, flags);
            };
            // The fill of this paint lies under its own stroke; a fill-only paint before it under a stroke of its ring.
            const ownFill = FILL.has(paint) && state.fillAlpha > 0;
            const closedFlag = (sub) => (!sub.closed ? 0 : ownFill || overFill(sub.box) ? 2 : 1);
            const isSmallFill = (own) => own[2] - own[0] <= 64 && own[3] - own[1] <= 64 && insideClip(own);
            const bounded = subpaths.map((sub) => {
              for (let k = 0; k < sub.coords.length; k += 2) inRange(sub.coords[k], sub.coords[k + 1]);
              return { ...sub, box: boxOf(sub.coords) };
            });
            const strokeSubpaths = stroked ? bounded : [];
            if (filled) {
              const det = m[0] * m[3] - m[1] * m[2];
              const canCover = lightStroke && state.strokeAlpha === 1 && state.dash === null && det !== 0;
              const strokeCoversFill = (sub) => {
                if (!canCover || !sub.strokePath.closed || sub.coords.length !== 10) return false;
                // The stroke width is in the path's own coordinates. Check closed rectangles there,
                // where inward strokes from the two long sides meet once width reaches the short side.
                const coords = [];
                for (let k = 0; k < sub.coords.length; k += 2) {
                  const dx = sub.coords[k] - m[4], dy = sub.coords[k + 1] - m[5];
                  coords.push((m[3] * dx - m[2] * dy) / det, (m[0] * dy - m[1] * dx) / det);
                }
                const [x0, y0, x1, y1] = boxOf(coords);
                const w = x1 - x0, h = y1 - y0, epsilon = 1e-7;
                if (Math.min(w, h) > state.width + epsilon) return false;
                for (let k = 2; k < coords.length; k += 2) {
                  const dx = Math.abs(coords[k] - coords[k - 2]), dy = Math.abs(coords[k + 1] - coords[k - 1]);
                  const horizontal = dy <= epsilon && Math.abs(dx - w) <= epsilon;
                  const vertical = dx <= epsilon && Math.abs(dy - h) <= epsilon;
                  if (!horizontal && !vertical) return false;
                }
                return true;
              };
              const even = evenOdd.has(paint);
              let comparisonBudget = 2_000_000;
              const compare = () => {
                if (--comparisonBudget < 0) throw new Error("filled contour budget");
              };
              const boundedContours = [];
              for (const sub of bounded) {
                const coords = sub.closed ? sub.coords : [...sub.coords, sub.coords[0], sub.coords[1]];
                let area = 0;
                for (let k = 2; k < coords.length; k += 2) {
                  area += coords[k - 2] * coords[k + 1] - coords[k] * coords[k - 1];
                }
                // A crossed bow-tie can be filled even when the two loops' signed areas cancel.
                let direction = Math.sign(area);
                for (let k = 4; k < coords.length && direction === 0; k += 2) {
                  const dx1 = coords[k - 2] - coords[0], dy1 = coords[k - 1] - coords[1];
                  const dx2 = coords[k] - coords[0], dy2 = coords[k + 1] - coords[1];
                  if (dx1 * dy2 !== dx2 * dy1) direction = 1;
                }
                if (direction !== 0) boundedContours.push({ ...sub, coords, strokePath: sub, direction });
                // A line has no fill. Keep the stroke's actual geometry without the fill's implicit closure.
                else if (visibleStroke && !lightStroke) strokeSubpaths.push(sub);
              }
              const { painted: contours, cancelled } = mergeCoincidentContours(boundedContours, even, compare);
              // The fill rule acts on fills alone. A combined paint still strokes a cancelled outline.
              if (visibleStroke && !lightStroke) {
                for (const sub of cancelled) strokeSubpaths.push(sub);
              }
              const covered = new Set(contours.filter(strokeCoversFill));
              const bins = new Map(), large = [], cell = 64;
              for (const outer of contours) {
                const b = outer.box;
                if (b[2] - b[0] > cell || b[3] - b[1] > cell) { large.push(outer); continue; }
                for (let x = Math.floor(b[0] / cell); x <= Math.floor(b[2] / cell); x++) {
                  for (let y = Math.floor(b[1] / cell); y <= Math.floor(b[3] / cell); y++) {
                    const key = x + ":" + y;
                    const bucket = bins.get(key) || [];
                    bucket.push(outer);
                    bins.set(key, bucket);
                  }
                }
              }
              const cross = (x1, y1, x2, y2) => x1 * y2 - y1 * x2;
              const selfIntersects = (coords) => {
                for (let k = 2; k < coords.length; k += 2) {
                  const dx = coords[k] - coords[k - 2], dy = coords[k + 1] - coords[k - 1];
                  if (dx === 0 && dy === 0) continue;
                  for (let j = k + 4; j < coords.length; j += 2) {
                    if (k === 2 && j === coords.length - 2) continue;
                    compare();
                    const ex = coords[j] - coords[j - 2], ey = coords[j + 1] - coords[j - 1];
                    const x = coords[j - 2] - coords[k - 2], y = coords[j - 1] - coords[k - 1];
                    const determinant = cross(dx, dy, ex, ey);
                    if (determinant !== 0) {
                      const alongFirst = cross(x, y, ex, ey) / determinant;
                      const alongSecond = cross(x, y, dx, dy) / determinant;
                      const insideFirst = alongFirst > 0 && alongFirst < 1;
                      const insideSecond = alongSecond > 0 && alongSecond < 1;
                      if ((insideFirst && alongSecond >= 0 && alongSecond <= 1)
                        || (insideSecond && alongFirst >= 0 && alongFirst <= 1)) return true;
                    } else if (cross(dx, dy, x, y) === 0) {
                      const useX = Math.abs(dx) >= Math.abs(dy);
                      const start = useX ? x / dx : y / dy;
                      const end = start + (useX ? ex / dx : ey / dy);
                      if (Math.max(0, Math.min(start, end)) < Math.min(1, Math.max(start, end))) return true;
                    }
                  }
                }
                return false;
              };
              const OUTSIDE = 1, ON_BOUNDARY = 2, INSIDE = 4;
              const pointPosition = (coords, x, y) => {
                const edgeEpsilon = 1e-7;
                let inside = false;
                for (let k = 2; k < coords.length; k += 2) {
                  compare();
                  const x1 = coords[k - 2], y1 = coords[k - 1], x2 = coords[k], y2 = coords[k + 1];
                  const dx = x2 - x1, dy = y2 - y1;
                  if (x >= Math.min(x1, x2) - edgeEpsilon && x <= Math.max(x1, x2) + edgeEpsilon
                    && y >= Math.min(y1, y2) - edgeEpsilon && y <= Math.max(y1, y2) + edgeEpsilon
                    && Math.abs(cross(dx, dy, x - x1, y - y1)) <= edgeEpsilon * Math.hypot(dx, dy)) return ON_BOUNDARY;
                  if ((y1 > y) !== (y2 > y) && x < x1 + dx * (y - y1) / dy) inside = !inside;
                }
                return inside ? INSIDE : OUTSIDE;
              };
              const outlinePosition = (candidate, boundary) => {
                let position = 0;
                for (let k = 2; k < candidate.length; k += 2) {
                  const x = candidate[k - 2], y = candidate[k - 1];
                  const dx = candidate[k] - x, dy = candidate[k + 1] - y;
                  if (dx === 0 && dy === 0) continue;
                  const cuts = [0, 1];
                  // A segment can leave a concave outline even when both its ends are inside.
                  for (let j = 2; j < boundary.length; j += 2) {
                    compare();
                    const bx = boundary[j - 2], by = boundary[j - 1];
                    const ex = boundary[j] - bx, ey = boundary[j + 1] - by;
                    const determinant = cross(dx, dy, ex, ey);
                    if (determinant === 0) continue;
                    const alongInner = cross(bx - x, by - y, ex, ey) / determinant;
                    const alongOuter = cross(bx - x, by - y, dx, dy) / determinant;
                    if (alongInner > 0 && alongInner < 1 && alongOuter >= 0 && alongOuter <= 1) cuts.push(alongInner);
                  }
                  cuts.sort((left, right) => left - right);
                  for (let j = 1; j < cuts.length; j++) {
                    if (cuts[j] - cuts[j - 1] <= 1e-9) continue;
                    const middle = (cuts[j - 1] + cuts[j]) / 2;
                    position |= pointPosition(boundary, x + middle * dx, y + middle * dy);
                  }
                  if (position === (OUTSIDE | ON_BOUNDARY | INSIDE)) break;
                }
                return position;
              };
              const includes = (a, b) => a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];
              const ambiguous = new Set(), visible = [];
              for (const sub of contours) {
                if (covered.has(sub) || !isSmallFill(sub.box)) continue;
                const b = sub.box;
                const candidates = new Set(large);
                for (let x = Math.floor(b[0] / cell); x <= Math.floor(b[2] / cell); x++) {
                  for (let y = Math.floor(b[1] / cell); y <= Math.floor(b[3] / cell); y++) {
                    for (const candidate of bins.get(x + ":" + y) || []) candidates.add(candidate);
                  }
                }
                const parents = [], sharedEdges = [];
                for (const other of candidates) {
                  compare();
                  if (other === sub) continue;
                  const a = other.box;
                  const overlapX = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
                  const overlapY = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
                  if (overlapX < 0 || overlapY < 0 || (overlapX === 0 && overlapY === 0)) continue;
                  const position = outlinePosition(sub.coords, other.coords);
                  if (includes(a, b) && !(position & OUTSIDE)) {
                    parents.push(other);
                    if (position & ON_BOUNDARY) sharedEdges.push(other);
                  } else if (position & (ON_BOUNDARY | INSIDE)) {
                    const containsOther = includes(b, a) && !(outlinePosition(other.coords, sub.coords) & OUTSIDE);
                    if (!containsOther) {
                      ambiguous.add(sub);
                      ambiguous.add(other);
                    }
                  }
                }
                if (parents.some((other) => covered.has(other))) continue;
                const winding = parents.reduce((total, other) => total + other.direction, 0);
                const outsideFilled = even ? parents.length % 2 !== 0 : winding !== 0;
                const insideFilled = even ? !outsideFilled : winding + sub.direction !== 0;
                if (outsideFilled === insideFilled) continue;
                // Keep holes of a small symbol as negative geometry; a hole of a large field is never a symbol.
                if (outsideFilled && !parents.some((other) => isSmallFill(other.box))) continue;
                // A fill transition along a shared edge changes both original outlines.
                if (sharedEdges.length) {
                  ambiguous.add(sub);
                  for (const parent of sharedEdges) ambiguous.add(parent);
                }
                visible.push({ sub, knockout: outsideFilled });
              }
              const compoundFill = visible.some(({ knockout }) => knockout) ? i : null;
              for (const { sub, knockout } of visible) {
                // Both rules paint the same interior of a simple ring. At crossings they can differ.
                const fillRule = selfIntersects(sub.coords) ? (even ? "even_odd" : "nonzero") : null;
                emit(sub.coords, true, true, knockout, ambiguous.has(sub), compoundFill, fillRule);
              }
            }
            for (const sub of strokeSubpaths) {
              const box = state.clip;
              if (insideClip(sub.box)) {
                emit(sub.coords, closedFlag(sub));
                continue;
              }
              // Only what the clip shows: the polyline cut into the pieces inside the box (a cut piece is open).
              let piece = null, whole = true, cuts = 0;
              for (let k = 2; k < sub.coords.length; k += 2) {
                const part = clipSegment(sub.coords[k - 2], sub.coords[k - 1], sub.coords[k], sub.coords[k + 1], box);
                if (!part || part[4]) {
                  whole = false;
                  if (piece) emit(piece, 2 + (cuts | 2));
                  piece = null;
                  cuts = 1;
                  if (!part) continue;
                }
                // A vertex on the clip carries its cut to the visible segment, not to an empty chord.
                if (part[0] !== part[2] || part[1] !== part[3]) {
                  if (!piece) piece = [part[0], part[1]];
                  piece.push(part[2], part[3]);
                }
                if (part[5]) {
                  whole = false;
                  if (piece) emit(piece, 2 + (cuts | 2));
                  piece = null;
                  cuts = 0;
                }
              }
              if (piece) emit(piece, whole ? closedFlag(sub) : cuts ? 2 + cuts : 0);
            }
          }
          if (clipping) {
            const all = subpaths.flatMap((sub) => sub.coords);
            if (all.length >= 2) state.clip = intersect(state.clip, boxOf(all));
          }
          break;
        }
        default:
          if (IMAGE.has(fn)) {
            // Coverage is the union of the image footprints inside the clip, on a GRID x GRID raster of the page:
            // two images over one half page cover half of it. An image on a hidden layer (a former scan kept OFF under
            // the plan) is not printed: it is counted but covers nothing.
            counts.images++;
            if (shown.includes(false) || !(state.fillAlpha > 0) || state.clear) break;
            const m = Util.transform(vt, state.ctm);
            const det = m[0] * m[3] - m[1] * m[2];
            if (det === 0) break;
            const box = intersect(boxOf([m[4], m[5], m[0] + m[4], m[1] + m[5], m[2] + m[4], m[3] + m[5], m[0] + m[2] + m[4], m[1] + m[3] + m[5]]), state.clip);
            const cw = viewport.width / GRID, ch = viewport.height / GRID;
            const i0 = Math.max(0, Math.floor(box[0] / cw)), i1 = Math.min(GRID - 1, Math.ceil(box[2] / cw));
            const j0 = Math.max(0, Math.floor(box[1] / ch)), j1 = Math.min(GRID - 1, Math.ceil(box[3] / ch));
            for (let jj = j0; jj <= j1; jj++) {
              const y = (jj + 0.5) * ch;
              if (y < box[1] || y > box[3]) continue;
              for (let ii = i0; ii <= i1; ii++) {
                const x = (ii + 0.5) * cw;
                if (x < box[0] || x > box[2]) continue;
                const u = (m[3] * (x - m[4]) - m[2] * (y - m[5])) / det, v = (m[0] * (y - m[5]) - m[1] * (x - m[4])) / det;
                if (u >= 0 && u <= 1 && v >= 0 && v <= 1) covered[jj * GRID + ii] = 1;
              }
            }
          }
      }
    }
    const t2 = performance.now();
    const content = await page.getTextContent();
    const texts = [];
    const textFonts = [];
    // A font whose texts hold control characters returned glyph indices as characters: its name, the widths it
    // declares for the codes of the page and its embedded file go to the parent, which decides whether it knows
    // their characters (glyph-index-text.ts).
    const glyphCoded = new Map();
    const lin = [vt[0], vt[1], vt[2], vt[3]];
    for (const item of content.items) {
      if (typeof item.str !== "string" || !item.str.trim()) continue;
      if (texts.length >= input.maxTexts) throw new Error("text budget");
      const fontName = typeof item.fontName === "string" ? item.fontName : null;
      textFonts.push(fontName);
      if (fontName && !glyphCoded.has(fontName)) {
        for (let k = 0; k < item.str.length; k++) {
          const code = item.str.charCodeAt(k);
          if (code < 32 && (code < 9 || code > 13)) { glyphCoded.set(fontName, glyphCoded.size); break; }
        }
      }
      const tr = item.transform;
      const x = vt[0] * tr[4] + vt[2] * tr[5] + vt[4], y = vt[1] * tr[4] + vt[3] * tr[5] + vt[5];
      const dx = lin[0] * tr[0] + lin[2] * tr[1], dy = lin[1] * tr[0] + lin[3] * tr[1];
      const ux = lin[0] * tr[2] + lin[2] * tr[3], uy = lin[1] * tr[2] + lin[3] * tr[3];
      const along = Math.hypot(dx, dy) || 1;
      const pageScale = Math.sqrt(Math.abs(vt[0] * vt[3] - vt[1] * vt[2]));
      texts.push({ str: item.str.slice(0, ${GLYPH_INDEX_TEXT_MAX}), x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100,
        width: Math.round(item.width * pageScale * 100) / 100, height: Math.round(Math.hypot(ux, uy) * 100) / 100,
        angle: Math.round(Math.atan2(dy, dx) * 10000) / 10000 });
    }
    const fonts = [];
    let fontBytes = 0;
    for (const [fontName, index] of glyphCoded) {
      let font = null;
      try { font = page.commonObjs.get(fontName); } catch { font = null; }
      const widths = {};
      texts.forEach((text, position) => {
        if (textFonts[position] !== fontName) return;
        text.font = index;
        for (let k = 0; k < text.str.length; k++) {
          const code = text.str.charCodeAt(k);
          const width = font && font.widths && typeof font.widths[code] === "number" ? font.widths[code] : font && font.defaultWidth;
          if (typeof width === "number" && Number.isFinite(width)) widths[code] = width;
        }
      });
      const cidTrueType = !!font && font.composite === true && font.type === "CIDFontType2";
      const data = cidTrueType && font.data instanceof Uint8Array && font.data.length <= input.maxFontBytes && fontBytes + font.data.length <= input.maxFontsBytes ? font.data : null;
      if (data) fontBytes += data.length;
      const seen = fontShows.get(fontName) || { draws: {}, codeAsText: false };
      fonts[index] = { name: String(font && font.name || "").slice(0, 200), cidTrueType, widths, draws: seen.draws, codeAsText: seen.codeAsText,
        file: data ? Buffer.from(data.buffer, data.byteOffset, data.length).toString("base64") : null };
    }
    const t3 = performance.now();
    const view = Array.from(page.view);
    return { ok: true, version: input.version, page: pageNumber, pages: pdf.numPages,
      width: viewport.width, height: viewport.height, userUnit: page.userUnit, rotate: page.rotate, view,
      layers, groups, texts, fonts, pathRuns, points: Buffer.from(points.buffer, 0, used * 4).toString("base64"),
      counts: { ...counts, imageCoverage: covered.reduce((sum, cell) => sum + cell, 0) / (GRID * GRID) },
      timings: { operators_ms: Math.round(t1 - t0), walk_ms: Math.round(t2 - t1), text_ms: Math.round(t3 - t2) },
      memory: { max_rss_kb: process.resourceUsage().maxRSS, heap_used_mb: Math.round(process.memoryUsage().heapUsed / 1048576) } };
  } finally {
    // Release operator lists, shared fonts and decoded images before the next page, while retaining the PDF parser.
    await pdf.cleanup();
  }
}
process.on("disconnect", () => process.exit(0));
process.on("message", request => read(request).then(write, error => write({ ok: false, error: String(error && error.message || error).slice(0, 300) })));
`;

const LayerSchema = z.object({ id: z.string(), name: z.string(), visible: z.boolean() }).strict();
const GroupKeySchema = z.object({
  layer: z.string().nullable(), color: z.string().max(16), width: z.number().finite().nonnegative(), dash: z.string().max(200).nullable(),
  fill: z.literal(true).optional(),
  knockout: z.literal(true).optional(),
  ambiguousFill: z.literal(true).optional(),
  compoundFill: z.number().int().nonnegative().optional(),
  fillRule: z.enum(["even_odd", "nonzero"]).optional(),
}).strict();
const TextSchema = z.object({
  str: z.string().max(GLYPH_INDEX_TEXT_MAX), x: z.number().finite(), y: z.number().finite(), width: z.number().finite(),
  height: z.number().finite().nonnegative(), angle: z.number().finite(),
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
  z.object({ ok: z.literal(false), error: z.string() }).strict(),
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
  counts: { operators: number; strokePaths: number; fillPaths: number; clipPaths: number; images: number; imageCoverage: number };
  timings: { operators_ms: number; walk_ms: number; text_ms: number; total_ms: number };
  /** The frames AutoCAD drew the page's views in, with their scale (cad-page.ts); absent from any other file. */
  views?: CadView[];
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
  constructor(readonly reason: "timeout" | "too_large" | "failed" | "invalid_output", message: string) {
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
      .map(({ str, x, y, width, height, angle }) => ({ str, x, y, width, height, angle })),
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

function pdfjsLocation() {
  // Resolved through Node's own require: bundlers rewrite static imports of node:module.
  const requireFromProject = process.getBuiltinModule("node:module").createRequire(join(process.cwd(), "package.json"));
  const build = (file: string) => pathToFileURL(requireFromProject.resolve(["pdfjs-dist", "legacy", "build", file].join("/"))).href;
  return {
    pdfUrl: build("pdf.mjs"),
    workerUrl: build("pdf.worker.mjs"),
    packageRoot: join(process.cwd(), "node_modules/pdfjs-dist"),
  };
}

type ExtractionOptions = { timeoutMs?: number; clock?: () => number; includeFilledSymbols?: boolean; signal?: AbortSignal };

function startExtractionWorker(bytes: Uint8Array) {
  const child = spawn(process.execPath, [
    `--max-old-space-size=${VECTOR_EXTRACTION_HEAP_MB}`, ...(SCRIPT_ON_STDIN ? ["-"] : ["-e", VECTOR_EXTRACTION_SCRIPT]),
    JSON.stringify({ ...pdfjsLocation(), version: VECTOR_EXTRACTION_VERSION,
      maxPoints: VECTOR_EXTRACTION_LIMITS.maxPoints, maxTexts: VECTOR_EXTRACTION_LIMITS.maxTexts,
      maxFontBytes: VECTOR_EXTRACTION_LIMITS.maxFontBytes, maxFontsBytes: VECTOR_EXTRACTION_LIMITS.maxFontsBytes }),
  ], {
    stdio: SCRIPT_ON_STDIN ? ["pipe", "pipe", "ignore", "ipc", "pipe"] : ["pipe", "pipe", "ignore", "ipc"],
    cwd: process.cwd(),
    // The reader needs no key, token or server secret.
    env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "development" },
  });
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const stdin = child.stdin!;
  stdin.on("error", () => undefined);
  if (SCRIPT_ON_STDIN) {
    const pdf = child.stdio[4] as Writable;
    pdf.on("error", () => undefined);
    stdin.end(VECTOR_EXTRACTION_SCRIPT);
    pdf.end(Buffer.from(bytes));
  } else {
    stdin.end(Buffer.from(bytes));
  }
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
    throw new VectorExtractionError(budget ? "too_large" : "failed",
      budget ? `La page ${page} dépasse le volume ${what} lu par l’extraction.` : `Extraction vectorielle impossible (page ${page}) : ${parsed.error}`);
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
