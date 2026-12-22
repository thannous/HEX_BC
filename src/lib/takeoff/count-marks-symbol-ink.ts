import { isNearWhite } from "./vectors/colors";
import { shownGroups, type VectorPageExtraction } from "./vectors/extraction";
import { emptyBox, extendBox, pointInRing, textCentre, type Box, type Point } from "./vectors/geometry";
import {
  copyLikelihood, normalizedLettering, PEN_DIFFERENCE, penDifference, referenceScale, sameSize, sizeRatio, SYMBOL_DOUBTS, withSizeDoubt, type SymbolDoubt,
} from "./bench/count-pins/symbol-doubts";

/**
 * The count's second vector matcher: it compares what is printed, not how the file is written. The first one (symbols.ts)
 * pairs subpaths vertex for vertex, which a real sheet defeats: a fixture exported as six hundred separate strokes, an arc
 * cut elsewhere once turned, a tank half hidden by a wall. Here the example becomes evenly spaced points of ink, each with
 * the direction of its stroke. A long stroke of the page lined up with one of the example's gives a placement, at any
 * angle and mirrored; the placement is kept when the page prints ink, in the same direction, under the example's points.
 *
 * A copy without doubt shows every part of the example. A copy showing most of it is asked (`hidden`), as are another pen,
 * another size or a mark in plus in the example's pen. Pure computation over an extracted page.
 */

/** Points of ink taken on an example at most; fewer than the minimum, it is no symbol. */
const MAX_SAMPLES = 420;
const MIN_SAMPLES = 24;
/**
 * The ink an example must hold, against its diagonal. A cross holds 1.41 of it, any closed outline 2 or more; an arc, a
 * corner or a few dashes hold less, and a sheet is full of them: they would be counted everywhere.
 */
const MIN_INK = 1.35;
/** The example's strokes tried as a baseline, the longest and most scattered first. */
const MAX_BASELINES = 12;
/** Of them, those a page is searched with: the rarest lengths there, so that one hidden stroke does not lose a copy. */
const TRIED_BASELINES = 8;
/** An example is a symbol, not a room: past this many strokes framed, it is none. */
const MAX_EXAMPLE_STROKES = 20_000;
/** The cells the strokes of a page may cross in its grid, all together: past it, the page is no drawing to search so. */
const MAX_HELD = 40_000_000;
/** The shares of the example's ink a copy must show: to be asked, and to be counted. */
const ASKED_COVERAGE = 0.68;
const COUNTED_COVERAGE = 0.92;
/** A copy of another size, or in another pen, is asked only when it is otherwise whole: ink by chance fits a small shape. */
const WHOLE_COVERAGE = 0.9;
/** The places of a copy looked at for its fills, per side, and the share of them that must differ to ask. */
const FILL_PLACES = 12;
const FILL_DIFFERENCE = 0.08;
/**
 * Points missing side by side, past this share of the example's, are a part of it that is not there: a mark that tells it
 * from another symbol, or what a wall covers. A few missing here and there are the export's.
 */
const MISSING_PART = 0.03;
/** Ink in plus, wholly inside the copy and in its pen, past this share of the example's: a mark the example lacks. */
const EXTRA_INK = 0.05;
/** Another pen drawing over the example's points is a part of it past this share of them; less is a wall it stands against. */
const DRAWN_OVER = 0.25;
/**
 * The share of a copy lying on lines that go on straight past it, to ask: the cell of a ceiling grid, of a table, of a
 * tiling is no luminaire. The example may stand against a wall or in such a grid itself: what counts is the share in plus
 * of its own, or almost all of the copy. Fixtures standing edge to edge share less than that with their neighbours.
 */
const PASSING_IN_PLUS = 0.6;
const PASSING_MOST = 0.7;
/** The turns kept at one place, besides the fullest. */
const MAX_TURNS = 8;
/** The sizes looked for around the example's, as the page's other matcher does. */
const MIN_SCALE = 0.4;
const MAX_SCALE = 2.5;
const DIRECTION = Math.cos((16 * Math.PI) / 180);
const STRAIGHT = Math.cos((2.5 * Math.PI) / 180);
/** Two strokes drawn one after the other within this distance are one line of the pen. */
const JOINT = 0.06;

type Ink = {
  /** x0, y0, x1, y1 per stroke, its pen (a group of the page), its subpath and its run: strokes drawn one after the other, end to end. */
  xy: Float32Array; pen: Uint32Array; path: Uint32Array; run: Uint32Array; count: number;
  /**
   * What a copy is found by, sorted by length: the straight stretches of the runs, and the chord of each curved one (from
   * its start to its end, or to its farthest point when it closes). The same four numbers per line, its length, its pen
   * and its run.
   */
  lines: Float32Array; lengths: Float32Array; linePen: Uint32Array; lineRun: Uint32Array;
  /** The strokes by the cell of the page they cross: a cell's are held[starts[cell]] to held[starts[cell + 1] - 1]. */
  grid: { cell: number; columns: number; rows: number; starts: Uint32Array; held: Uint32Array };
  /** Where the page prints at all, and in which directions: wide by design, it refuses most wrong placements at once. */
  trace: { cell: number; columns: number; rows: number; directions: Uint8Array };
  near: (x: number, y: number, reach: number, visit: (stroke: number) => boolean | void) => void;
};
export type InkPage = { page: VectorPageExtraction; ink: Ink;
  /** The page's groups drawn in a pen, or in one near enough (PEN_DIFFERENCE). */
  samePens: (color: string) => Uint8Array;
  /** The groups whose contours are where paint starts or stops, when some are not (ambiguousFill: contours that overlap). */
  sureEdges: Uint8Array | null;
  /** The page's fills and their lettering, sorted by height (within). */
  fills: Fill[]; texts: Lettering[] };
/**
 * One contour filled: `paints` is false for a hole of its compound fill (`compound`), and for a fill in the paper's colour;
 * null when its contours overlap, so that what is painted inside is not known.
 */
type Fill = Box & { start: number; count: number; order: number; compound: number | null; paper: boolean; paints: boolean | null };
type Lettering = Box & Point & { h: number; str: string; dx: number; dy: number };

type Sample = { x: number; y: number; dx: number; dy: number; pen: string };
type Baseline = { x0: number; y0: number; x1: number; y1: number; length: number; pen: string };
export type InkPattern = {
  samples: Sample[]; order: number[]; step: number; baselines: Baseline[]; diagonal: number; pen: string;
  half: { x: number; y: number }; text: string; ink: number; fills: (boolean | null)[];
  /** The share of its points on lines that go on straight past it. */
  passing: number;
  /** What another pen draws again over a good part of its points: the outline of a fill in another colour. */
  over: Sample[][];
};
type Pose = { a: number; b: number; mirror: 1 | -1; x: number; y: number; scale: number };
export type InkHit = { x: number; y: number; box: Box; scale: number; coverage: number; doubts: SymbolDoubt[]; model: boolean;
  /** The size the page's copies are measured against (referenceScale). */
  reference: number;
  /** Drawn mostly by subpaths the vertex matcher already answered for. */
  taken: boolean };

