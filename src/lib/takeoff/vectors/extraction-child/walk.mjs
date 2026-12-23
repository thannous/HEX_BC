import { boxOf, intersect, multiply, round2 } from "./boxes.mjs";
import { DOT, FILL, FORM, IMAGE, EVEN_ODD, PATTERN, STROKE } from "./content.mjs";
import { filledSymbols } from "./filled-symbols.mjs";
import { PageRefusal } from "./pdf-file.mjs";
import { isVivid, linesOf, wideLines } from "./wide-lines.mjs";

// The strokes of a page: PDFium's objects paired, one for one and in order, with what the scan of the content listed.
// The rules are those of extraction.ts.

const TEXT_OBJECT = 1, PATH_OBJECT = 2, IMAGE_OBJECT = 3, SHADING_OBJECT = 4, FORM_OBJECT = 5;
const LINE = 0, MOVE = 2;
/** Fill-only subpaths remembered to flag a closed stroke drawn over its own fill: the last ones painted. */
const FILL_MEMORY = 20_000;
/** A fill and a closed stroke whose bounding boxes agree to this distance (pt) on every side are one ring. */
const FILL_MATCH_PT = 0.05;
/** A subpath inside its clip to the rounding of the points is kept as drawn. */
const EDGE = 0.01;
/** PDFium keeps a clip in 32-bit numbers: a point this near to it is on it, and not cut by the difference. */
const CLIP_NOISE = 0.002;
/** The raster of the page on which the images' coverage is read. */
const GRID = 256;
const SMALL_FILL_PT = 64;
/** Past this distance (pt) between a drawing and its origin, 32-bit numbers move its points and its clips by a quarter of a point. */
const FAR = 2 ** 22;
const BLACK = { hex: "#000000" };
const FIRST = { strokeAlpha: 1, fillAlpha: 1, roundCap: false, width: 1, dash: "", strokeColor: BLACK, fillColor: BLACK };

const unread = () => new PageRefusal("le moteur PDF n’a pas lu tous ses tracés.");

