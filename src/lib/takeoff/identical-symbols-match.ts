import { symbolSeedPaths } from "./bench/count-pins/legend";
import { presentQuestions, QUESTIONS_PRESENTED } from "./bench/count-pins/symbol-doubts";
import { indexSymbolPage } from "./bench/count-pins/symbols";
import { cropRasterSymbol, matchRasterSymbol, type RasterSymbol } from "./count-marks-symbol-raster";
import { symbolPatternOrNull, vectorSymbolHitsInSlices, type SymbolPattern } from "./count-marks-symbol-vector";
import type { IdenticalSymbolOccurrence, IdenticalSymbolsStatus } from "./identical-symbols-contracts";
import { IDENTICAL_SYMBOLS_LIMITS, limitedIdenticalSymbols } from "./identical-symbols-contracts";
import { faintOutline, recoverOutline, type OutlinePage, type OutlineSource, type OutlineTap } from "./identical-symbols-outline";
import { isNearWhite } from "./vectors/colors";
import { shownGroups, type VectorPageExtraction } from "./vectors/extraction";
import {
  boxArea, boxCentre, boxContains, boxWithin, distance, distanceToSegment, emptyBox, extendBox, pointInRing, textCentre, type Box,
  type Point,
} from "./vectors/geometry";

/**
 * The symbol under a tap and its identical copies on the same page (« symboles identiques »): a viewing aid that writes
 * nothing. On a vector page, the symbol is the visible group of short strokes nearest to the tap; the copies are found by
 * the count's own matcher (count-marks-symbol-reader-server.ts, bench/count-pins/symbols.ts), which recognises a copy
 * turned at any angle, mirrored or scaled from a quarter to four times. A framed box seeds the same matcher, or on a
 * scan the raster matcher (count-marks-symbol-raster.ts), which tries a few scales and quarter or small turns, never a
 * mirror. Where only an inner detail or a fragmented contour is visible, the contour can suggest copies for review.
 * Boxes in and out are normalised on the visible page, from its top left corner.
 *
 * What joins the strokes of one symbol (in sheet points):
 * - two subpaths of the same style that share a printed vertex (as the bench's clusters.ts joins them);
 * - a subpath inside a closed ring, or two subpaths with the same bounding box (a fill and its outline, crossed strokes);
 * - two curves or polylines of the same style touching, one's vertex on the other's stroke (a bowl against its tank).
 * A leader, a pipe or a wall touching a symbol is a single straight segment, another style or longer than a symbol: it
 * does not join. A group larger than a symbol, or a single straight line, is no symbol.
 */

/** The largest symbol, in sheet points (34 mm), and as a share of the page's shorter side. */
export const SYMBOL_MAX_EDGE_PT = 96;
/** At fit-to-page zoom the pointer tolerance can span several rooms. Allow at most
 * about 2 mm on paper to reach a neighbouring stroke. A contour can still enclose the tap. */
export const tapRadius = (tolerance: number, pageWidth: number) => Math.min(6, tolerance * pageWidth);
const SYMBOL_MAX_PAGE_SHARE = 0.2;
/** The smallest symbol, in sheet points: below, a dot or a tick. */
const SYMBOL_MIN_EDGE_PT = 1.5;
/** Vertices this close (sheet points) are the same printed point; a box this much larger still holds another. */
const JOIN_PT = 0.25;
const CELL_PT = 32;
/** Subpaths nearest the tap tried as the start of a symbol before answering that there is none. */
const SEEDS_TRIED = 6;

type SymbolIndex = ReturnType<typeof indexSymbolPage>;
type Occurrence = IdenticalSymbolOccurrence;