/** The page's printed strokes and where they are; null when stopped, or past what a grid of them may hold. */
export function indexInkPage(page: VectorPageExtraction, stopped: () => boolean = () => false): InkPage | null {
  const shown = shownGroups(page);
  // The contour of a hole is seen like any other: it is where the paint stops.
  const drawn = page.groups.map((group, g) => shown[g] && !isNearWhite(group.color));
  let total = 0;
  for (const path of page.paths) if (drawn[path.group]) total += path.count;
  const xy = new Float32Array(total * 4), pen = new Uint32Array(total), from = new Uint32Array(total), run = new Uint32Array(total);
  let count = 0, runs = 0;
  for (const [id, path] of page.paths.entries()) {
    if (!drawn[path.group]) continue;
    const steps = path.count - 1 + Number(path.closed && path.count > 2);
    for (let i = 0; i < steps; i++) {
      const p = 2 * (path.start + i), q = 2 * (path.start + ((i + 1) % path.count));
      const x0 = page.points[p], y0 = page.points[p + 1], x1 = page.points[q], y1 = page.points[q + 1];
      if (Math.hypot(x1 - x0, y1 - y0) < 0.01) continue;
      const k = 4 * count;
      const joins = count > 0 && pen[count - 1] === path.group && Math.hypot(x0 - xy[k - 2], y0 - xy[k - 1]) <= JOINT;
      if (!joins) runs++;
      xy[k] = x0; xy[k + 1] = y0; xy[k + 2] = x1; xy[k + 3] = y1;
      pen[count] = path.group;
      from[count] = id;
      run[count++] = runs;
    }
  }

  const joined: number[] = [], owners: number[] = [];
  const add = (first: number, x0: number, y0: number, x1: number, y1: number) => {
    joined.push(x0, y0, x1, y1);
    owners.push(first);
  };
  for (let first = 0, after = 0; first < count; first = after) {
    const x = xy[4 * first], y = xy[4 * first + 1];
    let from = first, bends = 0, farthest = 0, fx = x, fy = y;
    for (after = first; after < count && run[after] === run[first]; after++) {
      const k = 4 * after;
      const away = Math.hypot(xy[k + 2] - x, xy[k + 3] - y);
      if (away > farthest) { farthest = away; fx = xy[k + 2]; fy = xy[k + 3]; }
      if (after === from) continue;
      const ux = xy[k] - xy[4 * from], uy = xy[k + 1] - xy[4 * from + 1], vx = xy[k + 2] - xy[k], vy = xy[k + 3] - xy[k + 1];
      if (ux * vx + uy * vy >= STRAIGHT * Math.hypot(ux, uy) * Math.hypot(vx, vy)) continue;
      add(first, xy[4 * from], xy[4 * from + 1], xy[k], xy[k + 1]);
      from = after;
      bends++;
    }
    const ex = xy[4 * after - 2], ey = xy[4 * after - 1];
    add(first, xy[4 * from], xy[4 * from + 1], ex, ey);
    // A curve is found by its chord: its flattening may differ from one copy to the next, its ends do not.
    if (bends > 1) {
      const chord = Math.hypot(ex - x, ey - y);
      if (chord > 0.3 * farthest) add(first, x, y, ex, ey);
      else add(first, x, y, fx, fy);
    }
  }
  const measured = Float32Array.from(owners, (_, i) => Math.hypot(joined[4 * i + 2] - joined[4 * i], joined[4 * i + 3] - joined[4 * i + 1]));
  const order = Uint32Array.from(owners, (_, i) => i).sort((a, b) => measured[a] - measured[b]);
  const lines = new Float32Array(joined.length), lengths = new Float32Array(order.length);
  const linePen = new Uint32Array(order.length), lineRun = new Uint32Array(order.length);
  order.forEach((from, to) => {
    for (let k = 0; k < 4; k++) lines[4 * to + k] = joined[4 * from + k];
    lengths[to] = measured[from];
    linePen[to] = pen[owners[from]];
    lineRun[to] = run[owners[from]];
  });

  // A grid of the strokes, in two passes: how many per cell, then which.
  const cell = Math.max(2, Math.sqrt((page.width * page.height) / Math.max(4096, Math.min(6_000_000, count * 24))));
  const columns = Math.max(1, Math.ceil(page.width / cell)), rows = Math.max(1, Math.ceil(page.height / cell));
  const clampColumn = (x: number) => Math.max(0, Math.min(columns - 1, Math.floor(x / cell)));
  const clampRow = (y: number) => Math.max(0, Math.min(rows - 1, Math.floor(y / cell)));
  const cellsOf = (i: number, visit: (cell: number) => void) => {
    const x0 = xy[4 * i], y0 = xy[4 * i + 1], x1 = xy[4 * i + 2], y1 = xy[4 * i + 3];
    const top = clampRow(Math.min(y0, y1)), bottom = clampRow(Math.max(y0, y1));
    for (let row = top; row <= bottom; row++) {
      let left = Math.min(x0, x1), right = Math.max(x0, x1);
      if (top !== bottom) {
        const at = (y: number) => x0 + ((x1 - x0) * (y - y0)) / (y1 - y0);
        const a = at(row * cell), b = at((row + 1) * cell);
        left = Math.max(left, Math.min(a, b));
        right = Math.min(right, Math.max(a, b));
      }
      for (let column = clampColumn(left); column <= clampColumn(right); column++) visit(row * columns + column);
    }
  };
  const starts = new Uint32Array(columns * rows + 1);
  let visits = 0;
  for (let i = 0; i < count; i++) {
    cellsOf(i, (at) => { starts[at + 1]++; visits++; });
    if (visits > MAX_HELD || (i % 4096 === 0 && stopped())) return null;
  }
  for (let i = 0; i < columns * rows; i++) starts[i + 1] += starts[i];
  const held = new Uint32Array(starts[columns * rows]), next = starts.slice();
  for (let i = 0; i < count; i++) {
    cellsOf(i, (at) => { held[next[at]++] = i; });
    if (i % 4096 === 0 && stopped()) return null;
  }

  /** The strokes of the cells within `reach` of a point (some twice); `visit` answers true to stop. */
  const near: Ink["near"] = (x, y, reach, visit) => {
    const left = clampColumn(x - reach), right = clampColumn(x + reach), bottom = clampRow(y + reach);
    for (let row = clampRow(y - reach); row <= bottom; row++) {
      for (let column = left; column <= right; column++) {
        const at = row * columns + column;
        for (let k = starts[at]; k < starts[at + 1]; k++) if (visit(held[k])) return;
      }
    }
  };
  const byPen = new Map<string, Uint8Array>();
  const samePens = (color: string) => {
    let groups = byPen.get(color);
    if (!groups) byPen.set(color, groups = Uint8Array.from(page.groups, (group) => Number(penDifference(group.color, color) <= PEN_DIFFERENCE)));
    return groups;
  };
  const fills = page.paths.flatMap((path, order): Fill[] => {
    const group = page.groups[path.group];
    if (!group.fill || !shown[path.group] || path.count < 3) return [];
    const box = emptyBox();
    for (let i = path.start; i < path.start + path.count; i++) extendBox(box, page.points[2 * i], page.points[2 * i + 1]);
    const paper = isNearWhite(group.color);
    return [{ ...box, start: path.start, count: path.count, order, compound: group.compoundFill ?? null, paper,
      paints: group.ambiguousFill ? null : !group.knockout && !paper }];
  }).sort((a, b) => a.y0 - b.y0);
  const texts = page.texts.flatMap((text): Lettering[] => {
    if (!text.str.trim()) return [];
    const { x, y } = textCentre(text);
    const dx = Math.cos(text.angle) * text.width / 2, dy = Math.sin(text.angle) * text.width / 2;
    return [{ x, y, h: text.height, str: text.str, dx, dy,
      x0: x - Math.abs(dx), y0: y - Math.abs(dy), x1: x + Math.abs(dx), y1: y + Math.abs(dy) }];
  }).sort((a, b) => a.y0 - b.y0);
  const sureEdges = page.groups.some((group) => group.ambiguousFill) ? Uint8Array.from(page.groups, (group) => Number(!group.ambiguousFill)) : null;
  const trace = inkTrace(page, xy, count, stopped);
  return trace && { page, samePens, sureEdges, fills, texts, ink: { xy, pen, path: from, run, count, lines, lengths, linePen, lineRun, near, grid: { cell, columns, rows, starts, held }, trace } };
}

