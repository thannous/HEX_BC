// Match selected subpaths as a set within a larger drawing, then judge each copy against the model (symbol-doubts.ts).
// Shape identity ignores paint order, stroke style and surrounding clutter. A fill and a closed stroke of the same outline
// match: their difference is a doubt, as a pen of another colour or other lettering inside the outline. A fill drawn
// under its own outline is that outline, filled.
import { isNearWhite } from "../../vectors/colors";
import type { VectorPageExtraction } from "../../vectors/extraction";
import { pointInRing, textCentre, type Box } from "../../vectors/geometry";
import { comparableStrokes, type InteriorStroke } from "./interior-strokes";
import {
  normalizedLettering, PEN_DIFFERENCE, penDifference, referenceScale, SYMBOL_DOUBTS, withSizeDoubt, type SymbolDoubt,
} from "./symbol-doubts";

const EPS = 0.08; // Sheet points. The extractor rounds vertices to hundredths of a point.
const CELL = 12;
/** A closed outline encloses the drawing when it spans this share of its width and of its height. */
const ENCLOSING = 0.8;
/** The copies a match of one page answers at most. */
export const SYMBOL_MAX_MATCHES = 1200;
/** The failed anchors a first pass gathers at most for its review; one more makes the reading « limited », page or zones. */
export const SYMBOL_MAX_FAILED_ANCHORS = 1200;
type Pose = { a: number; b: number; parity: number; x: number; y: number };
/** A copy found: its centre, its transformation from the model, and its doubts (none: the same symbol). */
export type SymbolCopy = { x: number; y: number; scale: number; angle: number; mirrored: boolean; pathIds?: number[]; box?: Box;
  doubts: SymbolDoubt[];
  /** Absolute traversal order for a match split across zones. Exact anchors precede reviews. */
  order?: number;
  /** The copy is the model itself (its own subpaths). */
  model?: boolean };
/** A copy set aside, its lettering differing from the model's: the key of its subpaths as a copy's (paintedWith), its centre. */
export type SetAsideCopy = { key: string; x: number; y: number };
type Shape = { closed: boolean; paint: string; negative: boolean; n: number; cx: number; cy: number; xy: number[];
  color: string; filled: boolean; fillColor: string | null; fillRule: string | null };

function mapX(t: Pose, x: number, y: number) {
  return t.x + t.a * x - t.parity * t.b * y;
}
function mapY(t: Pose, x: number, y: number) {
  return t.y + t.b * x + t.parity * t.a * y;
}
/** The point of the model's frame whose image under the pose is this point of the page. */
function unmap(t: Pose, x: number, y: number) {
  const dx = x - t.x, dy = y - t.y, n = t.a * t.a + t.b * t.b;
  return { x: (t.a * dx + t.b * dy) / n, y: t.parity * (t.a * dy - t.b * dx) / n };
}

/** Coincident fills can otherwise spend a whole request in a single bucket, before matching starts. */
export class SymbolIndexLimit extends Error {}