/** What the page's strokes are for the tap: their boxes and a grid of the short visible ones. Built once per page. */
export function symbolNeighbourhood(page: VectorPageExtraction) {
  const { paths, points } = page;
  const maxEdge = Math.min(SYMBOL_MAX_EDGE_PT, SYMBOL_MAX_PAGE_SHARE * Math.min(page.width, page.height));
  const shown = shownGroups(page);
  const visible = page.groups.map((group, i) => shown[i] && (group.fill || !isNearWhite(group.color)));
  const faint = page.groups.map((group, i) => shown[i] && !visible[i] && faintOutline(group.color));
  const bounds = new Float64Array(paths.length * 4);
  const vertices = new Uint32Array(paths.length);
  const grid = new Map<string, number[]>();
  paths.forEach((path, id) => {
    if ((!visible[path.group] && !(faint[path.group] && !path.closed && path.count >= 4)) || path.count > 256) return;
    const box = emptyBox();
    for (let i = path.start; i < path.start + path.count; i++) extendBox(box, points[2 * i], points[2 * i + 1]);
    if (Math.max(box.x1 - box.x0, box.y1 - box.y0) > maxEdge) return;
    // Keep tiny consecutive lines for reconstructing a rim, as in the compact
    // directory. They must not seed or grow an ordinary foreground selection.
    const length = Math.hypot(box.x1 - box.x0, box.y1 - box.y0);
    if (length <= 0.08 && (!length || path.count !== 2 || path.closed || path.clipped || page.groups[path.group].fill)) return;
    bounds.set([box.x0, box.y0, box.x1, box.y1], 4 * id);
    if (length > 0.08) vertices[id] = path.count;
    for (let cx = Math.floor(box.x0 / CELL_PT); cx <= Math.floor(box.x1 / CELL_PT); cx++) {
      for (let cy = Math.floor(box.y0 / CELL_PT); cy <= Math.floor(box.y1 / CELL_PT); cy++) {
        const key = cx + "/" + cy;
        const cell = grid.get(key);
        if (cell) cell.push(id);
        else grid.set(key, [id]);
      }
    }
  });
  const boxOf = (id: number): Box => ({ x0: bounds[4 * id], y0: bounds[4 * id + 1], x1: bounds[4 * id + 2], y1: bounds[4 * id + 3] });
  function near(box: Box, includeFaint = false) {
    const found = new Set<number>();
    for (let cx = Math.floor(box.x0 / CELL_PT); cx <= Math.floor(box.x1 / CELL_PT); cx++) {
      for (let cy = Math.floor(box.y0 / CELL_PT); cy <= Math.floor(box.y1 / CELL_PT); cy++) {
        for (const id of grid.get(cx + "/" + cy) ?? []) {
          if (!includeFaint && (!vertices[id] || !visible[paths[id].group])) continue;
          const other = boxOf(id);
          if (other.x0 <= box.x1 && other.x1 >= box.x0 && other.y0 <= box.y1 && other.y1 >= box.y0) found.add(id);
        }
      }
    }
    return found;
  }
  return { maxEdge, candidate: (id: number) => vertices[id] > 0 && visible[paths[id].group], boxOf, near };
}
export type SymbolNeighbourhood = ReturnType<typeof symbolNeighbourhood>;

function segmentsOf(page: VectorPageExtraction, id: number) {
  const { start, count, closed } = page.paths[id];
  const { points } = page;
  const segments: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  for (let i = start + 1; i < start + count; i++) {
    segments.push({ x0: points[2 * i - 2], y0: points[2 * i - 1], x1: points[2 * i], y1: points[2 * i + 1] });
  }
  if (closed && count > 2) {
    const last = start + count - 1;
    segments.push({ x0: points[2 * last], y0: points[2 * last + 1], x1: points[2 * start], y1: points[2 * start + 1] });
  }
  return segments;
}

function distanceToPath(page: VectorPageExtraction, id: number, at: Point) {
  const { start, count, closed } = page.paths[id];
  if (closed && count > 2 && pointInRing(at, page.points, start, count)) return 0;
  return Math.min(...segmentsOf(page, id).map((segment) => distanceToSegment(at, segment)));
}