/** The cells of the trace's side, in points: finer, the trace of an A0 sheet would weigh more than its drawing. */
const TRACE_CELL = 0.75;
const TRACE_CELLS = 40_000_000;
/** The trace reaches this far around the ink, at least as far as any placement is searched. */
const TRACE_REACH = 1.2;

/** A direction modulo a half turn, as one of eight. */
const eighth = (dx: number, dy: number) => Math.round((Math.atan2(dy, dx) * 8) / Math.PI + 16) & 7;

function inkTrace(page: VectorPageExtraction, xy: Float32Array, count: number, stopped: () => boolean): Ink["trace"] | null {
  const cell = Math.max(TRACE_CELL, Math.sqrt((page.width * page.height) / TRACE_CELLS));
  const columns = Math.ceil(page.width / cell) + 1, rows = Math.ceil(page.height / cell) + 1;
  const directions = new Uint8Array(columns * rows);
  for (let i = 0; i < count; i++) {
    if (i % 4096 === 0 && stopped()) return null;
    const x = xy[4 * i], y = xy[4 * i + 1], dx = xy[4 * i + 2] - x, dy = xy[4 * i + 3] - y;
    const size = Math.hypot(dx, dy), steps = Math.max(1, Math.ceil(size / cell));
    const bin = eighth(dx, dy);
    // A stroke shorter than the reach has no reliable direction: it stands for all.
    const bits = size <= TRACE_REACH ? 255 : (1 << bin) | (1 << ((bin + 1) & 7)) | (1 << ((bin + 7) & 7));
    for (let step = 0; step <= steps; step++) {
      const column = Math.floor((x + (dx * step) / steps) / cell), row = Math.floor((y + (dy * step) / steps) / cell);
      if (column >= 0 && row >= 0 && column < columns && row < rows) directions[row * columns + column] |= bits;
    }
  }
  // Widened once for all the strokes, along the rows then along the columns.
  const around = Math.ceil((TRACE_REACH + cell / 2) / cell), line = new Uint8Array(columns);
  for (let row = 0; row < rows; row++) {
    if (row % 256 === 0 && stopped()) return null;
    line.set(directions.subarray(row * columns, (row + 1) * columns));
    for (let away = 1; away <= around; away++) {
      for (let column = away; column < columns; column++) {
        directions[row * columns + column] |= line[column - away];
        directions[row * columns + column - away] |= line[column];
      }
    }
  }
  const above = Array.from({ length: around + 1 }, () => new Uint8Array(columns));
  for (let row = 0; row < rows; row++) {
    if (row % 256 === 0 && stopped()) return null;
    // The row as it was, kept for the next ones; those below are still as they were.
    above.unshift(above.pop()!);
    above[0].set(directions.subarray(row * columns, (row + 1) * columns));
    for (let away = 1; away <= around; away++) {
      const before = above[away], after = (row + away) * columns, here = row * columns;
      if (row >= away) for (let column = 0; column < columns; column++) directions[here + column] |= before[column];
      if (row + away < rows) for (let column = 0; column < columns; column++) directions[here + column] |= directions[after + column];
    }
  }
  return { cell, columns, rows, directions };
}

/** The stroke printed under a point in a direction (modulo a half turn), in the pens allowed; -1 when the page prints none. */
function strokeUnder({ xy, pen, grid }: Pick<Ink, "xy" | "pen" | "grid">, x: number, y: number, dx: number, dy: number, reach: number, allowed?: Uint8Array) {
  // Asked millions of times on a dense sheet: the loops are written out, the direction is checked first.
  const { cell, columns, rows, starts, held } = grid;
  const left = Math.max(0, Math.floor((x - reach) / cell)), right = Math.min(columns - 1, Math.floor((x + reach) / cell));
  const top = Math.max(0, Math.floor((y - reach) / cell)), bottom = Math.min(rows - 1, Math.floor((y + reach) / cell));
  const square = reach * reach;
  for (let row = top; row <= bottom; row++) {
    for (let column = left; column <= right; column++) {
      const at = row * columns + column;
      for (let k = starts[at], end = starts[at + 1]; k < end; k++) {
        const i = held[k], o = 4 * i;
        const x0 = xy[o], y0 = xy[o + 1], ux = xy[o + 2] - x0, uy = xy[o + 3] - y0;
        const n = ux * ux + uy * uy, turn = ux * dx + uy * dy;
        // A stroke shorter than the reach has no reliable direction.
        if (turn * turn < DIRECTION * DIRECTION * n && n > square) continue;
        const px = x - x0, py = y - y0, along = px * ux + py * uy;
        const t = along <= 0 ? 0 : along >= n ? 1 : along / n;
        const ex = px - t * ux, ey = py - t * uy;
        if (ex * ex + ey * ey <= square && (!allowed || allowed[pen[i]])) return i;
      }
    }
  }
  return -1;
}

/** The distance a point of ink may be off its place, in the page's points: the drawing's rounding, then its size. */
const reachFor = (diagonal: number) => Math.max(0.2, Math.min(0.8, 0.02 * diagonal));