/** isNearWhite of colors.ts, with its limits. */
function nearWhite(color, limits) {
  const rgb = Number.parseInt(color.slice(1), 16), parts = [(rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255];
  const max = Math.max(...parts), min = Math.min(...parts), lightness = (max + min) / 2;
  const saturation = max === min ? 0 : (max - min) / (lightness > 0.5 ? 2 - max - min : max + min);
  return lightness >= limits.whiteLightness || (lightness >= limits.lightness && saturation < limits.saturation);
}

/** The bounding boxes of the last fills painted, bucketed by the point of their first corner, oldest first. */
class FillMemory {
  constructor() { this.buckets = new Map(); this.order = []; this.oldest = 0; }

  add(box) {
    if (!box.every(Number.isFinite)) return;
    const key = `${Math.floor(box[0])}:${Math.floor(box[1])}`, bucket = this.buckets.get(key);
    if (bucket) bucket.push(box); else this.buckets.set(key, [box]);
    this.order.push(key);
    if (this.order.length - this.oldest <= FILL_MEMORY) return;
    const old = this.order[this.oldest++], first = this.buckets.get(old);
    first.shift();
    if (!first.length) this.buckets.delete(old);
    if (this.oldest >= FILL_MEMORY) { this.order.splice(0, this.oldest); this.oldest = 0; }
  }

  holds(box) {
    if (!this.buckets.size) return false;
    const near = (value) => new Set([Math.floor(value - FILL_MATCH_PT), Math.floor(value + FILL_MATCH_PT)]);
    for (const x of near(box[0])) for (const y of near(box[1])) {
      if (this.buckets.get(`${x}:${y}`)?.some((other) => other.every((side, at) => Math.abs(side - box[at]) <= FILL_MATCH_PT))) return true;
    }
    return false;
  }
}

/** The strokes written: points, and runs of paths of the same group, size and end flags. */
class Output {
  constructor({ maxPoints, gridSteps }) {
    this.maxPoints = maxPoints;
    this.gridSteps = gridSteps;
    this.points = new Float32Array(1 << 16);
    this.used = 0;
    this.pathRuns = [];
    this.groups = [];
    this.index = new Map();
    this.style = [];
    this.group = 0;
  }

  groupOf(layer, color, width, dash, fill = null, body = false) {
    const style = [layer, color, width, dash, body, fill?.knockout, fill?.ambiguous, fill?.compound, fill?.fillRule, fill !== null];
    // Most strokes follow one of their own group: its key is only written when something of it changed.
    if (style.length === this.style.length && style.every((value, at) => value === this.style[at])) return this.group;
    this.style = style;
    const key = JSON.stringify(style);
    let group = this.index.get(key);
    if (group === undefined) {
      this.index.set(key, group = this.groups.length);
      this.groups.push({ layer, color, width, dash, ...(body ? { body: true } : {}), ...(fill ? { fill: true } : {}), ...(fill?.knockout ? { knockout: true } : {}), ...(fill?.ambiguous ? { ambiguousFill: true } : {}),
        ...(fill && fill.compound !== null ? { compoundFill: fill.compound } : {}), ...(fill && fill.fillRule !== null ? { fillRule: fill.fillRule } : {}) });
    }
    return this.group = group;
  }

  /** Writes a path of a group; one of a single point is none. */
  path(coords, from, to, flags, group) {
    const count = (to - from) / 2;
    if (this.used + to - from > this.points.length) {
      if (this.used + to - from > this.maxPoints * 2) throw new PageRefusal("point budget");
      const next = new Float32Array(Math.min(Math.max(this.points.length * 2, this.used + to - from), this.maxPoints * 2));
      next.set(this.points);
      this.points = next;
    }
    for (let k = from; k < to; k++) this.points[this.used++] = Math.round(coords[k] * this.gridSteps) / this.gridSteps;
    const { pathRuns } = this, last = pathRuns.length - 4;
    if (last >= 0 && pathRuns[last] === group && pathRuns[last + 2] === count && pathRuns[last + 3] === flags) pathRuns[last + 1]++;
    else pathRuns.push(group, 1, count, flags);
  }
}

export class PageWalk {
  /**
   * @param {import("./pdfium.mjs").PdfiumEngine} engine
   * @param options whiteLimits, maxPoints, gridSteps, offLayers (the hidden layers), includeFilledSymbols
   */
  constructor(engine, page, space, options) {
    this.engine = engine;
    this.page = page;
    this.space = space;
    this.options = options;
    this.box = [0, 0, space.width, space.height];
    this.output = new Output(options);
    this.fills = new FillMemory();
    /** The fills shaped as wide lines, and the fills a closed stroke outlines after: those are pipes the stroke draws. */
    this.wideLines = [];
    this.outlined = new Map();
    this.covered = new Uint8Array(GRID * GRID);
    this.paints = 0;
    // The subpaths of the path being read: their points one after the other, and [start, end, closed] of each.
    this.xy = new Float64Array(1 << 12);
    this.length = 0;
    this.subpaths = [];
  }

  read(scan) {
    const { api } = this.engine;
    this.level(scan, api.FPDFPage_CountObjects(this.page), (at) => api.FPDFPage_GetObject(this.page, at),
      { ctm: [1, 0, 0, 1, 0, 0], matrix: this.space.matrix, clip: this.box, state: FIRST, layer: null, shown: true, clear: false });
    // An outlined piece still shows that its branch goes on; the stroke draws it, so its axis is not written.
    for (const { box, axis, width, layer, color, cut } of linesOf(this.wideLines)) {
      if (this.outlined.get(color)?.holds(box)) continue;
      this.output.path(axis, 0, 4, cut ? 2 + cut : 0, this.output.groupOf(layer, color, width, null, null, true));
    }
    return { ...this.output, imageCoverage: this.covered.reduce((sum, cell) => sum + cell, 0) / (GRID * GRID) };
  }

  /**
   * `outer`: what holds around the level: the matrix it starts from (`ctm`), the one that takes what PDFium keeps at the
   * level (its clips) to page space (`matrix`), the clip, graphics state, layer and visibility.
   */
  level({ runs, states, marks, items }, count, objectAt, outer) {
    const { api } = this.engine, looks = new Array(states.length);
    let next = 0;
    const take = (type) => {
      for (; next < count; next++) {
        const object = objectAt(next), own = api.FPDFPageObj_GetType(object);
        if (own === TEXT_OBJECT || own === SHADING_OBJECT) continue;
        if (own !== type) throw unread();
        next++;
        return object;
      }
      if (type !== null) throw unread();
      return 0;
    };
    for (let run = 0; run < runs.length; run += 5) {
      const kind = runs[run], mark = marks[runs[run + 3]], item = runs[run + 4];
      const look = looks[runs[run + 2]] ??= this.lookOf(states[runs[run + 2]], outer);
      const layer = mark.layer ?? outer.layer, shown = mark.shown && outer.shown;
      for (let left = runs[run + 1]; left > 0; left--) {
        this.paints++;
        if (kind === FORM) this.form(take(FORM_OBJECT), items[item], look, layer, shown, outer);
        else if (kind === IMAGE) this.image(take(IMAGE_OBJECT), item, look, shown, outer);
        else if (!(kind & DOT) || look.roundCap) this.path(take(PATH_OBJECT), kind, look, layer, shown, outer);
      }
    }
    take(null);
  }

  /**
   * The state of the scan with what its level inherits; `drawn` is the width on the page. The clip, which only PDFium
   * knows, is asked once, when first needed.
   */
  lookOf(state, { state: inherited, ctm }) {
    const look = { ctm: state.matrix ? multiply(ctm, state.matrix) : ctm, clip: null, engineColors: {} };
    for (const key of Object.keys(FIRST)) look[key] = state[key] ?? inherited[key];
    const m = look.matrix = multiply(this.space.matrix, look.ctm);
    if (Math.abs(m[4]) > FAR || Math.abs(m[5]) > FAR) throw new PageRefusal("le dessin est placé trop loin de son origine pour être mesuré juste.");
    look.drawn = round2(look.width * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])));
    return look;
  }

  colorOf(object, look, key) {
    return look[key].hex ?? (look.engineColors[key] ??= this.engineColor(object, key));
  }

  /** The colour PDFium gives, where pdf.js gives none (texts.mjs). */
  engineColor(object, key) {
    const { api, scratch: s, u32 } = this.engine, at = s >> 2;
    const known = api[key === "fillColor" ? "FPDFPageObj_GetFillColor" : "FPDFPageObj_GetStrokeColor"](object, s, s + 4, s + 8, s + 12);
    if (!known) return PATTERN;
    return `#${((1 << 24) | (u32[at] << 16) | (u32[at + 1] << 8) | u32[at + 2]).toString(16).slice(1)}`;
  }

  /**
   * The visible box: the level's, cut by the clip paths of the object, each by its bounding box. PDFium drops the
   * clip of an object it holds whole: that says nothing of the next object drawn in the same state.
   */
  clipOf(object, look, outer) {
    if (look.clip) return look.clip;
    const { api } = this.engine, path = api.FPDFPageObj_GetClipPath(object), count = path ? api.FPDFClipPath_CountPaths(path) : 0;
    if (count <= 0) return outer.clip;
    let clip = outer.clip;
    for (let at = 0; at < count; at++) {
      this.segments(api.FPDFClipPath_CountPathSegments(path, at), (index) => api.FPDFClipPath_GetPathSegment(path, at, index), outer.matrix);
      if (this.subpaths.length) clip = intersect(clip, boxOf(this.xy, 0, this.length));
    }
    return look.clip = clip;
  }

  put(x, y) {
    if (this.length + 2 > this.xy.length) {
      const next = new Float64Array(this.xy.length * 2);
      next.set(this.xy);
      this.xy = next;
    }
    this.xy[this.length++] = x;
    this.xy[this.length++] = y;
  }

  /** Reads the subpaths of a path in page space, curves flattened. */
  segments(count, segmentAt, m) {
    const { api, scratch, f32 } = this.engine, { FPDFPathSegment_GetPoint: point, FPDFPathSegment_GetType: type, FPDFPathSegment_GetClose: close } = api;
    const at = scratch >> 2, curve = [0, 0, 0, 0];
    let start = -1, held = 0, cx = 0, cy = 0, sx = 0, sy = 0;
    this.length = 0;
    this.subpaths.length = 0;
    const end = (closed) => {
      if (start >= 0 && this.length - start >= 4) this.subpaths.push({ start, end: this.length, closed, box: null });
      else if (start >= 0) this.length = start;
      start = -1;
    };
    for (let index = 0; index < count; index++) {
      const segment = segmentAt(index);
      point(segment, scratch, scratch + 4);
      const px = f32[at], py = f32[at + 1], x = m[0] * px + m[2] * py + m[4], y = m[1] * px + m[3] * py + m[5], kind = type(segment);
      if (kind === MOVE) {
        end(false);
        start = this.length;
        sx = cx = x; sy = cy = y;
        this.put(x, y);
      } else {
        // A path closed twice (h then b*): PDFium closes it again on the same point.
        if (start < 0 && kind === LINE && x === cx && y === cy && close(segment)) continue;
        if (start < 0) { start = this.length; this.put(cx, cy); }
        if (kind === LINE) this.put(x, y);
        else if (held < 4) { curve[held++] = x; curve[held++] = y; continue; }
        else { this.flatten(cx, cy, curve, x, y); held = 0; }
        cx = x; cy = y;
      }
      if (!close(segment)) continue;
      if (start >= 0 && (this.xy[this.length - 2] !== sx || this.xy[this.length - 1] !== sy)) this.put(sx, sy);
      cx = sx; cy = sy;
      end(true);
    }
    end(false);
  }

  flatten(x0, y0, [x1, y1, x2, y2], x3, y3) {
    const hull = Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2);
    // Keep the symbol geometry consistent across paint operators and scales.
    const steps = this.options.includeFilledSymbols ? 8 : Math.max(2, Math.min(16, Math.ceil(hull / 2)));
    for (let k = 1; k <= steps; k++) {
      const t = k / steps, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
      this.put(a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3);
    }
  }

  path(object, kind, look, layer, shown, outer) {
    const strokes = (kind & STROKE) !== 0, fills = (kind & FILL) !== 0, { includeFilledSymbols, whiteLimits, offLayers } = this.options;
    const visibleStroke = strokes && look.strokeAlpha > 0, printedFill = fills && look.fillAlpha > 0;
    const light = (key) => { const color = this.colorOf(object, look, key); return color !== PATTERN && nearWhite(color, whiteLimits); };
    const lightStroke = includeFilledSymbols && visibleStroke && light("strokeColor");
    // Symbol matching uses filled interiors for both f and B. A light interior with a dark border is still an outline.
    const filled = includeFilledSymbols && printedFill && look.fillColor.hex !== PATTERN && (!light("fillColor") || !visibleStroke || lightStroke);
    const stroked = visibleStroke && !filled;
    // A printed fill-only paint: its subpaths may lie under a closed stroke drawn after it (TI-751).
    const fillUnder = printedFill && !strokes && !outer.clear && shown;
    if (!stroked && !filled && !fillUnder) return;
    // Hidden by an outer level (a stroke is printed only when every open level is shown), and not as an OFF layer's own
    // stroke; or painted in a transparent group.
    const kept = (stroked || filled) && !outer.clear && (shown || (layer !== null && offLayers.has(layer)));
    if (!kept && !fillUnder) return;
    const { api } = this.engine, m = look.matrix, clip = this.clipOf(object, look, outer);
    this.segments(api.FPDFPath_CountSegments(object), (index) => api.FPDFPath_GetPathSegment(object, index), m);
    const inside = (box) => box[0] >= clip[0] - EDGE && box[1] >= clip[1] - EDGE && box[2] <= clip[2] + EDGE && box[3] <= clip[3] + EDGE;
    for (const sub of this.subpaths) {
      sub.box = boxOf(this.xy, sub.start, sub.end);
      // Only a fill its clip shows whole lies under a stroke of its ring: one it hides or cuts covers none or part of it.
      if (fillUnder && inside(sub.box)) this.fills.add(sub.box);
    }
    if (fillUnder && !includeFilledSymbols && look.fillAlpha === 1 && !outer.tinted) {
      const lines = wideLines(this.xy, this.subpaths, (kind & EVEN_ODD) !== 0).flatMap((line) => {
        if (inside(line.box)) return [line];
        // Only what the clip shows of its axis, each end it cuts noted, as for a stroke.
        const shownPart = clipSegment(...line.axis, clip);
        return shownPart && Math.hypot(shownPart[2] - shownPart[0], shownPart[3] - shownPart[1]) > EDGE
          ? [{ ...line, axis: shownPart.slice(0, 4), cut: (shownPart[4] ? 1 : 0) + (shownPart[5] ? 2 : 0) }] : [];
      });
      const color = lines.length > 0 ? this.colorOf(object, look, "fillColor") : PATTERN;
      if (color !== PATTERN && isVivid(color)) for (const line of lines) this.wideLines.push({ ...line, layer, color });
    }
    if (!kept) return;
    for (const { box } of this.subpaths) {
      if (!box.every((side) => Math.abs(side) <= 1e7)) throw new PageRefusal("un tracé sort des limites d’un plan.");
    }
    const style = () => this.output.groupOf(layer, this.colorOf(object, look, "strokeColor"), look.drawn, look.dash || null);
    if (!filled) {
      for (const sub of this.subpaths) this.stroke(this.xy, sub, printedFill, shown, clip, inside, style);
      return;
    }
    const bounded = this.subpaths.map(({ start, end, closed, box }) => ({ coords: Array.from(this.xy.subarray(start, end)), closed, box }));
    const drawn = filledSymbols({ bounded, m, width: look.width, even: (kind & EVEN_ODD) !== 0, stroked: visibleStroke && !lightStroke,
      coveringStroke: lightStroke && look.strokeAlpha === 1 && look.dash === "",
      isSmallFill: (box) => box[2] - box[0] <= SMALL_FILL_PT && box[3] - box[1] <= SMALL_FILL_PT && inside(box) });
    const compound = drawn.fills.some(({ knockout }) => knockout) ? this.paints : null;
    // The stroke and either paint of a small compound fill use independent groups.
    for (const { coords, ...fill } of drawn.fills) {
      this.output.path(coords, 0, coords.length, 1, this.output.groupOf(layer, this.colorOf(object, look, "fillColor"), 0, null, { ...fill, compound }));
    }
    for (const { coords, closed, box } of drawn.strokes) this.stroke(coords, { start: 0, end: coords.length, closed, box }, printedFill, shown, clip, inside, style);
  }

  /**
   * Writes a stroked subpath. Its flags: 0 open, 1 closed, 2 closed and drawn over its own fill (the fill of this very
   * paint, or one printed before it), 3..5 open with 2 + the ends the clip cut (start 1, end 2).
   */
  stroke(coords, { start, end, closed, box }, ownFill, shown, clip, inside, style) {
    const whole = !closed ? 0 : ownFill || this.fills.holds(box) ? 2 : 1;
    if (inside(box)) {
      // A stroke on a hidden layer is not printed: it stands for no fill.
      const group = style();
      if (whole === 2 && shown) {
        const { color } = this.output.groups[group];
        if (!this.outlined.has(color)) this.outlined.set(color, new FillMemory());
        this.outlined.get(color).add(box);
      }
      this.output.path(coords, start, end, whole, group);
      return;
    }
    // Only what the clip shows: the polyline cut into the pieces inside the box (a cut piece is open). The page's own
    // edges are exact.
    const [left, top, right, bottom] = clip.map((side, at) => (side === this.box[at] ? NaN : side));
    const on = (value, low, high) => Math.abs(value - low) <= CLIP_NOISE ? low : Math.abs(value - high) <= CLIP_NOISE ? high : value;
    let piece = [], uncut = true, cuts = 0;
    const flush = (flags) => {
      const [x0, y0, x1, y1] = boxOf(piece);
      // A piece no longer than the rounding only touches the clip.
      if (Math.max(x1 - x0, y1 - y0) > EDGE) this.output.path(piece, 0, piece.length, flags, style());
      piece = [];
    };
    let x = on(coords[start], left, right), y = on(coords[start + 1], top, bottom);
    for (let k = start + 2; k < end; k += 2) {
      const fromX = x, fromY = y;
      x = on(coords[k], left, right);
      y = on(coords[k + 1], top, bottom);
      const part = clipSegment(fromX, fromY, x, y, clip);
      if (!part || part[4]) {
        uncut = false;
        flush(2 + (cuts | 2));
        cuts = 1;
        if (!part) continue;
      }
      // A vertex on the clip carries its cut to the visible segment, not to an empty chord.
      if (part[0] !== part[2] || part[1] !== part[3]) {
        if (!piece.length) piece.push(part[0], part[1]);
        piece.push(part[2], part[3]);
      }
      if (part[5]) {
        uncut = false;
        flush(2 + (cuts | 2));
        cuts = 0;
      }
    }
    flush(uncut ? whole : cuts ? 2 + cuts : 0);
  }

  /** Coverage is the union of the image footprints inside the clip: one on a hidden layer or fully transparent covers nothing. */
  image(object, single, look, shown, outer) {
    if (single || !shown || outer.clear || !(look.fillAlpha > 0)) return;
    const m = look.matrix, det = m[0] * m[3] - m[1] * m[2];
    if (det === 0) return;
    const [a, b, c, d, e, f] = m, box = intersect(boxOf([e, f, a + e, b + f, c + e, d + f, a + c + e, b + d + f]), this.clipOf(object, look, outer));
    const w = this.space.width / GRID, h = this.space.height / GRID;
    for (let row = Math.max(0, Math.floor(box[1] / h)); row <= Math.min(GRID - 1, Math.ceil(box[3] / h)); row++) {
      const y = (row + 0.5) * h;
      if (y < box[1] || y > box[3]) continue;
      for (let column = Math.max(0, Math.floor(box[0] / w)); column <= Math.min(GRID - 1, Math.ceil(box[2] / w)); column++) {
        const x = (column + 0.5) * w;
        if (x < box[0] || x > box[2]) continue;
        const u = (d * (x - e) - c * (y - f)) / det, v = (a * (y - f) - b * (x - e)) / det;
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) this.covered[row * GRID + column] = 1;
      }
    }
  }

  form(object, form, look, layer, shown, outer) {
    const { api } = this.engine, { group, matrix } = form;
    const state = Object.fromEntries(Object.keys(FIRST).map((key) => [key, look[key]]));
    let { clear, tinted } = outer;
    // As viewers do: a group painted opaque that needs no isolation keeps the opacity in force; any other is painted
    // apart, from full opacity, then as a whole at the outer one.
    if (group && !((!group.needsIsolation || (!group.isolated && !group.hasSoftMask)) && !group.knockout && !group.isGray && state.fillAlpha === 1)) {
      if (!(state.fillAlpha > 0)) clear = true;
      if (state.fillAlpha < 1) tinted = true;
      state.strokeAlpha = 1;
      state.fillAlpha = 1;
    }
    this.level(form, api.FPDFFormObj_CountObjects(object), (at) => api.FPDFFormObj_GetObject(object, at),
      { ctm: matrix ? multiply(look.ctm, matrix) : look.ctm, matrix: look.matrix, clip: this.clipOf(object, look, outer), state, layer, shown, clear, tinted });
  }
}

/** Liang-Barsky: the part of a segment inside the box and whether each of its ends is cut, or null. */
function clipSegment(x0, y0, x1, y1, box) {
  const dx = x1 - x0, dy = y1 - y0, p = [-dx, dx, -dy, dy], q = [x0 - box[0], box[2] - x0, y0 - box[1], box[3] - y0];
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 4; k++) {
    if (p[k] === 0) { if (q[k] < 0) return null; continue; }
    const r = q[k] / p[k];
    if (p[k] < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy, t0 > 0, t1 < 1];
}