function vertexKeys(page: VectorPageExtraction, id: number) {
  const { start, count } = page.paths[id];
  const keys = new Set<string>();
  for (let i = start; i < start + count; i++) {
    keys.add(Math.round(page.points[2 * i] / JOIN_PT) + "/" + Math.round(page.points[2 * i + 1] / JOIN_PT));
  }
  return keys;
}

const within = (inner: Box, outer: Box) => boxWithin(inner, outer, JOIN_PT);

function touches(page: VectorPageExtraction, from: number, to: number) {
  const { start, count } = page.paths[from];
  const segments = segmentsOf(page, to);
  for (let i = start; i < start + count; i++) {
    const vertex = { x: page.points[2 * i], y: page.points[2 * i + 1] };
    if (segments.some((segment) => distanceToSegment(vertex, segment) <= JOIN_PT)) return true;
  }
  return false;
}

function joined(page: VectorPageExtraction, area: SymbolNeighbourhood, a: number, b: number) {
  const left = page.paths[a], right = page.paths[b];
  const boxA = area.boxOf(a), boxB = area.boxOf(b);
  if (within(boxA, boxB) && within(boxB, boxA)) return true;
  if ((right.closed && within(boxA, boxB)) || (left.closed && within(boxB, boxA))) return true;
  if (left.group !== right.group) return false;
  const keys = vertexKeys(page, a);
  for (const key of vertexKeys(page, b)) if (keys.has(key)) return true;
  return left.count > 2 && right.count > 2 && (touches(page, a, b) || touches(page, b, a));
}

function straight(page: VectorPageExtraction, ids: readonly number[]) {
  const all: Point[] = ids.flatMap((id) => {
    const { start, count } = page.paths[id];
    return Array.from({ length: count }, (_, j) => ({ x: page.points[2 * (start + j)], y: page.points[2 * (start + j) + 1] }));
  });
  const [first] = all;
  const far = all.reduce((best, point) => Math.hypot(point.x - first.x, point.y - first.y) > Math.hypot(best.x - first.x, best.y - first.y)
    ? point : best, first);
  const line = { x0: first.x, y0: first.y, x1: far.x, y1: far.y };
  return all.every((point) => distanceToSegment(point, line) <= JOIN_PT);
}

/** The group of strokes joined to `seed`, or null when it grows larger than a symbol. */
function grow(page: VectorPageExtraction, area: SymbolNeighbourhood, seed: number) {
  const members = [seed];
  const taken = new Set(members);
  const box = area.boxOf(seed);
  let vertexCount = page.paths[seed].count;
  for (let cursor = 0; cursor < members.length; cursor++) {
    const current = members[cursor];
    const reach = area.boxOf(current);
    for (const other of area.near({ x0: reach.x0 - JOIN_PT, y0: reach.y0 - JOIN_PT, x1: reach.x1 + JOIN_PT, y1: reach.y1 + JOIN_PT })) {
      if (taken.has(other) || !joined(page, area, current, other)) continue;
      taken.add(other);
      members.push(other);
      const added = area.boxOf(other);
      extendBox(box, added.x0, added.y0);
      extendBox(box, added.x1, added.y1);
      vertexCount += page.paths[other].count;
      if (Math.max(box.x1 - box.x0, box.y1 - box.y0) > area.maxEdge || members.length > 256 || vertexCount > 4096) {
        return { members, symbol: false };
      }
    }
  }
  const edge = Math.max(box.x1 - box.x0, box.y1 - box.y0);
  const symbol = edge >= SYMBOL_MIN_EDGE_PT && edge <= area.maxEdge && members.length <= 256 && vertexCount <= 4096
    && !straight(page, members);
  return { members: members.sort((a, b) => a - b), symbol, box };
}

const isLine = (page: VectorPageExtraction, id: number) => page.paths[id].count === 2 && !page.paths[id].closed;