/** Whether a line drawn inside the box goes on straight past it: a pipe or a wall crossing the example, no part of it. */
function leavesBox(ink: Ink, line: ArrayLike<number>, box: Box, reach: number) {
  const length = Math.hypot(line[2] - line[0], line[3] - line[1]);
  if (length < 4 * reach) return false;
  const dx = (line[2] - line[0]) / length, dy = (line[3] - line[1]) / length;
  const past = 6 * reach;
  for (const [x, y, sign] of [[line[2], line[3], 1], [line[0], line[1], -1]]) {
    // From the line's own end, which may lie past the box already.
    for (let step = 0; ; step += reach) {
      const px = x + sign * dx * step, py = y + sign * dy * step;
      if (step && strokeUnder(ink, px, py, dx, dy, reach / 2) < 0) break;
      if (px < box.x0 - past || px > box.x1 + past || py < box.y0 - past || py > box.y1 + past) return true;
    }
  }
  return false;
}

/** The items, sorted by y0, that lie wholly inside the box, give or take a margin. */
function within<T extends Box>(items: readonly T[], box: Box, margin: number) {
  let low = 0, high = items.length;
  while (low < high) { const mid = (low + high) >> 1; if (items[mid].y0 < box.y0 - margin) low = mid + 1; else high = mid; }
  const inside: T[] = [];
  for (; low < items.length && items[low].y0 <= box.y1 + margin; low++) {
    const item = items[low];
    if (item.x0 >= box.x0 - margin && item.x1 <= box.x1 + margin && item.y1 <= box.y1 + margin) inside.push(item);
  }
  return inside;
}

/** The lettering printed inside a placement, as compared (normalizedLettering); a label running across it is not its own. */
function letteringIn({ texts }: InkPage, half: { x: number; y: number }, t: Pose, box: Box) {
  const margin = 0.5 / t.scale;
  const inside = within(texts, box, 0.5).filter(({ x, y, h, dx, dy }) => {
    const p = unplace(t, x - dx, y - dy), q = unplace(t, x + dx, y + dy);
    if (![p, q].every((at) => Math.abs(at.x) <= half.x + margin && Math.abs(at.y) <= half.y + margin)) return false;
    // Nor is one taller than the symbol, measured across its own baseline.
    const width = Math.hypot(q.x - p.x, q.y - p.y);
    return h / t.scale <= 2 * (half.x * Math.abs(q.y - p.y) + half.y * Math.abs(q.x - p.x)) / width + margin;
  });
  // In reading order along its own baseline: lettering is often kept upright in a symbol turned around it.
  const angle = Math.atan2(inside.reduce((sum, { dy }) => sum + dy, 0), inside.reduce((sum, { dx }) => sum + dx, 0));
  const c = Math.cos(angle), s = Math.sin(angle);
  const along = (t: Point) => t.x * c + t.y * s, across = (t: Point) => t.y * c - t.x * s;
  inside.sort((a, b) => Math.abs(across(a) - across(b)) > Math.min(a.h, b.h) / 2 ? across(a) - across(b) : along(a) - along(b));
  return normalizedLettering(inside.map(({ str }) => str));
}

/**
 * The example framed on the page, as points of ink; null when what is framed is no symbol (a line, a corner, a dot).
 * Lines that go on past the frame are left out: a pipe crossing the example, the wall it stands against.
 */
