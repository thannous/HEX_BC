import { distanceToSegment, SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { Run } from "@/lib/takeoff/vectors/measure";
import { BLANK_MAX_PT, DASH_MAX_PT, drawsAnother, joinPieces, MIN_DASHES, networkOf, sharePen } from "@/lib/takeoff/vectors/pipe-dashes";
import { acceptsDashLabels, type NearbyLabels } from "@/lib/takeoff/vectors/pipe-gaps";
import { BAND_GAP_PT, BAND_MAX_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import type { PageModel, PageStrokes } from "@/lib/takeoff/vectors/page-model";
import type { ClosedBeside } from "@/lib/takeoff/vectors/pipe-names";
import { runSegment } from "@/lib/takeoff/vectors/pipe-strokes";

// The blank of a pen. A linetype repeats one blank all over the page: when most of the gaps a pen leaves between two of its
// pieces, end to end, have one length, that length is a blank of its line, and the pipe runs through it. The proof is
// the page's, not the line's: pipe-dashes.ts reads a line of dashes by itself, and has to leave the long dashes, the long
// blanks (a line whose words are drawn as shapes: « — EUEV — »), the curves and the short branches of the same pen.
// A blank has nothing at its two ends but the ends of its two dashes: where another line of the network starts, passes or
// turns, the pipe goes on there. The chords of a curve are no blanks of each other, nor is the room between two loops of a
// heated floor.
// A gap of any other length is a stop: it stays. So does a blank with a printed side at each of its ends (an appliance), and a
// length another pen draws through nearly every time: the wall between the rooms of a hotel, each with its own pipe.
// What the pen of the same network draws inside that blank, and nowhere past it, is the word of the line, letter by letter in
// strokes: no pipe.

/** Longest blank of a linetype: 10 mm on paper, the room of a word of four letters. */
const OWN_BLANK_MAX_PT = 28;
/**
 * How many gaps of one length prove a pen's blank, and the least part they make of its gaps as long or longer: the shorter
 * ones are the joints of its fittings, and speak for no stop.
 */
const OWN_BLANKS = 8, OWN_PART = 0.5;
/** Two blanks of a linetype are equal to the plotting precision, or to a few hundredths of their length. */
const SAME_PT = 0.3, SAME_PART = 0.03;
/** Shortest blank that holds a word: 3.5 mm on paper, two letters of 2 mm. */
const WORD_MIN_PT = 10;
/** A word stands on both sides of its line: the smaller part of its height over the larger one. */
const ASTRIDE = 0.25;
/** Another pen's stroke through this share of the blanks of one length makes stops of them: a plan prints some through any line. */
const CROSSED_PART = 2 / 3;
/** How much a curve turns between a blank and either of its ends. */
const TURN = Math.cos((12 * Math.PI) / 180);
/** How far out of line the other end may lie: the plotting precision of a pipe drawn as a filled band. */
const ASIDE_PT = 0.75;

type End = Point & { run: number; dx: number; dy: number };
type Blank = { from: End; to: End; blank: number };

/** The two ends of a run, with the direction out of its ink. */
function endsOf(run: Run, id: number): End[] {
  const { x0, y0, x1, y1 } = runSegment(run), length = Math.hypot(x1 - x0, y1 - y0);
  if (!(length > 0)) return [];
  const dx = (x1 - x0) / length, dy = (y1 - y0) / length;
  return [{ run: id, x: x0, y: y0, dx: -dx, dy: -dy }, { run: id, x: x1, y: y1, dx, dy }];
}

/** The length of the gap from one end to another that faces it, on its line or on its curve; null when it does not. */
function gapTo(from: End, to: End): number | null {
  const x = to.x - from.x, y = to.y - from.y, gap = Math.hypot(x, y);
  if (!(gap > 0) || gap > OWN_BLANK_MAX_PT) return null;
  const faces = (end: End, sign: 1 | -1) => sign * (x * end.dx + y * end.dy) > 0
    && (sign * (x * end.dx + y * end.dy) >= TURN * gap || Math.abs(x * end.dy - y * end.dx) <= ASIDE_PT);
  return faces(from, 1) && faces(to, -1) ? gap : null;
}

/** The lengths most of these gaps share: the blanks of their pen. More than one: between its dashes and around its word, or in two linetypes. */
function ownLengths(gaps: readonly number[]): number[] {
  const sorted = [...gaps].sort((one, other) => one - other), found: Array<{ length: number; count: number; end: number }> = [];
  // The longer the gap, the further the ones like it: `end` only moves on, and a page of thousands of dashes is read once.
  let end = 0;
  sorted.forEach((low, start) => {
    const room = 2 * Math.max(SAME_PT, SAME_PART * low), last = found.at(-1);
    end = Math.max(end, start);
    while (end + 1 < sorted.length && sorted[end + 1] - low <= room) end += 1;
    const count = end - start + 1;
    if (count < OWN_BLANKS || count < OWN_PART * (sorted.length - start)) return;
    // The same gaps seen from the next one: the length is where most of them are.
    if (last && start <= last.end) { if (count <= last.count) return; found.pop(); }
    found.push({ length: sorted[(start + end) >> 1], count, end });
  });
  return found.map(({ length }) => length);
}

/** The runs that lie whole in one of these blanks, of the network and the colour of the line: the letters it writes there, in a thinner pen at times. */
function lettersIn(model: PageModel, runs: readonly Run[], blanks: readonly Blank[], width: number): Set<number> {
  const { groups } = model.extraction, colours = runs.map(({ styles }) => styles.map((style) => groups[style].color));
  const letters = new Set<number>(), segments = runs.map(runSegment), index = new SegmentIndex(segments, width);
  for (const { from, to, blank } of blanks) {
    if (blank < WORD_MIN_PT) continue;
    const ux = (to.x - from.x) / blank, uy = (to.y - from.y) / blank;
    const word: number[] = [];
    let under = 0, over = 0;
    for (const id of index.near({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, blank / 2)) {
      const { x0, y0, x1, y1 } = segments[id];
      if (id === from.run || id === to.run || networkOf(runs[id]) !== networkOf(runs[from.run]) || !colours[id].some((colour) => colours[from.run].includes(colour))) continue;
      const ends = [[x0, y0], [x1, y1]].map(([x, y]) => ({ along: (x - from.x) * ux + (y - from.y) * uy, across: (y - from.y) * ux - (x - from.x) * uy }));
      if (ends.some(({ along, across }) => along <= 0 || along >= blank || Math.abs(across) > blank / 2)) continue;
      word.push(id);
      under = Math.min(under, ends[0].across, ends[1].across);
      over = Math.max(over, ends[0].across, ends[1].across);
    }
    // A word is written across its line. One stroke, or several on one side of it, are short branches drawn where the line stops for them.
    if (word.length > 1 && Math.min(-under, over) >= ASTRIDE * Math.max(-under, over)) word.forEach((id) => letters.add(id));
  }
  return letters;
}

/** Whether a stroke of another pen runs across a blank, well past its line on both sides. */
type CrossedBlank = (blank: Blank, styles: readonly number[]) => boolean;

function crossedBlanks(model: PageModel, allStrokes: PageStrokes): CrossedBlank {
  return ({ from, to, blank }, styles) => {
    const page = allStrokes(), ux = (to.x - from.x) / blank, uy = (to.y - from.y) / blank;
    return page.near(middleOf({ from, to }), blank / 2).some((id) => {
      if (model.segmentNearWhite[id] || styles.includes(model.segmentStyle[id])) return false;
      const { x0, y0, x1, y1 } = page.at(id), [one, other] = [[x0, y0], [x1, y1]].map(([x, y]) => ({ along: (x - from.x) * ux + (y - from.y) * uy, across: (y - from.y) * ux - (x - from.x) * uy }));
      if (one.across * other.across >= 0 || Math.min(Math.abs(one.across), Math.abs(other.across)) < blank / 2) return false;
      const along = one.along + ((other.along - one.along) * one.across) / (one.across - other.across);
      return along > 0 && along < blank;
    });
  };
}

/** The blanks the pens of these runs repeat, each between two free ends that are each other's nearest. `shortest`: the shortest run whose ends count. */
function ownBlanks(runs: readonly Run[], width: number, gap: number, closed: ClosedBeside, crossed: CrossedBlank, shortest = 0): Blank[] {
  const ends = runs.flatMap((run, id) => (run.profileWidth === undefined && run.b - run.a >= shortest ? endsOf(run, id) : []));
  if (ends.length < 2 * OWN_BLANKS) return [];
  const lines = new SegmentIndex(runs.map(runSegment), width);
  /** Whether no other line of the network touches an end and goes on from it, further than the cap of a pipe or the other side of a dash. */
  const free = ends.map((end) => !lines.near(end, gap).some((id) => id !== end.run && runs[id].b - runs[id].a >= shortest && networkOf(runs[id]) === networkOf(runs[end.run])
    && distanceToSegment(end, lines.segments[id]) <= gap && farthest(end, lines.segments[id]) > runs[end.run].width / 2 + gap));
  const index = new SegmentIndex(ends.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })), width);
  const nearest = ends.map((end, own) => {
    if (!free[own]) return null;
    let best: { id: number; blank: number } | null = null;
    for (const id of index.near(end, OWN_BLANK_MAX_PT)) {
      const other = ends[id];
      if (!free[id] || other.run === end.run || !sharePen(runs[end.run], runs[other.run])) continue;
      const blank = gapTo(end, other);
      if (blank !== null && blank < (best?.blank ?? Infinity)) best = { id, blank };
    }
    return best;
  });
  const pens = new Map<number, Blank[]>();
  nearest.forEach((found, id) => {
    if (!found || found.id < id || nearest[found.id]?.id !== id || found.blank <= gap) return;
    const from = ends[id], to = ends[found.id], style = runs[from.run].styles.find((one) => runs[to.run].styles.includes(one));
    if (style === undefined) return;
    const list = pens.get(style);
    if (list) list.push({ from, to, blank: found.blank });
    else pens.set(style, [{ from, to, blank: found.blank }]);
  });
  return [...pens.values()].flatMap((gaps) => {
    const alike = (one: Blank, length: number) => Math.abs(one.blank - length) <= Math.max(SAME_PT, SAME_PART * length);
    const own = ownLengths(gaps.map(({ blank }) => blank)).filter((length) => {
      const these = gaps.filter((one) => alike(one, length));
      // A blank that holds the word of its line is read first (`shortest`), whatever is printed through it.
      return shortest > 0 || these.filter((one) => crossed(one, runs[one.from.run].styles)).length <= CROSSED_PART * these.length;
    });
    return gaps.filter((one) => own.some((length) => alike(one, length))
      && ![one.from, one.to].every(({ run }) => closed(runSegment(runs[run]), middleOf(one))));
  });
}
/** How far from a point a segment goes. */
const farthest = ({ x, y }: Point, { x0, y0, x1, y1 }: Segment) => Math.max(Math.hypot(x0 - x, y0 - y), Math.hypot(x1 - x, y1 - y));
const middleOf = ({ from, to }: Pick<Blank, "from" | "to">) => ({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });

/**
 * The runs of a page, those on both sides of the blank of their pen made one. `gap`: the widest gap a run bridges by itself;
 * `near`: the labels, two networks printed along one line of dashes being two pipes.
 */
export function joinOwnBlanks(runs: readonly Run[], model: PageModel, allStrokes: PageStrokes, gap: number, closed: ClosedBeside, near: NearbyLabels): Run[] {
  const width = model.extraction.width, crossed = crossedBlanks(model, allStrokes);
  // The letters first, seen from the pieces longer than they are: the bar of an E lies in the middle of its blank.
  const letters = lettersIn(model, runs, ownBlanks(runs, width, gap, closed, crossed, WORD_MIN_PT), width);
  const lines = letters.size ? runs.filter((_, id) => !letters.has(id)) : runs, pieces = joinPieces(lines);
  for (const blank of ownBlanks(lines, width, gap, closed, crossed)) pieces.join(blank.from.run, blank.to.run, false, middleOf(blank));
  const joined = pieces.lines();
  // A series of short dashes with short blanks: pipe-dashes.ts may have left them as drawn, because two networks are printed
  // along them, or because they are the edges of an insulation or the centre line of a pipe. That still holds. Two lines of
  // dashes side by side, which it leaves too, are a supply and its return once their pen is known to draw pipes in dashes.
  const dashed = joined.filter(({ line, parts }) => parts.length >= MIN_DASHES && parts.every((part) => part.b - part.a <= DASH_MAX_PT) && (line.dashGaps ?? []).every(({ lo, hi }) => hi - lo <= BLANK_MAX_PT));
  if (!dashed.length) return joined.map(({ line }) => line);
  const beside = joined.flatMap(({ line }) => (line.b - line.a > DASH_MAX_PT ? [line] : [])), index = new SegmentIndex(beside.map(runSegment), width);
  const left = new Set(dashed.filter(({ line }) => {
    const { x0, y0, x1, y1 } = runSegment(line);
    return !acceptsDashLabels([{ x: x0, y: y0 }, { x: x1, y: y1 }], near, line.network) || drawsAnother(line, beside, new Set(), index, { band: BAND_MAX_PT, edge: BAND_GAP_PT });
  }));
  return joined.flatMap((one) => (left.has(one) ? one.parts : [one.line]));
}