/**
 * A group's strokes without the single straight segments that only meet it from outside: a short pipe or leader of the
 * symbol's style that shares a vertex with it would make each copy differ by the length of its pipe. A segment within
 * the box of the group's other strokes (a stem inside a body, a stroke across a ring) is the symbol's own; a group made
 * only of segments (a valve drawn stroke by stroke) keeps them all.
 */
function withoutAttachedLines(page: VectorPageExtraction, area: SymbolNeighbourhood, members: readonly number[]) {
  const core = members.filter((id) => !isLine(page, id));
  if (!core.length || core.length === members.length) return { members: [...members], box: groupBox(area, members) };
  const box = groupBox(area, core);
  const kept = members.filter((id) => !isLine(page, id) || within(area.boxOf(id), box));
  return { members: kept, box: groupBox(area, kept) };
}

function groupBox(area: SymbolNeighbourhood, members: readonly number[]) {
  const box = emptyBox();
  for (const id of members) {
    const { x0, y0, x1, y1 } = area.boxOf(id);
    extendBox(box, x0, y0);
    extendBox(box, x1, y1);
  }
  return box;
}

/**
 * The symbol under a point of the page (sheet points): the group of short strokes nearest to it within `radius`, a tap
 * inside a small ring counting as on it, without the segments that only meet it from outside (withoutAttachedLines).
 * Null when only walls, pipes, leaders, text or nothing lie there.
 */
export function symbolAtPoint(page: VectorPageExtraction, area: SymbolNeighbourhood, at: Point, radius: number) {
  const reach = { x0: at.x - radius, y0: at.y - radius, x1: at.x + radius, y1: at.y + radius };
  const nearest = [...area.near(reach)].map((id) => ({ id, distance: distanceToPath(page, id, at) }))
    .filter(({ distance }) => distance <= radius).sort((a, b) => a.distance - b.distance);
  const tried = new Set<number>();
  let seeds = 0;
  for (const { id } of nearest) {
    if (tried.has(id)) continue;
    if (++seeds > SEEDS_TRIED) break;
    const group = grow(page, area, id);
    for (const member of group.members) tried.add(member);
    if (!group.symbol || !group.box) continue;
    const symbol = withoutAttachedLines(page, area, group.members);
    const edge = Math.max(symbol.box.x1 - symbol.box.x0, symbol.box.y1 - symbol.box.y0);
    if (edge < SYMBOL_MIN_EDGE_PT || straight(page, symbol.members)) return { paths: group.members, box: group.box };
    // A discarded leader may have been the nearest stroke. Its far end is not a tap on the equipment.
    if (symbol.members.length < group.members.length &&
        !symbol.members.some(member => distanceToPath(page, member, at) <= radius)) continue;
    return { paths: symbol.members, box: symbol.box };
  }
  return null;
}

// The extraction keeps a subpath up to 0.01 pt past the page's clip: a box is clamped to the page.
const unit = (value: number) => Math.min(1, Math.max(0, value));
const normalised = (box: Box, width: number, height: number): Box =>
  ({ x0: unit(box.x0 / width), y0: unit(box.y0 / height), x1: unit(box.x1 / width), y1: unit(box.y1 / height) });

function overlap(a: Box, b: Box) {
  const x = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), y = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return x > 0 && y > 0 ? x * y / Math.max(boxArea(a), boxArea(b), 1e-12) : 0;
}

/**
 * The example first (the copy that is the symbol tapped or framed), then the others in reading order: by rows of about
 * a symbol's height, from the top, each from the left.
 */