export function inkPattern(source: InkPage, box: Box): InkPattern | null {
  const { page, ink, samePens } = source;
  const { xy, pen } = ink;
  const frame = Math.hypot(box.x1 - box.x0, box.y1 - box.y0);
  const reach = reachFor(frame);
  const seen = new Set<number>();
  ink.near((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, Math.max(box.x1 - box.x0, box.y1 - box.y0) / 2, (i) => { seen.add(i); });
  const framedPoint = (x: number, y: number) => x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1;
  const strokes = [...seen].filter((i) => framedPoint(xy[4 * i], xy[4 * i + 1]) && framedPoint(xy[4 * i + 2], xy[4 * i + 3]))
    .sort((a, b) => a - b);
  if (strokes.length > MAX_EXAMPLE_STROKES) return null;
  // The symbol's pen is the one that draws most of the frame. What another pen draws there and continues past the frame, from
  // stroke to touching stroke, is another drawing: a pipe reaching the fixture, a label's arrow.
  const lengthOf = (i: number) => Math.hypot(xy[4 * i + 2] - xy[4 * i], xy[4 * i + 3] - xy[4 * i + 1]);
  const drawnBy = new Map<string, number>();
  for (const i of strokes) drawnBy.set(page.groups[pen[i]].color, (drawnBy.get(page.groups[pen[i]].color) ?? 0) + lengthOf(i));
  const main = [...drawnBy].sort((left, right) => right[1] - left[1])[0]?.[0];
  if (!main) return null;
  const mainPens = samePens(main), framed = new Set(strokes), passing = new Set<number>();
  const pending = [...seen].filter((i) => !framed.has(i) && !mainPens[pen[i]]);
  for (let i = pending.pop(); i !== undefined; i = pending.pop()) {
    for (const end of [0, 2]) {
      const x = xy[4 * i + end], y = xy[4 * i + end + 1];
      if (!framedPoint(x, y)) continue;
      ink.near(x, y, 2 * JOINT, (j) => {
        if (pen[j] !== pen[i!] || !framed.has(j) || passing.has(j)) return;
        if (Math.min(Math.hypot(xy[4 * j] - x, xy[4 * j + 1] - y), Math.hypot(xy[4 * j + 2] - x, xy[4 * j + 3] - y)) > 2 * JOINT) return;
        passing.add(j);
        pending.push(j);
      });
    }
  }
  // A run of strokes is a part of the example, unless it is a line that goes on past the frame.
  const byRun = new Map<number, number[]>();
  for (const i of strokes) {
    if (passing.has(i)) continue;
    const held = byRun.get(ink.run[i]);
    if (held) held.push(i);
    else byRun.set(ink.run[i], [i]);
  }
  const own = [...byRun.values()].filter((held) => held.length > 3 || !held.some((i) => leavesBox(ink, xy.subarray(4 * i, 4 * i + 4), box, reach)));
  if (!own.length) return null;

  const bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  let length = 0;
  for (const held of own) for (const i of held) {
    const at = xy.subarray(4 * i, 4 * i + 4);
    bounds.x0 = Math.min(bounds.x0, at[0], at[2]); bounds.x1 = Math.max(bounds.x1, at[0], at[2]);
    bounds.y0 = Math.min(bounds.y0, at[1], at[3]); bounds.y1 = Math.max(bounds.y1, at[1], at[3]);
    length += lengthOf(i);
  }
  const centre = { x: (bounds.x0 + bounds.x1) / 2, y: (bounds.y0 + bounds.y1) / 2 };
  const diagonal = Math.hypot(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0);
  // One point per place and direction: a stroke printed twice, or a hatch, does not outweigh the outline.
  function sampled(step: number) {
    const samples: Sample[] = [], taken = new Map<string, string[]>(), over = new Map<string, Sample[]>();
    for (const held of own) {
      let wait = step / 2;
      for (const i of held) {
        const at = xy.subarray(4 * i, 4 * i + 4), { color } = page.groups[pen[i]];
        const size = Math.hypot(at[2] - at[0], at[3] - at[1]), dx = (at[2] - at[0]) / size, dy = (at[3] - at[1]) / size;
        for (; wait <= size; wait += step) {
          const x = at[0] + dx * wait - centre.x, y = at[1] + dy * wait - centre.y;
          const key = [Math.round(x / step), Math.round(y / step), Math.round((Math.atan2(dy, dx) * 8) / Math.PI + 16) % 8].join("/");
          const sample: Sample = { x, y, dx, dy, pen: color }, pens = taken.get(key);
          if (!pens) {
            taken.set(key, [color]);
            samples.push(sample);
          } else if (pens.every((other) => penDifference(other, color) > PEN_DIFFERENCE)) {
            pens.push(color);
            const drawn = over.get(color);
            if (drawn) drawn.push(sample);
            else over.set(color, [sample]);
          }
        }
        wait -= size;
      }
    }
    return { samples, over };
  }
  // Of ink printed many times over, the first step tried is no finer than what a few passes can go through.
  let step = Math.max(reachFor(diagonal) / 2, 0.12, length / (100 * MAX_SAMPLES)), taken = sampled(step);
  while (taken.samples.length > MAX_SAMPLES) taken = sampled(step *= 1.25);
  const { samples } = taken;
  if (samples.length < MIN_SAMPLES || samples.length * step < MIN_INK * diagonal) return null;

  const baselines: Baseline[] = [];
  const kept = new Set(own.map((held) => ink.run[held[0]]));
  const candidates: Baseline[] = [];
  for (let i = ink.lengths.length - 1; i >= 0 && ink.lengths[i] >= 0.1 * diagonal; i--) {
    if (!kept.has(ink.lineRun[i])) continue;
    const [x0, y0, x1, y1] = ink.lines.subarray(4 * i, 4 * i + 4);
    if (!framedPoint(x0, y0) || !framedPoint(x1, y1)) continue;
    candidates.push({ x0: x0 - centre.x, y0: y0 - centre.y, x1: x1 - centre.x, y1: y1 - centre.y, length: ink.lengths[i],
      pen: page.groups[ink.linePen[i]].color });
  }
  for (const line of candidates) {
    if (baselines.length >= MAX_BASELINES) break;
    // The same length twice gives the same placements: one is enough, unless a wall hides it.
    if (baselines.filter((other) => Math.abs(other.length - line.length) < 0.02 * diagonal).length < 2) baselines.push(line);
  }
  // A single direction of ink (one line, a run of dashes) recognises nothing.
  const mean = samples.reduce((sum, { dx, dy }) => ({ x: sum.x + dx * dx - dy * dy, y: sum.y + 2 * dx * dy }), { x: 0, y: 0 });
  if (!baselines.length || Math.hypot(mean.x, mean.y) > 0.97 * samples.length) return null;

  // The points far from one another first: a wrong placement is refused after a few of them.
  const order: number[] = [], stride = Math.max(1, Math.round(samples.length * 0.382));
  const used = new Uint8Array(samples.length);
  for (let i = 0, at = 0; i < samples.length; i++, at = (at + stride) % samples.length) {
    while (used[at]) at = (at + 1) % samples.length;
    used[at] = 1;
    order.push(at);
  }
  const half = { x: (bounds.x1 - bounds.x0) / 2, y: (bounds.y1 - bounds.y0) / 2 };
  const pose: Pose = { a: 1, b: 0, mirror: 1, scale: 1, ...centre };
  return { samples, order, step, baselines, diagonal, pen: main, half, text: letteringIn(source, half, pose, bounds), ink: length,
    fills: fillsIn(source, half, pose, bounds), passing: passingShare(ink, samples, pose, bounds, reachFor(diagonal)),
    over: [...taken.over.values()].filter((drawn) => drawn.length >= DRAWN_OVER * samples.length) };
}

const place = (t: Pose, x: number, y: number) => ({ x: t.x + t.a * x - t.mirror * t.b * y, y: t.y + t.b * x + t.mirror * t.a * y });

/** A point of the page in the example's frame: the reverse of place. */
function unplace(t: Pose, x: number, y: number) {
  const dx = x - t.x, dy = y - t.y, n = t.a * t.a + t.b * t.b;
  return { x: (t.a * dx + t.b * dy) / n, y: (t.mirror * (t.a * dy - t.b * dx)) / n };
}

/** The share of the example's points lying, under a placement, on lines that go on straight past it. */
function passingShare(ink: Ink, samples: readonly Sample[], t: Pose, box: Box, reach: number) {
  const known = new Map<number, boolean>();
  let passing = 0;
  for (const s of samples) {
    const { x, y } = place(t, s.x, s.y);
    const i = strokeUnder(ink, x, y, (t.a * s.dx - t.mirror * t.b * s.dy) / t.scale, (t.b * s.dx + t.mirror * t.a * s.dy) / t.scale, reach);
    if (i < 0) continue;
    let leaves = known.get(i);
    if (leaves === undefined) known.set(i, leaves = leavesBox(ink, ink.xy.subarray(4 * i, 4 * i + 4), box, reach));
    if (leaves) passing++;
  }
  return passing / samples.length;
}

/** Whether the points seen so far, scattered over the example, already rule out the share asked for. */
const hopeless = (missed: number, seen: number, least: number) => seen > 7 && missed > seen * (1 - least) + Math.max(2.5, 0.6 * Math.sqrt(seen));

/** The share of the example's points printed under a placement, or -1 as soon as it cannot reach `least`. */
function coverageOf(ink: Ink, pattern: InkPattern, t: Pose, reach: number, least: number) {
  const { samples, order } = pattern;
  const allowed = samples.length * (1 - least);
  let missed = 0;
  for (let i = 0; i < order.length; i++) {
    const s = samples[order[i]];
    const x = t.x + t.a * s.x - t.mirror * t.b * s.y, y = t.y + t.b * s.x + t.mirror * t.a * s.y;
    const dx = (t.a * s.dx - t.mirror * t.b * s.dy) / t.scale, dy = (t.b * s.dx + t.mirror * t.a * s.dy) / t.scale;
    if (strokeUnder(ink, x, y, dx, dy, reach) >= 0) continue;
    if (++missed > allowed || hopeless(missed, i + 1, least)) return -1;
  }
  return 1 - missed / samples.length;
}

/** Whether the page's trace could hold the example there: never a refusal of a placement coverageOf would take. */
function plausible({ trace }: Ink, { samples, order }: InkPattern, t: Pose, least: number) {
  const { cell, columns, rows, directions } = trace;
  const allowed = samples.length * (1 - least);
  let missed = 0;
  for (let i = 0; i < order.length; i++) {
    const s = samples[order[i]];
    const column = Math.floor((t.x + t.a * s.x - t.mirror * t.b * s.y) / cell), row = Math.floor((t.y + t.b * s.x + t.mirror * t.a * s.y) / cell);
    const bits = column >= 0 && row >= 0 && column < columns && row < rows ? directions[row * columns + column] : 0;
    if (bits === 255 || (bits && bits & (1 << eighth(t.a * s.dx - t.mirror * t.b * s.dy, t.b * s.dx + t.mirror * t.a * s.dy)))) continue;
    if (++missed > allowed || hopeless(missed, i + 1, least)) return false;
  }
  return true;
}

/** The placement moved by the mean offset of its ink, then measured again: a baseline cut short puts it slightly off. */
function settle(ink: Ink, pattern: InkPattern, t: Pose, reach: number): Pose {
  let xx = 0, xy = 0, yy = 0, bx = 0, by = 0;
  for (const s of pattern.samples) {
    const at = place(t, s.x, s.y);
    const dx = (t.a * s.dx - t.mirror * t.b * s.dy) / t.scale, dy = (t.b * s.dx + t.mirror * t.a * s.dy) / t.scale;
    const i = strokeUnder(ink, at.x, at.y, dx, dy, reach);
    if (i < 0) continue;
    const nx = -dy, ny = dx;
    const off = (ink.xy[4 * i] - at.x) * nx + (ink.xy[4 * i + 1] - at.y) * ny;
    if (Math.abs(off) > reach) continue;
    xx += nx * nx; xy += nx * ny; yy += ny * ny; bx += off * nx; by += off * ny;
  }
  const det = xx * yy - xy * xy;
  if (det < 1e-3) return t;
  return { ...t, x: t.x + (bx * yy - by * xy) / det, y: t.y + (by * xx - bx * xy) / det };
}

/** Where a placement is filled by a drawing of its own size (not by the wall or the room it lies on), place by place; null: not known. */
function fillsIn({ page, fills }: InkPage, half: { x: number; y: number }, t: Pose, box: Box) {
  const own = within(fills, box, 0.1 * Math.max(box.x1 - box.x0, box.y1 - box.y0)).sort((a, b) => a.order - b.order);
  const area = (fill: Fill) => (fill.x1 - fill.x0) * (fill.y1 - fill.y0);
  return Array.from({ length: FILL_PLACES * FILL_PLACES }, (_, i) => {
    const at = place(t, half.x * (((i % FILL_PLACES) * 2 + 1) / FILL_PLACES - 1), half.y * ((Math.floor(i / FILL_PLACES) * 2 + 1) / FILL_PLACES - 1));
    // What was painted last is seen; of one compound fill, its innermost contour there tells the paint from the hole.
    let seen: Fill | null = null;
    for (const fill of own) {
      if (!pointInRing(at, page.points, fill.start, fill.count)) continue;
      // The paper's colour hides nothing where nothing was painted.
      if (fill.paper && fill.paints === null && (!seen || seen.paints === false)) continue;
      if (!seen || fill.compound === null || fill.compound !== seen.compound || area(fill) < area(seen)) seen = fill;
    }
    return seen ? seen.paints : false;
  });
}

export type InkSearch = {
  deadline: number; aborted?: () => boolean; keep?: (centre: Point) => boolean;
  /** The example's size on this page: 1 on its own sheet, the ratio of the two plans' scales on another. */
  scale?: number;
  /** The example's own place, when this is its page. */
  model?: Box;
  /** The subpaths of the copies the vertex matcher found or set aside: it has judged them. */
  taken?: Iterable<number>;
  /** The copies it found, for the one size all the page's copies are measured against. */
  paired?: readonly PairedCopy[];
  maxHits?: number;
};

export type PairedCopy = Point & { scale: number; model?: boolean; doubts: readonly SymbolDoubt[] };

const none: readonly number[] = [];

/**
 * The copies of the example on the page, each once, the surest first, and the size they are measured against (`reference`).
 * `limited`: time or places ran out.
 */
export function inkSymbolHits(target: InkPage, pattern: InkPattern, options: InkSearch) {
  const { ink, page } = target;
  const { deadline, aborted, keep = () => true, scale: expected = 1, model, taken = none, paired = [], maxHits = 1200 } = options;
  const { lines, lengths } = ink;
  /** A place, its fullest placement, and the other turns that fit it as well: a square's four, mirrored or not. */
  type Placed = { t: Pose; coverage: number; turns: Pose[] };
  // Only lettering, fills and another pen tell the turns of a symmetrical outline apart.
  const turned = pattern.text !== "" || pattern.fills.some(Boolean) || pattern.over.length > 0;
  const sameTurn = (t: Pose, other: Pose) => t.mirror === other.mirror && Math.abs(t.a - other.a) + Math.abs(t.b - other.b) < 0.05 * t.scale;
  const found: Placed[] = [];
  // Places already held, by a coarse grid, so a copy found by one baseline is not measured again by the others.
  const spacing = 0.25 * pattern.diagonal * Math.min(1, expected);
  const held = new Map<string, Placed[]>();
  const around = (x: number, y: number) => {
    const all: Placed[] = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      all.push(...held.get((Math.floor(x / spacing) + i) + "/" + (Math.floor(y / spacing) + j)) ?? []);
    }
    return all;
  };
  // The last part of the time is kept to judge what was found.
  const now = performance.now(), searchDeadline = deadline - 0.2 * Math.max(0, deadline - now);
  let limited = false, tries = 0;
  // Whether a point lies in the middle part of a placement, along its own sides: narrow symbols stand closer than their length.
  const covers = (t: Pose, x: number, y: number, share: number) => {
    const at = unplace(t, x, y), least = (2 * reachFor(pattern.diagonal * t.scale)) / t.scale;
    return Math.abs(at.x) < Math.max(share * pattern.half.x, least) && Math.abs(at.y) < Math.max(share * pattern.half.y, least);
  };
  const past = (limit: number) => performance.now() >= limit || aborted?.() === true;
  const stop = () => limited ||= past(searchDeadline);

  function attempt(base: Baseline, line: number, scale: number) {
    const lx0 = lines[4 * line], ly0 = lines[4 * line + 1], lx1 = lines[4 * line + 2], ly1 = lines[4 * line + 3];
    const ux = base.x1 - base.x0, uy = base.y1 - base.y0, n = base.length * base.length;
    const mx = (base.x0 + base.x1) / 2, my = (base.y0 + base.y1) / 2;
    const stretch = scale * base.length / lengths[line];
    const reach = reachFor(pattern.diagonal * scale);
    for (const turn of [1, -1]) {
      const vx = turn * (lx1 - lx0) * stretch, vy = turn * (ly1 - ly0) * stretch;
      for (const mirror of [1, -1] as const) {
        const a = (ux * vx + mirror * uy * vy) / n, b = (ux * vy - mirror * uy * vx) / n;
        const t: Pose = { a, b, mirror, scale, x: 0, y: 0 };
        const middle = place(t, mx, my);
        t.x = (lx0 + lx1) / 2 - middle.x;
        t.y = (ly0 + ly1) / 2 - middle.y;
        if (t.x < 0 || t.y < 0 || t.x > page.width || t.y > page.height) continue;
        const known = around(t.x, t.y);
        const here = (other: Placed, x: number, y: number) => covers(other.t, x, y, 0.6);
        if (known.some((other) => other.coverage >= 0.985 && here(other, t.x, t.y)
          && (!turned || other.turns.length >= MAX_TURNS || [other.t, ...other.turns].some((held) => sameTurn(held, t))))) continue;
        if (!plausible(ink, pattern, t, ASKED_COVERAGE - 0.05)) continue;
        if (coverageOf(ink, pattern, t, 1.5 * reach, ASKED_COVERAGE - 0.05) < 0) continue;
        const settled = settle(ink, pattern, t, 1.5 * reach);
        const coverage = coverageOf(ink, pattern, settled, reach, ASKED_COVERAGE);
        if (coverage < 0) continue;
        const better = known.find((other) => here(other, settled.x, settled.y));
        if (better) {
          const fuller = coverage > better.coverage, [best, other] = fuller ? [settled, better.t] : [better.t, settled];
          if (turned && Math.abs(coverage - better.coverage) < 0.02 && !sameTurn(best, other)) better.turns.push(other);
          better.t = best;
          better.coverage = Math.max(coverage, better.coverage);
          continue;
        }
        const placed: Placed = { t: settled, coverage, turns: [] };
        found.push(placed);
        const key = Math.floor(settled.x / spacing) + "/" + Math.floor(settled.y / spacing);
        held.set(key, [...held.get(key) ?? [], placed]);
      }
    }
  }
  const from = (length: number) => {
    let low = 0, high = lengths.length;
    while (low < high) { const mid = (low + high) >> 1; if (lengths[mid] < length) low = mid + 1; else high = mid; }
    return low;
  };
  // The size expected first, on the baselines the page has the fewest of; then the other sizes, in the baseline's pen.
  const ranges = pattern.baselines.map((base) => {
    const length = base.length * expected, slack = Math.max(0.12, 0.012 * length);
    return { base, first: from(length - slack), after: from(length + slack) };
  }).sort((a, b) => a.after - a.first - (b.after - b.first)).slice(0, TRIED_BASELINES);
  for (const { base, first, after } of ranges) {
    for (let i = first; i < after; i++) {
      if (tries++ % 64 === 0 && stop()) break;
      if (found.length >= maxHits) { limited = true; break; }
      attempt(base, i, expected);
    }
  }
  for (const base of pattern.baselines.slice(0, 2)) {
    const pens = target.samePens(base.pen);
    for (let i = from(base.length * expected * MIN_SCALE); i < lengths.length && lengths[i] <= base.length * expected * MAX_SCALE; i++) {
      if (!pens[ink.linePen[i]]) continue;
      if (tries++ % 64 === 0 && stop()) break;
      if (found.length >= maxHits) { limited = true; break; }
      const scale = lengths[i] / base.length;
      if (Math.abs(scale / expected - 1) > 0.03 && pattern.diagonal * scale >= 4) attempt(base, i, scale);
    }
  }

  found.sort((a, b) => b.coverage - a.coverage || Math.abs(Math.log(a.t.scale / expected)) - Math.abs(Math.log(b.t.scale / expected)));
  let hits: InkHit[] = [];
  let setAside = 0;
  const judgedAt: Pose[] = [], known = new Uint8Array(page.paths.length);
  for (const id of taken) known[id] = 1;
  const byPath = { xy: ink.xy, pen: ink.path, grid: ink.grid };
  for (const { t: fullest, turns } of found) {
    let t = fullest;
    if (past(deadline)) { limited = true; break; }
    if (!keep({ x: t.x, y: t.y })) continue;
    if (judgedAt.some((other) => covers(other, t.x, t.y, 0.95) || covers(t, other.x, other.y, 0.7))) continue;
    let judged = judge(target, pattern, t, model);
    for (const turn of turns) {
      if (judged && judged !== "lettering" && !judged.doubts.length) break;
      const other = judge(target, pattern, turn, model);
      if (!other || other === "lettering" || (judged && judged !== "lettering" && judged.doubts.length <= other.doubts.length)) continue;
      judged = other;
      t = turn;
    }
    if (!judged) continue;
    judgedAt.push(t);
    const reach = reachFor(pattern.diagonal * t.scale);
    // Whose drawing it is tells the same copy better than its centre: each matcher may take another part of the example.
    const own = taken === none ? 0 : pattern.samples.filter((s) => {
      const { x, y } = place(t, s.x, s.y);
      return strokeUnder(byPath, x, y, (t.a * s.dx - t.mirror * t.b * s.dy) / t.scale, (t.b * s.dx + t.mirror * t.a * s.dy) / t.scale, reach, known) >= 0;
    }).length;
    const answered = own >= 0.5 * pattern.samples.length;
    if (judged !== "lettering") hits.push({ ...judged, taken: answered });
    else if (!answered) setAside++;
  }
  // A drawing put back together (judgedHits) or a grid's cell never sets the size, and a copy both matchers found counts once.
  const sizes = paired.filter((copy) => !copy.doubts.includes("stroke"));
  const whole = hits.filter(({ coverage, doubts, box, scale }) => coverage >= WHOLE_COVERAGE && !doubts.includes("stroke") && !sizes.some((copy) =>
    copy.x > box.x0 && copy.x < box.x1 && copy.y > box.y0 && copy.y < box.y1 && sameSize(copy.scale, scale)));
  const reference = referenceScale([...sizes, ...whole]);
  hits = withSizeDoubt(hits, reference).map((hit) => ({ ...hit, reference }))
    .filter(({ coverage, doubts }) => coverage >= WHOLE_COVERAGE || !(doubts.includes("size") || doubts.includes("pen")));
  return { hits, setAside, limited, reference };
}

