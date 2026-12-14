import { compose, type Affine } from "@/lib/cad/geometry";
import type { PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";

/**
 * The printed strokes of one page, read in the browser from the pdf.js operator list the viewer can ask for, so that a
 * click on a pipe drawn on a vector plan can take the run under the pointer (drawn-run.ts) instead of the estimator
 * following it by hand. A pure walker: no DOM, no pdf.js import (the caller hands it the operator list and the OPS
 * table, drawn-strokes-pdf.ts), nothing server-side.
 *
 * pdf.js semantics it relies on (pdfjs-dist 6.5, checked against node_modules; the server reader's walker in
 * vectors/extraction.ts documents the same ones and stays the reference):
 * - a path is OPS.constructPath [paintOp, [Float32Array | null], minMax]; the buffer holds DrawOPS (not exported):
 *   0 moveTo, 1 lineTo, 2 curveTo (3 points), 3 quadraticCurveTo (2 points), 4 closePath. The close-and-paint ops (s, b,
 *   b*) arrive with their closePath already in the buffer. Only the stroking paints count: stroke, closeStroke,
 *   fillStroke, eoFillStroke, closeFillStroke, closeEOFillStroke; a fill alone is no line to follow;
 * - the CTM follows save / restore / transform, paintFormXObjectBegin (its matrix, args[0], may be null) /
 *   paintFormXObjectEnd, and beginGroup / endGroup; page space is then `page.getViewport({ scale: 1 }).transform`
 *   applied after the CTM, which carries the CropBox origin, /Rotate and UserUnit: points of the visible sheet, y down;
 * - a form's BBox clips its content: args[1] of paintFormXObjectBegin, in the form's space (after its matrix), a
 *   normalised Float32Array or null. A transparency group form arrives as beginGroup [{ matrix, bbox, … }] around its
 *   paintFormXObjectBegin, whose bbox is then null: its bbox is in the space of the group's matrix;
 * - the line width comes from setLineWidth and setGState LW, in user space (scaled here by the CTM's mean scale, √|det|);
 *   the dash from setDash [array, phase] and setGState D; the colour from setStrokeRGBColor (every device colour space
 *   reaches the list as a hex string), setStrokeColorN (a pattern, kept as « pattern ») and setStrokeTransparent (an
 *   uncoloured pattern without colour: pdf.js paints it transparent, so it is not printed);
 * - opacity: setGState CA. A stroke at CA 0 is not printed and is skipped. A transparency group (beginGroup) resets
 *   the alphas as pdf.js's canvas does (a group that needs no isolation, painted at ca 1, keeps them; any other is
 *   painted at the outer ca, nothing printed at 0), and a soft mask's group form is never painted;
 * - optional content: every beginMarkedContent* pushes a level, endMarkedContent pops it; beginMarkedContentProps
 *   ["OC", props] is shown as pdf.js's OptionalContentConfig.isVisible decides (an OCG by its id, an OCMD by its
 *   visibility expression or its policy over its OCGs) given the ids hidden now. A stroke is printed only when every
 *   open level is shown (the canvas rule), so a stroke under a hidden layer is skipped, nested or not.
 *
 * What it keeps, for picking: each stroked segment of the visible page, curves flattened as the server flattens them
 * (2 to 16 chords by the length of the control polygon, at most 2 pt per chord), cut to the page (a segment wholly
 * outside it is dropped) and to the BBox of every form it is drawn in, as the server reader does: the clip is a box of
 * page space kept in the graphics state (saved and restored with it), intersected at each form with the box of its
 * BBox's four corners (exact for a form drawn upright or turned by quarter turns, the bounding box of the turned box
 * otherwise). A segment is cut to that box and one wholly outside is dropped; a stroke the box cuts into pieces keeps
 * them apart (the piece after a cut starts a subpath of its own, nothing laid along the edge between them). Its style
 * (colour, width in page points to the hundredth, dashed or not, and its innermost named layer: two pipes of one pen on
 * two layers, existing and new, are two drawings); the subpath it belongs to.
 * A clipping path (W or W*) narrows this box after its own paint. This is exact for a page-aligned rectangle; for
 * another shape, as on the server, only its enclosing rectangle is applied, not holes or the winding rule.
 * Text is never a stroke here (glyphs are no path in the operator list), nor are tiling patterns' contents.
 *
 * It is bounded: past DRAWN_STROKES_LIMITS.segments it stops and answers that the page is too dense (the screen then
 * says « tracez par-dessus »); and it walks in slices, giving the event loop back between them (readDrawnStrokes), so
 * that a dense A0 page does not freeze the tab on a tablet.
 */

export const DRAWN_STROKES_LIMITS = {
  /**
   * Segments of one page. What it costs, measured in Node on the Mac mini (M5 Pro) as a proxy for a tablet 2 to 3 times
   * slower, on a fictional dense A0 sheet of 473,000 segments: 24 bytes a segment here and about 8 in the run index's
   * grid (15 MB together); pdf.js's operator list 130 ms (670 ms when every line is a path of its own: 1.4 million
   * operators), built in its worker; the walk 22 to 135 ms in slices of 12 ms; the index 75 to 80 ms; a pick under
   * 0.4 ms. A dense A0 plumbing sheet of a CAD export holds tens of thousands to a few hundred thousand stroked
   * segments; past half a million, a page is hatching or text drawn as lines, where a click would not land on one pipe.
   */
  segments: 500_000,
  /** Time the walk holds the event loop before giving it back, in milliseconds: under a frame of 60 Hz with room for input. */
  sliceMs: 12,
} as const;

export const DRAWN_STROKES_REFUSALS = {
  tooDense: "Ce plan est trop chargé pour suivre ses traits d’un clic : tracez par-dessus.",
} as const;

/** The pdf.js operator codes the walker reads: pdfjs-dist's OPS, passed in so that this module imports nothing of pdf.js. */
export type DrawnStrokesOps = {
  readonly save: number; readonly restore: number; readonly transform: number;
  readonly paintFormXObjectBegin: number; readonly paintFormXObjectEnd: number;
  readonly beginGroup: number; readonly endGroup: number;
  readonly setLineWidth: number; readonly setDash: number; readonly setGState: number;
  readonly setStrokeRGBColor: number; readonly setStrokeColorN: number;
  /** Present in pdf.js 6.5 (an uncoloured stroke); optional for an older table. */
  readonly setStrokeTransparent?: number;
  readonly beginMarkedContent: number; readonly beginMarkedContentProps: number; readonly endMarkedContent: number;
  readonly constructPath: number; readonly clip: number; readonly eoClip: number;
  readonly stroke: number; readonly closeStroke: number; readonly fillStroke: number; readonly eoFillStroke: number;
  readonly closeFillStroke: number; readonly closeEOFillStroke: number;
};

/** What makes two strokes one drawing for picking: the same pen on the same layer. */
export type DrawnStrokeStyle = {
  /** « #rrggbb », or « pattern ». */
  color: string;
  /** Width on the page, in points, to the hundredth; 0 is a hairline, printed at the device's thinnest. */
  width: number;
  dashed: boolean;
  /** The innermost named optional-content layer it is drawn under, or null. */
  layer: string | null;
  layerName?: string | null;
};

/** The printed strokes of a visible page, as compact arrays: segment i is segments[4i .. 4i + 4). */
export type DrawnStrokes = {
  pageSize: PlanPageSize;
  count: number;
  /** x0, y0, x1, y1 of each segment, in points of the visible page (y down). */
  segments: Float32Array;
  /** The index in `styles` of each segment's style. */
  styleOf: Uint32Array;
  /** The subpath each segment belongs to (one per moveTo of each stroked path, numbered over the page). */
  subpathOf: Uint32Array;
  /** Bit 1 for a start, 2 for an end cut by a clip: a gap across it must never be bridged. */
  clippedEnds?: Uint8Array;
  styles: readonly DrawnStrokeStyle[];
};

export type DrawnStrokesReading =
  | { status: "read"; strokes: DrawnStrokes }
  /** Past the bound: nothing is kept (a partial page would end runs where its reading stopped). */
  | { status: "too_dense"; refusal: string; limit: number };

export type DrawnStrokesInput = {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
  ops: DrawnStrokesOps;
  /** `page.getViewport({ scale: 1 }).transform`. */
  viewportTransform: readonly number[];
  /** The visible page at scale 1 (the viewport's width and height), in points. */
  pageSize: PlanPageSize;
  /** Ids of the optional-content groups hidden now (pdf.js's OptionalContentConfig ids, « 12R »). */
  hiddenLayers: ReadonlySet<string>;
  /** Overrides DRAWN_STROKES_LIMITS.segments (the tests use a small one). */
  maxSegments?: number;
};

type Matrix = Affine;
type Box = readonly [number, number, number, number];
type State = {
  ctm: Matrix; color: string; transparent: boolean; width: number; dashed: boolean; strokeAlpha: number; fillAlpha: number;
  /** What can be printed, in page space ([x0, y0, x1, y1], y down), within forms and clipping paths. */
  clip: Box;
  /** Inside a group painted at ca 0, or a soft mask's group: nothing is printed. */
  clear: boolean;
};

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** A page's initial stroke colour (ISO 32000-1, 8.4.1: black), as pdf.js writes colours: the drawing's data, never a
 *  colour of the interface, so it is spelt from its components. */
const PDF_INITIAL_STROKE = `#${[0, 0, 0].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
/** Units of work (operators and emitted segments) between two looks at the clock. */
const WORK_BETWEEN_CHECKS = 4096;

/** A matrix as pdf.js gives it (an array or a typed array of six numbers), copied. */
const matrixOf = (value: ArrayLike<number>) => Array.from(value) as unknown as Matrix;

const isMatrix = (value: unknown): value is number[] =>
  (Array.isArray(value) || ArrayBuffer.isView(value)) && (value as ArrayLike<number>).length === 6;
const isRect = (value: unknown): value is ArrayLike<number> =>
  (Array.isArray(value) || ArrayBuffer.isView(value)) && (value as ArrayLike<number>).length === 4;

/** The clip cut by a rectangle of user space drawn through matrix `m` (to page space): by the box of its corners. */
function clipBy(clip: Box, m: readonly number[], rect: ArrayLike<number>): Box {
  const xs: number[] = [], ys: number[] = [];
  for (const [x, y] of [[rect[0], rect[1]], [rect[2], rect[1]], [rect[2], rect[3]], [rect[0], rect[3]]]) {
    xs.push(m[0] * x + m[2] * y + m[4]);
    ys.push(m[1] * x + m[3] * y + m[5]);
  }
  return [Math.max(clip[0], Math.min(...xs)), Math.max(clip[1], Math.min(...ys)), Math.min(clip[2], Math.max(...xs)), Math.min(clip[3], Math.max(...ys))];
}

/** Whether a dash array draws dashes: a non-empty array not all zeros (« [] 0 d » is solid). */
function dashedOf(array: unknown) {
  if (!array || typeof array !== "object" || !("length" in array)) return false;
  const values = Array.from(array as ArrayLike<number>);
  return values.length > 0 && values.some((value) => Number(value) > 0);
}

type OptionalContentProps = { type?: unknown; id?: unknown; ids?: unknown; policy?: unknown; expression?: unknown };

/** pdf.js's OptionalContentConfig.isVisible, given the hidden ids: a group it cannot name is shown. */
export function optionalContentShown(props: unknown, hidden: ReadonlySet<string>): boolean {
  if (!props || typeof props !== "object") return true;
  const { type, id, ids, policy, expression } = props as OptionalContentProps;
  const shown = (entry: unknown) => !hidden.has(String(entry));
  if (type === "OCG") return id === undefined || id === null ? true : shown(id);
  if (type !== "OCMD") return true;
  if (Array.isArray(expression)) return expressionShown(expression, hidden);
  if (Array.isArray(ids)) {
    const states = ids.map(shown);
    switch (policy ?? "AnyOn") {
      case "AnyOn": return states.some(Boolean);
      case "AllOn": return states.every(Boolean);
      case "AnyOff": return states.some((state) => !state);
      case "AllOff": return states.every((state) => !state);
      default: return true;
    }
  }
  return id === undefined || id === null ? true : shown(id);
}

function expressionShown(expression: readonly unknown[], hidden: ReadonlySet<string>): boolean {
  if (expression.length < 2) return true;
  const [operator, ...operands] = expression;
  for (const operand of operands) {
    const state = Array.isArray(operand) ? expressionShown(operand, hidden) : !hidden.has(String(operand));
    if (operator === "And" && !state) return false;
    if (operator === "Or" && state) return true;
    if (operator === "Not") return !state;
    if (operator !== "And" && operator !== "Or") return true;
  }
  return operator === "And";
}

/** Growable typed storage of the segments, bounded. */
class SegmentStore {
  segments = new Float32Array(4 * 1024);
  styleOf = new Uint32Array(1024);
  subpathOf = new Uint32Array(1024);
  clippedEnds?: Uint8Array;
  count = 0;

  constructor(readonly limit: number) {}

  /** A vertex exactly on the clip can end the preceding segment without shortening it. */
  cutLast(subpath: number) {
    if (!this.count || this.subpathOf[this.count - 1] !== subpath) return;
    (this.clippedEnds ??= new Uint8Array(this.styleOf.length))[this.count - 1] |= 2;
  }

  /** Adds a segment; false once the bound is passed. */
  push(x0: number, y0: number, x1: number, y1: number, style: number, subpath: number, cuts: number) {
    if (this.count >= this.limit) return false;
    if (this.count === this.styleOf.length) {
      const capacity = Math.min(this.limit, this.count * 2);
      const segments = new Float32Array(capacity * 4);
      segments.set(this.segments);
      const styles = new Uint32Array(capacity);
      styles.set(this.styleOf);
      const subpaths = new Uint32Array(capacity);
      subpaths.set(this.subpathOf);
      if (this.clippedEnds) {
        const ends = new Uint8Array(capacity);
        ends.set(this.clippedEnds);
        this.clippedEnds = ends;
      }
      [this.segments, this.styleOf, this.subpathOf] = [segments, styles, subpaths];
    }
    const at = this.count * 4;
    this.segments[at] = x0;
    this.segments[at + 1] = y0;
    this.segments[at + 2] = x1;
    this.segments[at + 3] = y1;
    this.styleOf[this.count] = style;
    this.subpathOf[this.count] = subpath;
    if (cuts) (this.clippedEnds ??= new Uint8Array(this.styleOf.length))[this.count] = cuts;
    this.count += 1;
    return true;
  }
}

class TooDense extends Error {}

/**
 * The walk itself, as a generator that yields (nothing) every few thousand units of work so that its driver can give
 * the event loop back: readDrawnStrokes drives it in time slices, readDrawnStrokesNow at once.
 */
export function* walkDrawnStrokes(input: DrawnStrokesInput): Generator<void, DrawnStrokesReading, void> {
  const { fnArray, argsArray, ops, hiddenLayers } = input;
  const { width: pageWidth, height: pageHeight } = input.pageSize;
  const limit = input.maxSegments ?? DRAWN_STROKES_LIMITS.segments;
  const vt = matrixOf(input.viewportTransform);
  const store = new SegmentStore(limit);
  const STROKE = new Set([ops.stroke, ops.closeStroke, ops.fillStroke, ops.eoFillStroke, ops.closeFillStroke, ops.closeEOFillStroke]);
  const styles: DrawnStrokeStyle[] = [];
  const styleIndex = new Map<string, number>();
  const styleOf = (style: DrawnStrokeStyle) => {
    const key = `${style.color}|${style.width}|${style.dashed ? 1 : 0}|${style.layer ?? ""}`;
    let index = styleIndex.get(key);
    if (index === undefined) {
      index = styles.length;
      styles.push(style);
      styleIndex.set(key, index);
    }
    return index;
  };

  let state: State = { ctm: IDENTITY, color: PDF_INITIAL_STROKE, transparent: false, width: 1, dashed: false, strokeAlpha: 1, fillAlpha: 1,
    clip: [0, 0, pageWidth, pageHeight], clear: false };
  const stack: State[] = [];
  // Per open marked-content level: the layer it names (undefined: no OC; null: an OC without an id) and whether it is shown.
  const marked: Array<string | null | undefined> = [];
  const shown: boolean[] = [];
  let hiddenLevels = 0;
  let subpath = 0;
  let work = 0;

  // The clip of the path being read (state.clip), in four numbers.
  let left = 0, top = 0, right = pageWidth, bottom = pageHeight;
  let pendingClip = false;
  let enteredClip = -1;
  let cutting = false;
  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  // A segment of page space, cut to the clip (Liang–Barsky); false once the bound is passed. A piece whose start was cut
  // begins a subpath of its own: two pieces a clip parts are never one line.
  const emit = (x0: number, y0: number, x1: number, y1: number, style: number) => {
    if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) return;
    // Collect the unclipped path in page space as it is flattened. W n has no paint of its own.
    if (cutting) {
      xMin = Math.min(xMin, x0, x1); yMin = Math.min(yMin, y0, y1);
      xMax = Math.max(xMax, x0, x1); yMax = Math.max(yMax, y0, y1);
      work += 1;
      if (style < 0) return;
    }
    if (x0 === x1 && y0 === y1) return;
    let t0 = 0, t1 = 1;
    const dx = x1 - x0, dy = y1 - y0;
    const p = [-dx, dx, -dy, dy], q = [x0 - left, right - x0, y0 - top, bottom - y0];
    for (let k = 0; k < 4; k += 1) {
      if (p[k] === 0) {
        if (q[k] < 0) return;
        continue;
      }
      const r = q[k] / p[k];
      if (p[k] < 0) {
        if (r > t1) return;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return;
        if (r < t1) t1 = r;
      }
    }
    if (t1 <= t0) {
      // The visible intersection may be just one vertex. Mark the adjacent
      // visible piece even though the segment outside contributed no ink.
      if (t0 === 0) store.cutLast(subpath);
      if (t1 === 1) enteredClip = subpath;
      return;
    }
    const cutStart = t0 > 0 || enteredClip === subpath;
    if (cutStart) subpath += 1;
    const cuts = (cutStart ? 1 : 0) | (t1 < 1 ? 2 : 0);
    if (!store.push(x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy, style, subpath, cuts)) throw new TooDense();
    work += 1;
  };

  try {
    for (let i = 0; i < fnArray.length; i += 1) {
      if (++work >= WORK_BETWEEN_CHECKS) {
        work = 0;
        yield;
      }
      const fn = fnArray[i];
      const args = argsArray[i] as unknown[] | null | undefined;
      switch (fn) {
        case ops.save: stack.push({ ...state }); break;
        case ops.restore: if (stack.length) state = stack.pop()!; break;
        case ops.transform: if (isMatrix(args)) state.ctm = compose(state.ctm, matrixOf(args)); break;
        case ops.paintFormXObjectBegin:
          stack.push({ ...state });
          if (args && isMatrix(args[0])) state.ctm = compose(state.ctm, matrixOf(args[0]));
          // The form's BBox, in its own space, clips its content.
          if (args && isRect(args[1])) state.clip = clipBy(state.clip, compose(vt, state.ctm), args[1]);
          break;
        case ops.paintFormXObjectEnd: if (stack.length) state = stack.pop()!; break;
        case ops.beginGroup: {
          const group = (args?.[0] ?? {}) as { smask?: unknown; needsIsolation?: boolean; isolated?: boolean; hasSoftMask?: boolean; knockout?: boolean;
            isGray?: boolean; matrix?: unknown; bbox?: unknown };
          stack.push({ ...state });
          // A group form's BBox, in the space of its matrix (its paintFormXObjectBegin then carries none).
          if (isRect(group.bbox)) {
            const m = compose(vt, state.ctm);
            state.clip = clipBy(state.clip, isMatrix(group.matrix) ? compose(m, matrixOf(group.matrix)) : m, group.bbox);
          }
          // A soft mask's group form (/SMask /G) is only ever used as a mask: pdf.js's canvas never paints it.
          if (group.smask) state.clear = true;
          const simple = (!group.needsIsolation || (!group.isolated && !group.hasSoftMask)) && !group.knockout && !group.isGray && state.fillAlpha === 1;
          if (!simple) {
            if (!(state.fillAlpha > 0)) state.clear = true;
            state.strokeAlpha = 1;
            state.fillAlpha = 1;
          }
          break;
        }
        case ops.endGroup: if (stack.length) state = stack.pop()!; break;
        case ops.setLineWidth: if (args && typeof args[0] === "number") state.width = Math.abs(args[0]); break;
        case ops.setDash: state.dashed = dashedOf(args?.[0]); break;
        case ops.setGState:
          for (const entry of (Array.isArray(args?.[0]) ? args![0] : []) as Array<[string, unknown]>) {
            const [key, value] = entry;
            if (key === "LW" && typeof value === "number") state.width = Math.abs(value);
            else if (key === "D" && Array.isArray(value)) state.dashed = dashedOf(value[0]);
            else if (key === "CA") state.strokeAlpha = Number(value);
            else if (key === "ca") state.fillAlpha = Number(value);
          }
          break;
        case ops.setStrokeRGBColor: state.color = String(args?.[0] ?? PDF_INITIAL_STROKE).toLowerCase(); state.transparent = false; break;
        case ops.setStrokeColorN: state.color = "pattern"; state.transparent = false; break;
        case ops.beginMarkedContent: marked.push(undefined); shown.push(true); break;
        case ops.beginMarkedContentProps: {
          const isOptional = args?.[0] === "OC";
          const props = args?.[1] as OptionalContentProps | null | undefined;
          marked.push(isOptional ? (props && props.id !== undefined && props.id !== null ? String(props.id) : null) : undefined);
          const visible = !isOptional || optionalContentShown(props, hiddenLayers);
          shown.push(visible);
          if (!visible) hiddenLevels += 1;
          break;
        }
        case ops.endMarkedContent:
          marked.pop();
          if (shown.pop() === false) hiddenLevels -= 1;
          break;
        case ops.clip: case ops.eoClip: pendingClip = true; break;
        case ops.constructPath: {
          cutting = pendingClip;
          pendingClip = false;
          const paint = args?.[0];
          const buffer = (args?.[1] as ArrayLike<number>[] | undefined)?.[0];
          const printed = typeof paint === "number" && STROKE.has(paint) && !hiddenLevels && !state.clear
            && !state.transparent && state.strokeAlpha > 0;
          if (!printed && !cutting) break;
          if (!buffer) {
            if (cutting) state.clip = [0, 0, 0, 0];
            break;
          }
          if (cutting) { xMin = yMin = Infinity; xMax = yMax = -Infinity; }
          [left, top, right, bottom] = state.clip;
          // A form wholly off the page, or whose box is empty: nothing of it is printed.
          if (!(right > left) || !(bottom > top)) break;
          const m = compose(vt, state.ctm);
          let layer: string | null = null;
          for (let k = marked.length - 1; k >= 0; k -= 1) {
            if (marked[k] !== undefined) {
              layer = marked[k] ?? null;
              if (layer !== null) break;
            }
          }
          const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
          const style = printed ? styleOf({ color: state.color, width: Math.round(state.width * scale * 100) / 100, dashed: state.dashed, layer }) : -1;
          const tx = (x: number, y: number) => m[0] * x + m[2] * y + m[4];
          const ty = (x: number, y: number) => m[1] * x + m[3] * y + m[5];
          let open = false, cx = 0, cy = 0, sx = 0, sy = 0;
          for (let j = 0; j < buffer.length;) {
            const op = buffer[j++];
            if (op === 0) {
              const [x, y] = [buffer[j++], buffer[j++]];
              cx = tx(x, y); cy = ty(x, y); sx = cx; sy = cy;
              subpath += 1;
              open = true;
            } else if (op === 1) {
              const [x, y] = [buffer[j++], buffer[j++]];
              const nx = tx(x, y), ny = ty(x, y);
              if (!open) { subpath += 1; open = true; sx = cx; sy = cy; }
              emit(cx, cy, nx, ny, style);
              cx = nx; cy = ny;
            } else if (op === 2 || op === 3) {
              if (!open) { subpath += 1; open = true; sx = cx; sy = cy; }
              const x1 = tx(buffer[j], buffer[j + 1]), y1 = ty(buffer[j], buffer[j + 1]);
              const x2 = tx(buffer[j + 2], buffer[j + 3]), y2 = ty(buffer[j + 2], buffer[j + 3]);
              let x3 = x2, y3 = y2;
              if (op === 2) { x3 = tx(buffer[j + 4], buffer[j + 5]); y3 = ty(buffer[j + 4], buffer[j + 5]); }
              j += op === 2 ? 6 : 4;
              // The server's flattening: 2 to 16 chords, one per 2 pt of the control polygon.
              const hull = Math.hypot(x1 - cx, y1 - cy) + Math.hypot(x2 - x1, y2 - y1) + (op === 2 ? Math.hypot(x3 - x2, y3 - y2) : 0);
              const steps = Math.max(2, Math.min(16, Math.ceil(hull / 2)));
              let px = cx, py = cy;
              for (let k = 1; k <= steps; k += 1) {
                const t = k / steps, u = 1 - t;
                const x = op === 2 ? u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3 : u * u * cx + 2 * u * t * x1 + t * t * x2;
                const y = op === 2 ? u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3 : u * u * cy + 2 * u * t * y1 + t * t * y2;
                emit(px, py, x, y, style);
                px = x; py = y;
              }
              cx = x3; cy = y3;
            } else if (op === 4) {
              if (open) emit(cx, cy, sx, sy, style);
              cx = sx; cy = sy;
              open = false;
            } else {
              // An unknown drawing op: the rest of this path cannot be read in step; leave it rather than misplace it.
              break;
            }
            if (work >= WORK_BETWEEN_CHECKS) {
              work = 0;
              yield;
            }
          }
          if (cutting) state.clip = [Math.max(left, xMin), Math.max(top, yMin), Math.min(right, xMax), Math.min(bottom, yMax)];
          break;
        }
        default:
          if (ops.setStrokeTransparent !== undefined && fn === ops.setStrokeTransparent) state.transparent = true;
      }
    }
  } catch (error) {
    if (error instanceof TooDense) return { status: "too_dense", refusal: DRAWN_STROKES_REFUSALS.tooDense, limit };
    throw error;
  }
  const count = store.count;
  return {
    status: "read",
    strokes: {
      pageSize: { width: pageWidth, height: pageHeight }, count,
      segments: store.segments.slice(0, count * 4), styleOf: store.styleOf.slice(0, count), subpathOf: store.subpathOf.slice(0, count), styles,
      ...(store.clippedEnds ? { clippedEnds: store.clippedEnds.slice(0, count) } : {}),
    },
  };
}

/** The whole walk at once: for a worker, a test or a page known to be light. */
export function readDrawnStrokesNow(input: DrawnStrokesInput): DrawnStrokesReading {
  const walk = walkDrawnStrokes(input);
  for (;;) {
    const step = walk.next();
    if (step.done) return step.value;
  }
}

const giveBack = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * The walk in slices of `sliceMs` (DRAWN_STROKES_LIMITS.sliceMs), giving the event loop back between them through
 * `pause` (a zero timeout by default), so that the pointer and the plan's rendering go on while a dense page is read.
 * An aborted `signal` (the estimator left the page) stops it with the signal's reason.
 */
export async function readDrawnStrokes(input: DrawnStrokesInput,
  options: { sliceMs?: number; pause?: () => Promise<void>; signal?: AbortSignal; now?: () => number } = {}): Promise<DrawnStrokesReading> {
  const sliceMs = options.sliceMs ?? DRAWN_STROKES_LIMITS.sliceMs;
  const pause = options.pause ?? giveBack;
  const now = options.now ?? (() => performance.now());
  const walk = walkDrawnStrokes(input);
  let sliceStart = now();
  for (;;) {
    options.signal?.throwIfAborted();
    const step = walk.next();
    if (step.done) return step.value;
    if (now() - sliceStart >= sliceMs) {
      await pause();
      sliceStart = now();
    }
  }
}