export function inReadingOrder(occurrences: readonly Occurrence[], example: Box | null) {
  if (!occurrences.length) return [];
  const heights = occurrences.map(({ box }) => box.y1 - box.y0).sort((a, b) => a - b);
  const band = Math.max(heights[Math.floor(heights.length / 2)], 1e-6);
  const centre = ({ box }: Occurrence) => boxCentre(box);
  const byTop = [...occurrences].sort((a, b) => centre(a).y - centre(b).y);
  const rows: Occurrence[][] = [];
  for (const occurrence of byTop) {
    const row = rows.at(-1);
    if (row && centre(occurrence).y - centre(row[0]).y <= band / 2) row.push(occurrence);
    else rows.push([occurrence]);
  }
  const ordered = rows.flatMap((row) => row.sort((a, b) => centre(a).x - centre(b).x));
  if (!example) return ordered;
  let first = -1, best = 0;
  ordered.forEach(({ box }, index) => {
    const score = overlap(box, example);
    if (score > best) { best = score; first = index; }
  });
  return first < 0 ? ordered : [ordered[first], ...ordered.slice(0, first), ...ordered.slice(first + 1)];
}

export type IdenticalSymbolsReading = { status: IdenticalSymbolsStatus; example: Box | null; occurrences: Occurrence[];
  setAside?: number; unpresented?: number };

/** The copy whose centre the example holds. */
function holds(example: Box, box: Box) {
  const x = (box.x0 + box.x1) / 2, y = (box.y0 + box.y1) / 2;
  return x >= example.x0 && x <= example.x1 && y >= example.y0 && y <= example.y1;
}

/** The same four edges, within a hundredth of the example's side: a smaller or shifted drawing is another one. */
function atSamePlace(box: Box, example: Box) {
  const dx = 0.01 * (example.x1 - example.x0), dy = 0.01 * (example.y1 - example.y0);
  return Math.abs(box.x0 - example.x0) <= dx && Math.abs(box.x1 - example.x1) <= dx
    && Math.abs(box.y0 - example.y0) <= dy && Math.abs(box.y1 - example.y1) <= dy;
}

/**
 * The copies as answered: the symbol tapped or framed always among them, added from its own box when the matcher stopped
 * (at its cap of matches, its time) before it reached it, else another copy would be shown as the one tapped; then
 * ordered from it, and only then cut to the answer's limit, so it stays first in a partial answer.
 */
function withTheExample(occurrences: readonly Occurrence[], example: Box | null, exampleLegend: boolean) {
  const all = example && !occurrences.some(({ box }) => holds(example, box)) ? [...occurrences, { box: example, legend: exampleLegend }]
    : occurrences;
  return inReadingOrder(all, example).slice(0, IDENTICAL_SYMBOLS_LIMITS.occurrences);
}
export type VectorReading = { page: VectorPageExtraction; index: SymbolIndex; area: SymbolNeighbourhood;
  outlines?: OutlineSource;
  matchZones?: (pattern: SymbolPattern) => ReturnType<typeof vectorSymbolHitsInSlices>;
  /** Whether a point (in points) lies on the installation; null when the legend's regions could not be read in their
   *  time: then no copy is said to be a legend's. */
  onInstallation: ((point: Point) => boolean) | null };
/** The request's abort, asked between the match's slices and inside them. */
export type MatchBudget = { aborted?: () => boolean };
export type FrameHint = (box: Box) => void;