/** The share of the example's points printed under a placement, and those that are not. */
function printed(ink: Ink, samples: readonly Sample[], t: Pose, reach: number, pens?: (color: string) => Uint8Array) {
  const missing = samples.filter((s) => {
    const { x, y } = place(t, s.x, s.y);
    const dx = (t.a * s.dx - t.mirror * t.b * s.dy) / t.scale, dy = (t.b * s.dx + t.mirror * t.a * s.dy) / t.scale;
    return strokeUnder(ink, x, y, dx, dy, reach, pens?.(s.pen)) < 0;
  });
  return { coverage: 1 - missing.length / samples.length, missing };
}

/** The most points missing side by side. */
function largestGap(missing: readonly Sample[], step: number) {
  const left = new Set(missing);
  let largest = 0;
  for (const seed of missing) {
    if (!left.delete(seed)) continue;
    const pending = [seed];
    let size = 0;
    for (let at = pending.pop(); at; at = pending.pop()) {
      size++;
      for (const other of left) {
        if (Math.hypot(other.x - at.x, other.y - at.y) > 2.2 * step) continue;
        left.delete(other);
        pending.push(other);
      }
    }
    largest = Math.max(largest, size);
  }
  return largest;
}

/** A copy as the vector readers give it; its confidence orders the questions (copyLikelihood), the fuller copy first. */
export type PrintedSymbolHit = Point & { box: Box; method: "symbol_vector"; confidence: number; doubts: SymbolDoubt[] };