export function indexSymbolPage(page: VectorPageExtraction, budget?: { stop: () => boolean; maxFillChecks: number }) {
  const { paths, points } = page;
  const visible = page.groups.map(
    (g) => (g.fill || !isNearWhite(g.color)) && !page.layers.some((l) => l.id === g.layer && !l.visible),
  );
  const paint = page.groups.map((group) => group.fill ? group.fillRule ?? "fill" : "stroke");
  const negative = page.groups.map((group) => Boolean(group.fill && (group.knockout || isNearWhite(group.color))));
  const fill = page.groups.map((group, g) => Boolean(group.fill) && !negative[g]);
  const bounds = new Float64Array(paths.length * 4);
  const centers = new Float64Array(paths.length * 2);
  const vertices = new Uint32Array(paths.length);
  const filledOutline = new Uint8Array(paths.length);
  /** The group of the fill an outline stands for (-1: none): its colour is compared as the outline's is. */
  const outlineFill = new Int32Array(paths.length).fill(-1);
  /** The fill subpath an outline stands for (its vertices dropped), -1 for none. */
  const absorbedFill = new Int32Array(paths.length).fill(-1);
  const buckets = new Map<string, number[]>();
  const cells = new Map<string, number[]>();
  const holesByFill = new Map<number, number[]>();
  // A vertex centroid transforms with the drawing, even at non-orthogonal angles.
  const bucket = (count: number, x: number, y: number) => count + "/" + x + "/" + y;
  const push = (map: Map<string, number[]>, key: string, id: number) => {
    const list = map.get(key);
    if (list) list.push(id);
    else map.set(key, [id]);
  };
  paths.forEach((p, id) => {
    if (!visible[p.group]) return;
    const last = p.start + p.count - 1;
    const repeated =
      p.closed && points[2 * p.start] === points[2 * last] && points[2 * p.start + 1] === points[2 * last + 1];
    const n = p.count - Number(repeated);
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity,
      cx = 0,
      cy = 0;
    for (let i = p.start; i < p.start + n; i++) {
      const x = points[2 * i],
        y = points[2 * i + 1];
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
      cx += x;
      cy += y;
    }
    if (Math.hypot(right - left, bottom - top) <= EPS) return;
    bounds.set([left, top, right, bottom], 4 * id);
    cx /= n;
    cy /= n;
    centers.set([cx, cy], 2 * id);
    vertices[id] = n;
    push(buckets, bucket(n, Math.floor(cx / CELL), Math.floor(cy / CELL)), id);
    push(cells, Math.floor(cx / CELL) + "/" + Math.floor(cy / CELL), id);
    const { knockout, compoundFill } = page.groups[p.group];
    if (knockout && compoundFill !== undefined) {
      const holes = holesByFill.get(compoundFill);
      if (holes) holes.push(id);
      else holesByFill.set(compoundFill, [id]);
    }
  });

  let checks = 0;
  const checkFill = () => {
    if (budget && ++checks % 8192 === 0 && (checks >= budget.maxFillChecks || budget.stop())) throw new SymbolIndexLimit();
  };
  /** The visible outlines of `count` vertices whose centroid lies within EPS of a point. */
  function near(count: number, x: number, y: number) {
    const found: number[] = [];
    for (let bx = Math.floor((x - EPS) / CELL); bx <= Math.floor((x + EPS) / CELL); bx++) {
      for (let by = Math.floor((y - EPS) / CELL); by <= Math.floor((y + EPS) / CELL); by++) {
        for (const id of buckets.get(bucket(count, bx, by)) ?? []) {
          checkFill();
          if (!paths[id].closed || paint[paths[id].group] !== "stroke") continue;
          if (vertices[id] && Math.abs(centers[2 * id] - x) <= EPS && Math.abs(centers[2 * id + 1] - y) <= EPS) found.push(id);
        }
      }
    }
    return found;
  }
  const sameBounds = (a: number, b: number) => [0, 1, 2, 3].every((k) => Math.abs(bounds[4 * a + k] - bounds[4 * b + k]) <= EPS);
  /** The same closed contour, vertex for vertex within EPS, from any starting vertex and in either direction. */
  function sameContour(a: number, b: number) {
    const n = vertices[a];
    if (n !== vertices[b]) return false;
    const from = paths[a].start, to = paths[b].start;
    const close = (i: number, j: number) => Math.abs(points[2 * (from + i)] - points[2 * (to + j)]) <= EPS
      && Math.abs(points[2 * (from + i) + 1] - points[2 * (to + j) + 1]) <= EPS;
    for (let shift = 0; shift < n; shift++) {
      for (const step of [1, -1]) {
        let all = true;
        for (let i = 0; i < n && all; i++) {
          checkFill();
          all = close(i, ((shift + step * i) % n + n) % n);
        }
        if (all) return true;
      }
    }
    return false;
  }
  // A fill with its outline stroked over it (two paints of one subpath): the outline stands for both, marked filled. The
  // contours must be the same, not only their vertex count, centroid and box (a filled diamond inscribed in a square).
  paths.forEach((p, id) => {
    if (!vertices[id] || !fill[p.group]) return;
    const outline = near(vertices[id], centers[2 * id], centers[2 * id + 1]).find((other) =>
      sameBounds(id, other) && sameContour(id, other));
    if (outline === undefined) return;
    filledOutline[outline] = 1;
    outlineFill[outline] = p.group;
    absorbedFill[outline] = id;
    vertices[id] = 0;
  });
  /**
   * These subpaths and the fills their outlines stand for, ascending: what a copy or a seed is drawn with, so that a fill's
   * own marks (an ambiguous fill, extraction.ts) still reach those who read them by subpath.
   */
  const paintedWith = (ids: readonly number[]) => [...ids, ...ids.flatMap((id) => absorbedFill[id] >= 0 ? [absorbedFill[id]] : [])]
    .sort((left, right) => left - right);
  const filled = (id: number) => fill[paths[id].group] || filledOutline[id] === 1;
  /** The colour a subpath is filled with: its own fill, or the fill its outline stands for; null when hollow. */
  const fillColorOf = (id: number) => fill[paths[id].group] ? page.groups[paths[id].group].color
    : outlineFill[id] >= 0 ? page.groups[outlineFill[id]].color : null;
  /** The rule a subpath is filled by (« even_odd », « nonzero », « fill » when it does not cross itself), null when hollow. */
  const fillRuleOf = (id: number) => fill[paths[id].group] ? paint[paths[id].group]
    : outlineFill[id] >= 0 ? paint[outlineFill[id]] : null;
  const span = (i: number) => Math.hypot(bounds[4 * i + 2] - bounds[4 * i], bounds[4 * i + 3] - bounds[4 * i + 1]);

  // The page's texts by the cell of their centre.
  const texts = page.texts.flatMap((text) => text.str.trim() ? [{ str: text.str, height: text.height, width: text.width,
    angle: text.angle, ...textCentre(text) }] : []);
  const textCells = new Map<string, number[]>();
  texts.forEach((text, id) => push(textCells, Math.floor(text.x / CELL) + "/" + Math.floor(text.y / CELL), id));
  function inCells(map: Map<string, number[]>, box: Box) {
    const found: number[] = [];
    if (!map.size) return found;
    const x0 = Math.floor((box.x0 - EPS) / CELL), x1 = Math.floor((box.x1 + EPS) / CELL);
    const y0 = Math.floor((box.y0 - EPS) / CELL), y1 = Math.floor((box.y1 + EPS) / CELL);
    // A large PDF user unit may put millions of empty cells inside one box.
    // Visit occupied ones in the same x-then-y order as the dense traversal.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > Math.max(4096, 4 * map.size)) {
      const occupied = [];
      for (const [key, ids] of map) {
        const [x, y] = key.split("/").map(Number);
        if (x >= x0 && x <= x1 && y >= y0 && y <= y1) occupied.push({ x, y, ids });
      }
      occupied.sort((a, b) => a.x - b.x || a.y - b.y);
      for (const { ids } of occupied) for (const id of ids) found.push(id);
      return found;
    }
    for (let bx = x0; bx <= x1; bx++) {
      for (let by = y0; by <= y1; by++) {
        const ids = map.get(bx + "/" + by);
        if (ids) for (const id of ids) found.push(id);
      }
    }
    return found;
  }
  const boxOf = (ids: readonly number[]): Box => ({
    x0: Math.min(...ids.map((i) => bounds[4 * i])), y0: Math.min(...ids.map((i) => bounds[4 * i + 1])),
    x1: Math.max(...ids.map((i) => bounds[4 * i + 2])), y1: Math.max(...ids.map((i) => bounds[4 * i + 3])),
  });
  const boxWithin = (id: number, box: Box) => bounds[4 * id] >= box.x0 - EPS && bounds[4 * id + 1] >= box.y0 - EPS
    && bounds[4 * id + 2] <= box.x1 + EPS && bounds[4 * id + 3] <= box.y1 + EPS;

  function hasUnmatchedHole(ids: number[]) {
    return ids.some((id) => {
      const path = paths[id];
      const { compoundFill } = page.groups[path.group];
      if (negative[path.group] || compoundFill === undefined) return false;
      const left = 4 * id;
      return (holesByFill.get(compoundFill) ?? []).some((hole) => {
        if (ids.includes(hole)) return false;
        const inner = 4 * hole;
        if (bounds[inner] < bounds[left] || bounds[inner + 1] < bounds[left + 1]
          || bounds[inner + 2] > bounds[left + 2] || bounds[inner + 3] > bounds[left + 3]) return false;
        const first = 2 * paths[hole].start;
        return pointInRing({ x: points[first], y: points[first + 1] }, points, path.start, vertices[id]);
      });
    });
  }

  function inside(box: Box) {
    const ids: number[] = [];
    paths.forEach((_, id) => {
      const k = 4 * id;
      if (
        vertices[id] &&
        bounds[k] >= box.x0 &&
        bounds[k + 1] >= box.y0 &&
        bounds[k + 2] <= box.x1 &&
        bounds[k + 3] <= box.y1
      )
        ids.push(id);
    });
    return ids;
  }

  /** Whether a subpath is an outline: closed, or its ends meeting (a circle drawn as four curves without closing). */
  function outlined(id: number) {
    const { start, closed } = paths[id], last = start + vertices[id] - 1;
    return closed || (vertices[id] >= 4 && Math.abs(points[2 * start] - points[2 * last]) <= EPS
      && Math.abs(points[2 * start + 1] - points[2 * last + 1]) <= EPS);
  }

  /** Whether a subpath lies inside a closed outline and is smaller: lettering, or a mark drawn in it. */
  function withinRing(id: number, ring: number) {
    const outer = { x0: bounds[4 * ring], y0: bounds[4 * ring + 1], x1: bounds[4 * ring + 2], y1: bounds[4 * ring + 3] };
    return id !== ring && boxWithin(id, outer) && span(id) < 0.95 * span(ring)
      && pointInRing({ x: centers[2 * id], y: centers[2 * id + 1] }, points, paths[ring].start, vertices[ring]);
  }

  function pattern(seed: number[]) {
    if (
      !seed.length ||
      seed.length > 256 ||
      new Set(seed).size !== seed.length ||
      seed.some((i) => !vertices[i])
    ) {
      throw new Error("Select 1 to 256 distinct visible subpaths");
    }
    // The outline enclosing the drawing, if any: the marks drawn inside it are its lettering, and a copy holds no other.
    const whole = boxOf(seed);
    const ring = [...seed].filter((id) => outlined(id) && !negative[paths[id].group] && vertices[id] >= 3
      && bounds[4 * id + 2] - bounds[4 * id] >= ENCLOSING * (whole.x1 - whole.x0)
      && bounds[4 * id + 3] - bounds[4 * id + 1] >= ENCLOSING * (whole.y1 - whole.y0))
      .sort((a, b) => span(b) - span(a))[0] ?? -1;
    // A long baseline stabilizes the fit. Among similar extents prefer complex paths.
    const maxSpan = Math.max(...seed.map(span));
    const anchor = [...seed]
      .filter((i) => span(i) >= maxSpan / 2)
      .sort((a, b) => vertices[b] - vertices[a] || span(b) - span(a))[0];
    const ref = paths[anchor].start,
      x0 = points[2 * ref],
      y0 = points[2 * ref + 1];
    const shapeOf = (id: number): Shape => ({
      closed: paths[id].closed,
      paint: paint[paths[id].group],
      negative: negative[paths[id].group],
      n: vertices[id],
      cx: centers[2 * id] - x0,
      cy: centers[2 * id + 1] - y0,
      xy: Array.from(
        points.subarray(2 * paths[id].start, 2 * (paths[id].start + vertices[id])),
        (v, k) => v - (k % 2 ? y0 : x0),
      ),
      color: page.groups[paths[id].group].color,
      filled: filled(id),
      fillColor: fillColorOf(id),
      fillRule: fillRuleOf(id),
    });
    const shapes = [anchor, ...seed.filter((i) => i !== anchor)].map(shapeOf);
    const first = shapes[0];
    let far = 0;
    for (let i = 1; i < first.n; i++)
      if (Math.hypot(first.xy[2 * i], first.xy[2 * i + 1]) > Math.hypot(first.xy[2 * far], first.xy[2 * far + 1]))
        far = i;
    const ux = first.xy[2 * far],
      uy = first.xy[2 * far + 1],
      norm = ux * ux + uy * uy;
    if (norm <= EPS * EPS) throw new Error("Anchor too small to determine orientation");
    const px = (whole.x0 + whole.x1) / 2 - x0;
    const py = (whole.y0 + whole.y1) / 2 - y0;
    // Where lettering is read, in the model's frame: inside the enclosing outline, else inside the drawing's box.
    const region = ring >= 0 ? shapeOf(ring).xy
      : [whole.x0 - x0, whole.y0 - y0, whole.x1 - x0, whole.y0 - y0, whole.x1 - x0, whole.y1 - y0, whole.x0 - x0, whole.y1 - y0];
    const ys = region.filter((_, k) => k % 2 === 1);
    const xs = region.filter((_, k) => k % 2 === 0);
    const regionSize = { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
    const model = {
      shapes, far, ux, uy, norm, px, py, region, regionSize, ring: ring >= 0, ringSpan: ring >= 0 ? span(ring) : 0,
      // Only a fully matched enclosing outline may support a second look at its interior strokes.
      framed: ring === anchor,
      marked: ring >= 0 && seed.some((id) => withinRing(id, ring)), ids: [...seed].sort((a, b) => a - b), text: "",
    };
    model.text = letteringText(model, { a: 1, b: 0, parity: 1, x: x0, y: y0 }, whole);
    return model;
  }
  type Pattern = ReturnType<typeof pattern>;

  /** The text of the page's text layer inside the pattern's region under a pose, as compared (normalizedLettering). */
  function letteringText(p: Pick<Pattern, "region" | "regionSize">, t: Pose, box: Box) {
    const scale = Math.hypot(t.a, t.b);
    const found = [...new Set(inCells(textCells, box))].flatMap((id) => {
      const text = texts[id];
      const at = unmap(t, text.x, text.y);
      // Its size is measured along its own baseline and across it: the region's extent in those two directions, in the
      // model's frame, is what it must fit (lettering written upright in a tall outline fits its height).
      const n = t.a * t.a + t.b * t.b, dx = Math.cos(text.angle), dy = Math.sin(text.angle);
      const rel = Math.atan2(t.parity * (t.a * dy - t.b * dx) / n, (t.a * dx + t.b * dy) / n);
      const c = Math.abs(Math.cos(rel)), sn = Math.abs(Math.sin(rel)), { width, height } = p.regionSize;
      const along = width * c + height * sn, across = width * sn + height * c;
      return text.height / scale <= across && text.width / scale <= 1.2 * along
        && pointInRing(at, p.region, 0, p.region.length / 2) ? [{ ...at, h: text.height / scale, str: text.str, rel }] : [];
    });
    // Fragments are read along their baseline in the model's frame, line after line: lettering read upwards and split
    // into several items (« A », « B », « C ») reads as one item « ABC » does, however the PDF groups its characters.
    const rel = found.length ? Math.atan2(found.reduce((sum, f) => sum + Math.sin(f.rel), 0), found.reduce((sum, f) => sum + Math.cos(f.rel), 0)) : 0;
    const ux = Math.cos(rel), uy = Math.sin(rel);
    const along = (f: { x: number; y: number }) => f.x * ux + f.y * uy, across = (f: { x: number; y: number }) => f.y * ux - f.x * uy;
    found.sort((a, b) => Math.abs(across(a) - across(b)) > 0.5 * Math.min(a.h, b.h) ? across(a) - across(b) : along(a) - along(b));
    return normalizedLettering(found.map(({ str }) => str));
  }

  // Return each subpath in either traversal direction. Closed rings may
  // begin at any vertex. Preserve every interior vertex and closedness.
  function vertex(id: number, start: number, step: number, j: number) {
    return 2 * (paths[id].start + ((vertices[id] + start + step * j) % vertices[id]));
  }
  function aligned(shape: Shape, id: number, t: Pose, start: number, step: number) {
    for (let j = 0; j < shape.n; j++) {
      const v = vertex(id, start, step, j),
        x = shape.xy[2 * j],
        y = shape.xy[2 * j + 1];
      if (Math.abs(points[v] - mapX(t, x, y)) > EPS || Math.abs(points[v + 1] - mapY(t, x, y)) > EPS)
        return false;
    }
    return true;
  }
  // A negative shape (a knockout, a paper-coloured fill) keeps its exact paint. Any other matches whatever its paint: a
  // fill and a closed stroke, or two fills by another rule, are a doubt (judge), never a copy dropped without a word.
  const paints = (s: Shape, group: number) => s.negative === negative[group] && (!s.negative || s.paint === paint[group]);
  function fits(s: Shape, id: number, t: Pose) {
    if (s.closed !== paths[id].closed || !paints(s, paths[id].group)) return false;
    for (let j = 0; j < (s.closed ? s.n : 1); j++) {
      if (aligned(s, id, t, j, 1) || aligned(s, id, t, s.n - 1 - j, -1)) return true;
    }
    return false;
  }

  /**
   * A copy compared with the model, its subpaths assigned (subpath → part): set aside when its lettering differs, else
   * its doubts. Lettering is the text inside the region (the enclosing outline, else the drawing's box), and the marks
   * drawn inside an enclosing outline, all of them parts of the model: a copy holding more marks there than the model
   * (a « 4 » sharing the stem of a « 1 ») is another symbol. Text on both sides must be the same; on one side, a doubt.
   */
  function judge(p: Pattern, t: Pose, assigned: Map<number, number>, box: Box, missing: InteriorStroke[] | null, matched: number[]) {
    const doubts = new Set<SymbolDoubt>();
    for (const [id, k] of assigned) {
      const s = p.shapes[k];
      if (penDifference(s.color, page.groups[paths[id].group].color) > PEN_DIFFERENCE) doubts.add("pen");
      // A fill under its outline is a paint of its own: a blue square outlined in black is not a red one outlined in black.
      const fillColor = fillColorOf(id);
      if (s.fillColor && fillColor && penDifference(s.fillColor, fillColor) > PEN_DIFFERENCE) doubts.add("pen");
      // Two fills by another rule (« even_odd », « nonzero ») may differ where the contour crosses itself (a star's heart,
      // hollow or full), or not (a bow tie): a doubt, a fill under its outline included.
      const rule = fillRuleOf(id);
      if (s.closed && !s.negative && (s.filled !== filled(id) || (s.fillRule && rule && s.fillRule !== rule))) doubts.add("fill");
    }
    let setAside = false;
    let marks = false;
    if (p.ring) {
      const scale = Math.hypot(t.a, t.b);
      const extra: (InteriorStroke & { id: number })[] = [];
      for (const id of inCells(cells, box)) {
        if (!vertices[id] || assigned.has(id) || !boxWithin(id, box) || span(id) >= 0.95 * p.ringSpan * scale ||
          !pointInRing(unmap(t, centers[2 * id], centers[2 * id + 1]), p.region, 0, p.region.length / 2)) continue;
        marks = true;
        if (!missing || extra.length >= 32 || vertices[id] !== 2 || paths[id].closed || paint[paths[id].group] !== "stroke") {
          extra.length = 0;
          break;
        }
        const k = 2 * paths[id].start;
        extra.push({ id, x: points[k], y: points[k + 1], u: points[k + 2], v: points[k + 3], color: page.groups[paths[id].group].color });
      }
      setAside = marks && p.marked;
      // Discarding all the hatch of an otherwise empty frame would suggest every empty frame.
      if (missing && (missing.length || setAside) && (!marks || extra.length) &&
          (assigned.size > 1 || extra.length > 0) &&
          comparableStrokes(missing, extra, p.ringSpan * scale, EPS)) {
        doubts.add("stroke");
        // Joined fragments belong to the symbol. Background hatch does not: retain the
        // first pass's path key, so its rejection is superseded by this question.
        if (missing.length && extra.length) {
          matched.push(...extra.map(({ id }) => id));
          matched.sort((a, b) => a - b);
        }
        setAside = false;
      } else if (missing?.length) return null;
    }
    const text = letteringText(p, t, box);
    if (p.text && text) setAside ||= p.text !== text;
    // Lettering in another form on each side (text on one, marks on the other) cannot be compared: a question.
    else if (p.text && !marks) doubts.add("notext");
    else if (text || (marks && !p.marked)) doubts.add("text");
    return { setAside, doubts: SYMBOL_DOUBTS.filter((doubt) => doubts.has(doubt)) };
  }

  /**
   * `aborted`: asked with the deadline, every 64 attempts; true stops the match as `limited`. For a match run in slices:
   * `pause`, a time past which the traversal stops (asked every 16 attempts, once an orientation has been tried through)
   * and answers `resume`, the anchor and orientation it was trying; `resume` starts a traversal there, that orientation
   * tried again from its start. Every subpath may still be a part of the copies found. A copy set aside (its lettering
   * differs) is no copy: it is answered apart, in `setAside`, and spends no match.
   */
  type MatchCursor = { id: number; orientation: number };
  /**
   * `modelPage`: whether the pattern was taken on this very page (the default, as `match` does). Subpath ids are the page's
   * own: on another page, the copy made of the pattern's ids is not the model, and keeps every check of its size.
   */
  type MatchOptions = { onePerPathSet?: boolean; maxAttempts?: number; maxMatches?: number; deadline?: number; aborted?: () => boolean;
    pause?: number; resume?: MatchCursor; modelPage?: boolean;
    /** First pass gathers failed anchors. A separate bounded pass may only revisit those anchors. */
    collect?: Set<number>; revisit?: readonly number[];
    /** A zone owns these anchor paths only. Neighbouring strokes may complete a symbol across its boundary. */
    anchors?: readonly number[] };
  function matchPattern(p: Pattern, options: MatchOptions = {}) {
    const { shapes, far, ux, uy, norm, px, py } = p;
    const first = shapes[0];
    const review = !!options.revisit;
    const pins: SymbolCopy[] = [];
    const setAside = new Map<string, SetAsideCopy>();
    // A symmetric outline is tried under several poses: a copy kept under one is no longer set aside under another.
    const kept = new Set<string>();
    // A path set's pin, by its key: of its valid poses, the least doubtful is kept (a symmetric symbol's first pose may
    // swap its differently coloured parts, a later one match them).
    const pathSetPins = new Map<string, number>();
    let attempts = 0;
    let limited = false;
    // A pause is taken only once an orientation has been tried through: an orientation longer than a slice still ends.
    let progressed = false;
    let triedOne = false;
    let paused = false;
    function spend() {
      attempts++;
      limited ||= attempts > (options.maxAttempts ?? Infinity) || pins.length >= (options.maxMatches ?? Infinity)
        || (attempts % 64 === 1 && ((options.deadline !== undefined && performance.now() >= options.deadline) || options.aborted?.() === true));
      paused ||= !limited && progressed && options.pause !== undefined && attempts % 16 === 1 && performance.now() >= options.pause;
      return !limited && !paused;
    }
    // Assign one distinct printed path to each part, including coincident parts.
    function containsRest(anchorId: number, t: Pose) {
      const assigned = new Map<number, number>();
      function assign(k: number, seen: Set<number>): boolean {
        const s = shapes[k],
          cx = mapX(t, s.cx, s.cy),
          cy = mapY(t, s.cx, s.cy);
        for (let bx = Math.floor((cx - EPS) / CELL); bx <= Math.floor((cx + EPS) / CELL); bx++) {
          for (let by = Math.floor((cy - EPS) / CELL); by <= Math.floor((cy + EPS) / CELL); by++) {
            for (const id of buckets.get(bucket(s.n, bx, by)) ?? []) {
              if (!spend()) return false;
              if (
                id === anchorId ||
                !vertices[id] ||
                seen.has(id) ||
                Math.abs(centers[2 * id] - cx) > EPS ||
                Math.abs(centers[2 * id + 1] - cy) > EPS ||
                !fits(s, id, t)
              )
                continue;
              seen.add(id);
              const previous = assigned.get(id);
              if (previous === undefined || assign(previous, seen)) {
                assigned.set(id, k);
                return true;
              }
            }
          }
        }
        return false;
      }
      const missing: InteriorStroke[] | null = review ? [] : null;
      for (let k = 1; k < shapes.length; k++) {
        if (assign(k, new Set())) continue;
        const s = shapes[k];
        if (!missing || paused || limited || s.n !== 2 || s.closed || s.paint !== "stroke" ||
          !pointInRing({ x: s.cx, y: s.cy }, p.region, 0, p.region.length / 2)) return null;
        const [x, y, u, v] = s.xy;
        missing.push({ x: mapX(t, x, y), y: mapY(t, x, y), u: mapX(t, u, v), v: mapY(t, u, v), color: s.color });
      }
      assigned.set(anchorId, 0);
      return { assigned, missing };
    }
    // An orientation: where the anchor's traversal starts (`j`) and its direction, two per start.
    const orientations = 2 * (first.closed ? first.n : 1);
    let cursor: MatchCursor | null = null;
    const resume = options.resume;
    function collectFailed(id: number) {
      // One past the most: the caller tells a full list from one cut short.
      if (options.collect && options.collect.size <= SYMBOL_MAX_FAILED_ANCHORS) options.collect.add(id);
    }
    const candidates = options.revisit ?? options.anchors;
    const count = candidates?.length ?? paths.length;
    search: for (let pos = Math.max(0, resume?.id ?? 0); pos < count; pos++) {
      const id = candidates?.[pos] ?? pos;
      const path = paths[id];
      if (vertices[id] !== first.n || path.closed !== first.closed || !paints(first, path.group)) continue;
      for (let orientation = resume && pos === resume.id ? resume.orientation : 0; orientation < orientations; orientation++) {
        progressed ||= triedOne;
        triedOne = true;
        if (!spend()) {
          if (paused) cursor = { id: pos, orientation };
          break search;
        }
        const j = orientation >> 1, step = orientation & 1 ? -1 : 1;
        const start = step === 1 ? j : first.n - 1 - j;
        const base = vertex(id, start, step, 0),
          end = vertex(id, start, step, far);
        const dx = points[end] - points[base],
          dy = points[end + 1] - points[base + 1];
        const scale = Math.sqrt((dx * dx + dy * dy) / norm);
        if (scale < 0.25 - 1e-6 || scale > 4 + 1e-6) continue;
        for (const parity of [1, -1]) {
          const a = (ux * dx + parity * uy * dy) / norm,
            b = (ux * dy - parity * uy * dx) / norm;
          const t = { a, b, parity, x: points[base], y: points[base + 1] };
          if (!aligned(first, id, t, start, step)) continue;
          const parts = containsRest(id, t);
          if (paused) cursor = { id: pos, orientation };
          if (limited || paused) break search;
          if (!parts) {
            collectFailed(id);
            continue;
          }
          const matched = [...parts.assigned.keys()].sort((left, right) => left - right);
          if (hasUnmatchedHole(matched)) continue;
          const box = boxOf(matched);
          const verdict = judge(p, t, parts.assigned, box, parts.missing, matched);
          if (!verdict) continue;
          const key = matched.join(",");
          if (verdict.setAside) {
            collectFailed(id);
            if (!setAside.has(key)) setAside.set(key, { key: paintedWith(matched).join(","), x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 });
            continue;
          }
          kept.add(key);
          let x = mapX(t, px, py), y = mapY(t, px, py);
          const known = options.onePerPathSet ? pathSetPins.get(key) : undefined;
          if (known !== undefined && verdict.doubts.length >= pins[known].doubts.length) continue;
          if (options.onePerPathSet) {
            x = (box.x0 + box.x1) / 2;
            y = (box.y0 + box.y1) / 2;
          }
          const model = options.modelPage !== false && key === p.ids.join(",");
          const order = known !== undefined ? pins[known].order : path.start + (review ? points.length : 0);
          const pin = { x, y, scale, angle: Math.atan2(b, a), mirrored: parity < 0, doubts: verdict.doubts,
            ...(options.anchors ? { order } : {}),
            ...(model ? { model } : {}), ...(options.onePerPathSet ? { pathIds: paintedWith(matched), box } : {}) };
          if (known !== undefined) pins[known] = pin;
          else if (options.onePerPathSet) pathSetPins.set(key, pins.push(pin) - 1);
          else if (!pins.some((other) => Math.abs(other.x - x) <= EPS && Math.abs(other.y - y) <= EPS)) pins.push(pin);
        }
      }
    }
    return { pins, attempts, limited, resume: cursor, setAside: [...setAside].flatMap(([key, copy]) => kept.has(key) ? [] : [copy]) };
  }

  /** The copies of the drawing made of these subpaths on this page, their size judged against the page's reference. */
  function match(seed: number[], options?: MatchOptions) {
    const { pins } = matchPattern(pattern(seed), options);
    return withSizeDoubt(pins, referenceScale(pins));
  }

  return { inside, paintedWith, pattern, matchPattern, match };
}