async function vectorReading({ page, index, onInstallation, matchZones }: VectorReading, paths: number[] | null, deadline: number,
  example: Box | null, budget: MatchBudget = {}): Promise<IdenticalSymbolsReading | null> {
  const pattern = symbolPatternOrNull(page, index, paths);
  if (!pattern) return null;
  const { width, height } = page;
  const found = matchZones ? await matchZones(pattern) : await vectorSymbolHitsInSlices(page, pattern, deadline, { index, aborted: budget.aborted ?? (() => false),
    keep: (centre) => centre.x >= 0 && centre.x <= width && centre.y >= 0 && centre.y <= height });
  const legendAt = (x: number, y: number) => onInstallation ? !onInstallation({ x, y }) : false;
  // A legend's copy is shown as one, whatever its doubts; the others doubted come after the copies, most probable first.
  const occurrences = found.hits.map(({ x, y, box, doubts }): Occurrence => {
    const legend = legendAt(x, y);
    return { box: normalised(box, width, height), legend, ...(doubts.length && !legend ? { doubts } : {}) };
  });
  const questions = occurrences.filter(({ doubts }) => doubts);
  const copies = occurrences.filter(({ doubts }) => !doubts);
  const limited = found.limited
    || copies.length + Math.min(questions.length, QUESTIONS_PRESENTED) > IDENTICAL_SYMBOLS_LIMITS.occurrences;
  const shown = example ? normalised(example, width, height) : null;
  const exampleLegend = example ? legendAt((example.x0 + example.x1) / 2, (example.y0 + example.y1) / 2) : false;
  // A question asked at the example's own place is the example: shown once, first, with its doubt (#1552).
  const own = questions.filter(({ box }) => shown && atSamePlace(box, shown));
  const asked = own.length && !copies.some(({ box }) => holds(shown!, box)) ? [own[0]] : [];
  // Every question the list leaves out, by the questions' limit or the list's, is announced.
  const listed = presentQuestions(withTheExample([...copies, ...asked], shown, exampleLegend),
    questions.filter((question) => !own.includes(question)), IDENTICAL_SYMBOLS_LIMITS.occurrences);
  return { status: limited ? "limited" : "vector", example: shown, occurrences: listed.shown,
    ...(found.setAside ? { setAside: found.setAside } : {}),
    ...(listed.unpresented ? { unpresented: listed.unpresented } : {}) };
}

/** Exclude room boundaries around long captions, text boxes and narrow hatch strips from a tap.
 * A member may still explicitly frame them. Small equipment codes stay with their symbol. */
function background(page: VectorPageExtraction, { box, paths }: { box: Box; paths: number[] }) {
  const w = box.x1 - box.x0, h = box.y1 - box.y0, edge = Math.max(w, h);
  if (Math.min(w, h) < Math.min(1, edge / 10)) return true;
  const border = paths.length === 1 && page.paths[paths[0]].count <= 5;
  if (!border && edge <= 64) return false;
  return page.texts.some(t => {
    if (!/\S\s+\S/.test(t.str) || Math.abs(t.width) < 0.6 * edge) return false;
    return boxContains(box, textCentre(t));
  });
}

/** CAD can encode a thick stroke as adjoining triangles. Their fill rule is ambiguous, so
 * never use them as a vector seed. A separate stroke crossing a group in the same pen gives
 * a frame to verify against the rendered pixels, leaving an attached pipe of another pen out. */
function ambiguousFrame(page: VectorPageExtraction, area: SymbolNeighbourhood, point: Point, paths: number[], seen: Set<number>) {
  if (seen.size > 256) return;
  // Keyed by the pen's colour and layer, the only properties of the pen the fills depend on.
  const fillsByPen = new Map<string, number[]>();
  for (const id of seen) {
    const p = page.paths[id], pen = page.groups[p.group];
    if (pen.fill || p.clipped || !area.candidate(id)) continue;
    const key = JSON.stringify([pen.color, pen.layer]);
    let fills = fillsByPen.get(key);
    if (!fills) {
      fills = paths.filter(i => {
        const g = page.groups[page.paths[i].group];
        return g.ambiguousFill && !g.knockout && g.color === pen.color && g.layer === pen.layer;
      });
      fillsByPen.set(key, fills);
    }
    if (fills.length < 3) continue;
    const frame = groupBox(area, fills);
    const { x0, y0, x1, y1 } = frame;
    const w = x1 - x0, h = y1 - y0, centre = boxCentre(frame);
    if (Math.min(w, h) < 5 || Math.max(w, h) > 32 || Math.abs(point.x - centre.x) > w / 3 ||
        Math.abs(point.y - centre.y) > h / 3 || !within(area.boxOf(id), { x0, y0, x1, y1 }) ||
        !segmentsOf(page, id).some(segment => distanceToSegment(centre, segment) <= 1)) continue;
    return normalised({ x0: x0 - 1, y0: y0 - 1, x1: x1 + 1, y1: y1 + 1 }, page.width, page.height);
  }
}