/**
 * The copies of both matchers of the drawing: those paired vertex for vertex keep their judgement, a copy found by its ink
 * is added unless they answered for it. All are measured against one size, the `reference` of inkSymbolHits. The pairing
 * only sees the strokes it takes: what the ink reads in plus over a copy it counts, a bar across it, is asked too
 * (`text`). The copies without doubt first, then the most probable questions.
 */
export function withPrintedCopies<T extends PrintedSymbolHit>(paired: readonly T[], printed: readonly InkHit[]): PrintedSymbolHit[] {
  const overprinted = printed.filter(({ taken, doubts }) => taken && doubts.includes("text"));
  const judged = paired.map((copy): PrintedSymbolHit => {
    if (copy.doubts.length) return copy;
    const other = overprinted.find(({ box }) => sameBox(copy.box, box));
    return other ? { ...copy, doubts: ["text"], confidence: Math.round(1000 * other.coverage * copyLikelihood(["text"], 1)) / 1000 } : copy;
  });
  const added = printed.filter(({ taken }) => !taken).map(({ x, y, box, coverage, scale, reference, doubts }) => ({
    x, y, box, method: "symbol_vector" as const, doubts,
    confidence: doubts.length ? Math.round(1000 * coverage * copyLikelihood(doubts, sizeRatio(scale, reference))) / 1000 : 1,
  }));
  return [...judged, ...added].sort((a, b) => Number(a.doubts.length > 0) - Number(b.doubts.length > 0) || b.confidence - a.confidence);
}