/** The compact page can check contours directly even if a surrounding hatch would
 * exceed the local symbol index budget. A contour by itself never confirms a copy. */
export async function outlineReading(page: OutlinePage, outlines: OutlineSource, point: OutlineTap, stop: () => boolean,
  onInstallation: VectorReading["onInstallation"], picked?: Box): Promise<IdenticalSymbolsReading | null> {
  const resolved = await recoverOutline(page, outlines, point, picked, stop);
  if (!resolved) return null;
  if (resolved === "limited") return limitedIdenticalSymbols();
  return reviewContours(page, point, resolved, "vector", onInstallation);
}

/** Recovered outlines are suggestions for review, including on scanned sheets. */
export function reviewContours(page: { width: number; height: number }, point: Point, resolved: { found: Box[]; limited: boolean },
  status: "vector" | "raster", onInstallation?: VectorReading["onInstallation"]): IdenticalSymbolsReading {
  const [example, ...others] = resolved.found.map((box): Occurrence => {
    return { box: normalised(box, page.width, page.height), legend: onInstallation?.(boxCentre(box)) === false };
  });
  const copies = [example, ...others.filter(o => o.legend)];
  const questions = others.filter(o => !o.legend).map((o): Occurrence => ({ ...o, doubts: ["stroke"] }));
  // If the review bar cannot show all suggestions, keep the local ones first.
  const distance = ({ box }: Occurrence) => Math.hypot((box.x0 + box.x1) * page.width / 2 - point.x,
    (box.y0 + box.y1) * page.height / 2 - point.y);
  if (questions.length > QUESTIONS_PRESENTED) questions.sort((a, b) => distance(a) - distance(b));
  const list = presentQuestions(copies, questions, IDENTICAL_SYMBOLS_LIMITS.occurrences);
  return { status: resolved.limited ? "limited" : status, example: example.box,
    occurrences: [...copies, ...inReadingOrder(list.shown.slice(copies.length), null)],
    ...(list.unpresented ? { unpresented: list.unpresented } : {}) };
}

// A small white cover may join the group it hides. In that case the ordinary matcher
// must not select the cover itself as the example, bypassing the outline check.
function hasInk(page: VectorPageExtraction, ids: number[]) {
  const top = page.paths[ids[ids.length - 1]], group = page.groups[top.group];
  const cover = group.fill && !group.knockout && group.compoundFill === undefined && isNearWhite(group.color);
  return ids.some(id => {
    const path = page.paths[id];
    if (isNearWhite(page.groups[path.group].color)) return false;
    if (!cover) return true;
    for (let k = path.start; k < path.start + path.count; k++) {
      const point = { x: page.points[2 * k], y: page.points[2 * k + 1] };
      if (!pointInRing(point, page.points, top.start, top.count)) return true;
    }
    return false;
  });
}

/**
 * The symbol tapped at a normalised point of a vector page and its copies, or `no_symbol`, matched in slices that let the
 * server serve its other requests, until the deadline or the request's abort.
 */
export async function identicalSymbolsAtPoint(reading: VectorReading, at: { x: number; y: number; tolerance: number },
  deadline: number, budget: MatchBudget = {}, suggestFrame?: FrameHint): Promise<IdenticalSymbolsReading> {
  const { page, index, area } = reading;
  const point = { x: at.x * page.width, y: at.y * page.height, radiusOnPage: at.tolerance * page.width };
  const candidate = symbolAtPoint(page, area, point, tapRadius(at.tolerance, page.width));
  const symbol = candidate && !background(page, candidate) && hasInk(page, candidate.paths) ? candidate : null;
  const stop = () => performance.now() >= deadline || !!budget.aborted?.();
  const outlines = reading.outlines ?? { length: page.paths.length, path: (i: number) => page.paths[i],
    nearby: (box: Box) => area.near(box, true) };
  // A group reached only through the tap tolerance (often an adjacent leader) is a fallback,
  // not a reason to ignore a contour that actually contains the tap.
  const under = symbol && boxContains(symbol.box, point) ? symbol : null;
  // A large off-centre group can be a duct running across the equipment.
  const offCentre = under && distance(boxCentre(under.box), point) > 16;
  if (!under || under.paths.length === 1 || offCentre) {
    const result = await outlineReading(page, outlines, point, stop, reading.onInstallation, offCentre ? undefined : under?.box);
    // An optional outline search hitting its own cap must not discard a valid foreground symbol.
    if (result && (result.example || !symbol)) return result;
  }
  if (stop()) return limitedIdenticalSymbols();
  if (!symbol) return { status: "no_symbol", example: null, occurrences: [] };
  // Only what the matcher sees as printed can seed it.
  const seen = new Set(index.inside({ x0: symbol.box.x0 - JOIN_PT, y0: symbol.box.y0 - JOIN_PT,
    x1: symbol.box.x1 + JOIN_PT, y1: symbol.box.y1 + JOIN_PT }));
  const seed = symbolSeedPaths(page, symbol.paths.filter((id) => seen.has(id)), index.paintedWith);
  if (!seed && suggestFrame && symbol.paths.length >= 3) {
    const hint = ambiguousFrame(page, area, point, symbol.paths, seen);
    if (hint) suggestFrame(hint);
  }
  return await vectorReading(reading, seed, deadline, symbol.box, budget) ?? { status: "no_symbol", example: null, occurrences: [] };
}

/** The drawing framed by a normalised box of a vector page and its copies, or null when the box holds no symbol. */
export async function identicalSymbolsInBox(reading: VectorReading, box: Box, deadline: number, budget: MatchBudget = {}) {
  const { page, index } = reading;
  const framed = { x0: box.x0 * page.width, y0: box.y0 * page.height, x1: box.x1 * page.width, y1: box.y1 * page.height };
  // What legendSymbolPaths takes from a framed box (vectorPattern), kept to say where the example is.
  const seed = index.inside(framed);
  if (!seed.length) return null;
  const example = emptyBox();
  for (const id of seed) {
    const { start, count } = page.paths[id];
    for (let i = start; i < start + count; i++) extendBox(example, page.points[2 * i], page.points[2 * i + 1]);
  }
  return vectorReading(reading, symbolSeedPaths(page, seed, index.paintedWith), deadline, example, budget);
}

/**
 * The ink framed by a normalised box of a scanned page and its copies, found by the raster matcher. `onInstallation`
 * reads a normalised centre (a scan has no text to place a legend: by default, every copy is on the installation).
 */
export function identicalRasterSymbols(raster: Parameters<typeof cropRasterSymbol>[0], box: Box, deadline: number,
  onInstallation: (point: Point) => boolean = () => true, aborted?: () => boolean, drawing = false): IdenticalSymbolsReading {
  const template: RasterSymbol | null = cropRasterSymbol(raster, box);
  if (!template) return { status: "no_symbol", example: null, occurrences: [] };
  const result = matchRasterSymbol(raster, template, { scale: 1, deadline, maxHits: IDENTICAL_SYMBOLS_LIMITS.occurrences, aborted, drawing,
    eligible: (centre) => centre.x >= 0 && centre.x <= 1 && centre.y >= 0 && centre.y <= 1 });
  if (!result.searched) return { status: result.limited ? "limited" : "unreadable", example: null, occurrences: [] };
  // The matcher has already grouped alignments using the strokes of
  // the template. Distance alone would merge distinct nearby frames.
  const occurrences = result.occurrences.map((hit) => ({
    box: normalised(hit.box, raster.width, raster.height),
    legend: !onInstallation({ x: hit.x / raster.width, y: hit.y / raster.height }),
  }));
  const framed = withTheExample(occurrences, box, !onInstallation({ x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 }));
  const example = framed.length && overlap(framed[0].box, box) > 0 ? framed[0].box : box;
  return { status: result.limited ? "limited" : "raster", example, occurrences: framed };
}