/** The same place and size, but for what each matcher takes of a drawing (its lead, its pen's width). */
function sameBox(a: Box, b: Box) {
  const side = Math.max(a.x1 - a.x0, a.y1 - a.y0);
  return (["x0", "y0", "x1", "y1"] as const).every((edge) => Math.abs(a[edge] - b[edge]) <= 0.15 * side);
}

/** What a placement prints that the example does, does not, or prints otherwise; null when it is no copy after all. */
function judge(target: InkPage, pattern: InkPattern, t: Pose, model?: Box): InkHit | "lettering" | null {
  const { ink, samePens, sureEdges } = target;
  const reach = reachFor(pattern.diagonal * t.scale);
  // In the example's own pens first: among pipes, some ink of another network lies under almost any shape.
  const own = printed(ink, pattern.samples, t, reach, samePens);
  const doubts = new Set<SymbolDoubt>();
  let { coverage, missing } = own;
  if (coverage < ASKED_COVERAGE) {
    ({ coverage, missing } = printed(ink, pattern.samples, t, reach));
    if (coverage < COUNTED_COVERAGE) return null;
    doubts.add("pen");
  }
  const spanX = Math.abs(t.a) * pattern.half.x + Math.abs(t.b) * pattern.half.y;
  const spanY = Math.abs(t.b) * pattern.half.x + Math.abs(t.a) * pattern.half.y;
  const box = { x0: t.x - spanX, y0: t.y - spanY, x1: t.x + spanX, y1: t.y + spanY };
  const isModel = !!model && t.x > model.x0 && t.x < model.x1 && t.y > model.y0 && t.y < model.y1;
  if (!isModel) {
    if (coverage < COUNTED_COVERAGE || largestGap(missing, pattern.step) >= Math.max(4, MISSING_PART * pattern.samples.length)) doubts.add("hidden");
    if (pattern.over.some((drawn) => printed(ink, drawn, t, reach, samePens).coverage < COUNTED_COVERAGE)) doubts.add("pen");
    const text = letteringIn(target, pattern.half, t, box);
    if (pattern.text && text && pattern.text !== text) return "lettering";
    if (pattern.text && !text) doubts.add("notext");
    if (!pattern.text && text) doubts.add("text");
    const fills = fillsIn(target, pattern.half, t, box);
    if (fills.filter((filled, i) => filled === null || filled !== pattern.fills[i]).length > FILL_DIFFERENCE * fills.length) doubts.add("fill");
    // Contours that overlap inside one fill are not all where its paint stops: a copy resting on them is not seen for sure.
    else if (sureEdges && printed(ink, pattern.samples, t, reach, () => sureEdges).coverage < COUNTED_COVERAGE) doubts.add("fill");
    const passing = passingShare(ink, pattern.samples, t, box, reach);
    if (passing > PASSING_MOST || passing > pattern.passing + PASSING_IN_PLUS) doubts.add("stroke");
    if (extraInk(ink, samePens(pattern.pen), pattern, t, box, reach) > EXTRA_INK * pattern.ink * t.scale) doubts.add("text");
  }
  return { x: t.x, y: t.y, box, scale: t.scale, coverage, doubts: SYMBOL_DOUBTS.filter((doubt) => doubts.has(doubt)), model: isModel, reference: 1, taken: false };
}

/** The length of ink in the example's pen, inside the copy and on strokes that do not go past it, that no point of the example explains. */
function extraInk(ink: Ink, pens: Uint8Array, pattern: InkPattern, t: Pose, box: Box, reach: number) {
  const { xy, pen } = ink;
  const seen = new Set<number>();
  ink.near(t.x, t.y, Math.max(box.x1 - box.x0, box.y1 - box.y0) / 2, (i) => { seen.add(i); });
  const inner = { x: pattern.half.x * 0.94, y: pattern.half.y * 0.94 }, over = (2 * reach) / t.scale;
  let extra = 0;
  for (const i of seen) {
    if (!pens[pen[i]]) continue;
    const p = unplace(t, xy[4 * i], xy[4 * i + 1]), q = unplace(t, xy[4 * i + 2], xy[4 * i + 3]);
    // A bar may reach the outline; a line that goes past it is another drawing's.
    if (Math.max(Math.abs(p.x), Math.abs(q.x)) > pattern.half.x + over || Math.max(Math.abs(p.y), Math.abs(q.y)) > pattern.half.y + over) continue;
    // Measured piece by piece: a bar crossing the example's own ink is explained where it crosses, not along its length.
    const size = Math.hypot(q.x - p.x, q.y - p.y), pieces = Math.max(1, Math.ceil(size / (2 * pattern.step)));
    const slack = (1.6 * reach) / t.scale + pattern.step;
    let unexplained = 0;
    for (let piece = 0; piece < pieces; piece++) {
      const along = (piece + 0.5) / pieces, x = p.x + along * (q.x - p.x), y = p.y + along * (q.y - p.y);
      if (Math.abs(x) > inner.x || Math.abs(y) > inner.y) continue;
      // The example's own ink, or a stroke running along it (a double outline); one beside it in another direction is not.
      if (!pattern.samples.some((s) => {
        const away = Math.hypot(s.x - x, s.y - y);
        return away <= slack && (away <= slack / 2 || Math.abs((q.x - p.x) * s.dx + (q.y - p.y) * s.dy) >= DIRECTION * size);
      })) unexplained++;
    }
    extra += (unexplained / pieces) * size * t.scale;
  }
  return extra;
}
