import { distance, SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import { PARENT_NETWORK } from "@/lib/takeoff/vectors/legend";
import type { Run } from "@/lib/takeoff/vectors/measure";
import { acceptsDashLabels, regularBlank, type NearbyLabels } from "./pipe-gaps";
import { runSegment } from "@/lib/takeoff/vectors/pipe-strokes";

// A pipe drawn as dashes one by one (TI-752): the drawing tool exports a hidden or dashed line as one stroke per dash,
// not as one stroke with a dash pattern. Each dash is then a run of its own: its blanks, wider than the gap a run
// bridges, are left out of the length, and, wider than the reach of a join, they stop the size of a label at the
// dash it is printed on.
// The dashes say what they are by their regularity. Short runs of one pen (colour, width and layer) and one network,
// lying on one line end to end and repeating the same blank, are one pipe: it runs from the start of its first dash
// to the end of its last one, blanks included, and the size of a label on any of its dashes is the size of all of it.
// - A dash is a run of a single pen no longer than DASH_MAX_PT; a blank is wider than the gap a run bridges by itself
//   (the joints of a curve's chords are no blanks) and no wider than BLANK_MAX_PT.
// - A dash is followed, beyond each of its ends, by the nearest dash whose ends lie within ALIGN_PT of its line and
//   that has its own ends within ALIGN_PT of the other's line.
// - A series lies on one line: the ends of all its dashes lie within ALIGN_PT of the line from the start of its first
//   dash to the end of its last, and its run follows that line. Where the dashes leave it (a curve), the series ends,
//   and the dashes beyond start another.
// - A series is MIN_DASHES dashes at least, its blanks matching its first blank (regularBlank), its dashes INK times its
//   blanks on average. A blank that breaks that pitch ends the series: what lies beyond it is another pipe. The
//   dashes need not be equal: a drawing tool cuts the pattern at the ends of a line and fits it to each segment.
//   Two lone strokes, however near, are no series.
// - A series draws another pipe, stays as drawn and is never one more pipe when, along half its length at least, it
//   runs beside a line of a related network (one network, or a parent and a member: the tint of HW inside the
//   outlines of HW-S): within a band's width of another series (the two dashed edges of a band); inside a run or by
//   its edge, within the gap across which a band takes a stroke (its centre line, its tint, one of its edges); or
//   within a band's width of a run, with a third related line beyond either of them, within a band's width too (the
//   dashed edges of an insulation on both sides of its pipe, a centre line between a pipe's two edges): only along
//   the stretch the three share, the third line lying beyond at both ends of it. A single
//   line of dashes beside a pipe, further out, is a pipe of its own: a return beside its supply, even when they
//   share a colour and only their labels tell their networks apart.
// The runs read are those left by the first banding pass, after repeated strokes (pipe-strokes.ts): dashes on both
// sides of a tinted axis are already that pipe's edges. A band cut into sections by its width is no dash.
// Background strokes are not measured, so they are never in a series.

/**
 * Longest dash: 7 mm on paper. It holds the dashes of the usual hidden lines of drawing tools (3.2 to 6.4 mm) and of
 * ISO dashed lines drawn with a pen of 0.5 mm at most (12 pen widths). The dashes of their plain dashed lines
 * (12.7 mm), of their larger hidden lines and of centre lines are longer: those lines are not joined.
 */
export const DASH_MAX_PT = 20;
/** Longest blank: 3.5 mm on paper, the widest blank of those hidden lines (3.2 mm). */
export const BLANK_MAX_PT = 10;
/** The dashes of one line lie on it to the plotting precision; the next pipe beside it is at least a stroke width away. */
const ALIGN_PT = 0.5;
/** Three dashes make two blanks: the least that shows a pitch. */
export const MIN_DASHES = 3;
/**
 * Dashes are 1.5 times their blanks at least, on average: dashed lines of drawing tools draw 2 to 4 times more ink
 * than paper (hidden lines 2, ISO dashed lines 4, centre lines more). Dashes as long as their blanks edge a zone.
 */
const INK = 1.5;

type Placed = { id: number; lo: number; hi: number };
type Axis = Pick<Run, "u" | "n" | "offset">;

/** Where a segment lies along `run` (its two ends, in order), and how far across its line its farther end is. */
function place(run: Axis, segment: Segment) {
  const t0 = segment.x0 * run.u.x + segment.y0 * run.u.y, t1 = segment.x1 * run.u.x + segment.y1 * run.u.y;
  const n0 = segment.x0 * run.n.x + segment.y0 * run.n.y - run.offset, n1 = segment.x1 * run.n.x + segment.y1 * run.n.y - run.offset;
  return { lo: Math.min(t0, t1), hi: Math.max(t0, t1), across: Math.max(Math.abs(n0), Math.abs(n1)) };
}

/**
 * A chain of dashes (in order along `reference`) cut where it leaves one common line: each piece is the longest run of
 * dashes from where the last one ends whose ends all lie within ALIGN_PT of the line from the start of its first dash
 * to the end of its last. Each piece comes with that line, `reference`'s direction and side kept, and its dashes on it.
 */
function straightPieces(chain: readonly number[], segments: readonly Segment[], reference: Axis) {
  const ends = chain.map((id) => {
    const { x0, y0, x1, y1 } = segments[id];
    const first = { x: x0, y: y0 }, last = { x: x1, y: y1 };
    return x0 * reference.u.x + y0 * reference.u.y <= x1 * reference.u.x + y1 * reference.u.y ? [first, last] : [last, first];
  });
  const turn = reference.u.x * reference.n.y - reference.u.y * reference.n.x;
  const axis = (start: number, end: number): Axis => {
    const from = ends[start][0], to = ends[end][1];
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    const u = length > 0 ? { x: (to.x - from.x) / length, y: (to.y - from.y) / length } : reference.u;
    const n = turn > 0 ? { x: -u.y, y: u.x } : { x: u.y, y: -u.x };
    return { u, n, offset: from.x * n.x + from.y * n.y };
  };
  const pieces: Array<{ axis: Axis; line: Placed[] }> = [];
  for (let start = 0; start < chain.length;) {
    let end = start;
    while (end + 1 < chain.length) {
      const line = axis(start, end + 1);
      if (chain.slice(start, end + 2).some((id) => place(line, segments[id]).across > ALIGN_PT)) break;
      end += 1;
    }
    const line = axis(start, end);
    pieces.push({ axis: line, line: chain.slice(start, end + 1).map((id) => ({ id, ...place(line, segments[id]) })) });
    start = end + 1;
  }
  return pieces;
}

/** The series of a line of dashes, in order along it: MIN_DASHES dashes at least, each blank matching the first, INK. */
function regularSeries(line: readonly Placed[]): Placed[][] {
  const series: Placed[][] = [];
  const blank = (index: number) => line[index + 1].lo - line[index].hi;
  let start = 0;
  while (start + MIN_DASHES <= line.length) {
    const pitch = blank(start);
    let end = start + 1;
    while (end < line.length - 1 && regularBlank(blank(end), pitch)) end += 1;
    // line[start..end]; the blank after it breaks the pitch, and is no part of the pipe.
    const count = end - start + 1;
    let drawn = 0, blanks = 0;
    for (let index = start; index <= end; index += 1) {
      drawn += line[index].hi - line[index].lo;
      if (index < end) blanks += blank(index);
    }
    if (count >= MIN_DASHES && drawn / count >= INK * (blanks / (count - 1))) {
      series.push(line.slice(start, end + 1));
      start = end + 1;
    } else start = end;
  }
  return series;
}

/** A pipe's own network, or for a shared colour its candidates. */
export const networkOf = (run: Run) => run.network ?? `?${[...run.candidates].sort().join("+")}`;

/** Whether two runs are of one network, or of a parent and one of its members (the tint of HW in the outlines of HW-S). */
function related(left: Run, right: Run) {
  if (networkOf(left) === networkOf(right)) return true;
  return left.network !== null && right.network !== null
    && (PARENT_NETWORK[left.network] === right.network || PARENT_NETWORK[right.network] === left.network);
}

/**
 * Whether a series of dashes (`dashed`, one of `pipes`, indexed by `index`; `series` holds the indexes of the series)
 * draws another pipe. Along half its length at least, it runs within `band` (beyond their half width) of a series of
 * a related network, or of a related pipe that it lies within `edge` of (inside it or by its edge, where a band takes
 * a stroke), or with a third related line beyond either of them, within `band` too, along the stretch the three share.
 */
export function drawsAnother(dashed: Run, pipes: readonly Run[], series: ReadonlySet<number>, index: SegmentIndex, { band, edge }: { band: number; edge: number }) {
  const near = new Set<number>();
  for (let t = dashed.a; ; t = Math.min(dashed.b, t + index.cell)) {
    for (const id of index.near({ x: t * dashed.u.x + dashed.offset * dashed.n.x, y: t * dashed.u.y + dashed.offset * dashed.n.y }, index.cell)) {
      if (pipes[id] !== dashed && related(dashed, pipes[id])) near.add(id);
    }
    if (t >= dashed.b) break;
  }
  // How far across `pipe`'s axis, and on which side, a point lies.
  const across = (pipe: Run, x: number, y: number) => x * pipe.n.x + y * pipe.n.y - pipe.offset;
  const covered: Array<[number, number]> = [];
  for (const id of near) {
    const other = pipes[id];
    const placed = place(dashed, index.segments[id]);
    const lo = Math.max(dashed.a, placed.lo), hi = Math.min(dashed.b, placed.hi);
    if (hi <= lo || placed.across > band + other.width / 2) continue;
    if (series.has(id)) {
      covered.push([lo, hi]);
      continue;
    }
    // Across `other`'s axis, the dashes lie at s, inside it or by its edge.
    const middle = runSegment(dashed);
    const s = across(other, (middle.x0 + middle.x1) / 2, (middle.y0 + middle.y1) / 2);
    if (Math.abs(s) <= other.width / 2 + edge) {
      covered.push([lo, hi]);
      continue;
    }
    // Or a third line runs beside both, over the stretch the three share: at both ends of that stretch it lies at y
    // beyond `other` (y and s of opposite signs) or beyond the dashes (y past s). Only that stretch is covered.
    for (const found of near) {
      if (found === id) continue;
      const { x0, y0, x1, y1 } = index.segments[found];
      const t0 = x0 * dashed.u.x + y0 * dashed.u.y, t1 = x1 * dashed.u.x + y1 * dashed.u.y;
      const from = Math.max(lo, Math.min(t0, t1)), to = Math.min(hi, Math.max(t0, t1));
      if (to <= from) continue;
      const beyond = (t: number) => {
        const k = (t - t0) / (t1 - t0);
        const y = across(other, x0 + k * (x1 - x0), y0 + k * (y1 - y0));
        return Math.sign(y) === -Math.sign(s) ? Math.abs(y) <= band + other.width / 2 : y / s > 1 && Math.abs(y - s) <= band + pipes[found].width / 2;
      };
      if (beyond(from) && beyond(to)) covered.push([from, to]);
    }
  }
  let length = 0, end = -Infinity;
  for (const [lo, hi] of covered.sort((left, right) => left[0] - right[0])) {
    length += Math.max(0, hi - Math.max(lo, end));
    end = Math.max(end, hi);
  }
  return 2 * length >= dashed.b - dashed.a;
}

/**
 * The runs of a page, each series of dashes made one run. `gap` is the widest gap a run bridges by itself, `band` the
 * widest band, `edge` the widest gap across which a band takes a stroke.
 */
export function joinDashSeries(runs: readonly Run[], width: number, { band, edge, gap }: { band: number; edge: number; gap: number },
  near?: NearbyLabels): Run[] {
  const dashes = runs.flatMap((run, id) => (run.styles.length === 1 && run.profileWidth === undefined && run.b - run.a > 0
    && run.b - run.a <= DASH_MAX_PT && !run.printed.some(stroke => stroke.clipped) ? [id] : []));
  if (dashes.length < MIN_DASHES) return [...runs];
  const keys = new Map(dashes.map((id) => [id, JSON.stringify([runs[id].network, [...runs[id].candidates].sort(), runs[id].styles[0]])]));
  const segments = runs.map(runSegment);
  const index = new SegmentIndex(dashes.map((id) => segments[id]), width);
  // The nearest aligned dash beyond each end of each dash, of its network and pen.
  const beyond = new Map<number, Array<number | null>>();
  for (const id of dashes) {
    const run = runs[id];
    const nearest: Array<{ id: number; blank: number } | null> = [null, null];
    for (const [side, t] of [run.a, run.b].entries()) {
      const end = { x: t * run.u.x + run.offset * run.n.x, y: t * run.u.y + run.offset * run.n.y };
      for (const found of index.near(end, BLANK_MAX_PT)) {
        const other = dashes[found];
        if (other === id || keys.get(other) !== keys.get(id)) continue;
        const placed = place(run, segments[other]);
        if (placed.across > ALIGN_PT || place(runs[other], segments[id]).across > ALIGN_PT) continue;
        const blank = side === 1 ? placed.lo - run.b : run.a - placed.hi;
        if (blank > gap && blank <= BLANK_MAX_PT && blank < (nearest[side]?.blank ?? Infinity)) nearest[side] = { id: other, blank };
      }
    }
    beyond.set(id, nearest.map((entry) => entry?.id ?? null));
  }
  // Each dash and the dashes it follows and is followed by: a line of dashes has two ends.
  const links = new Map(dashes.map((id) => [id, (beyond.get(id) ?? []).filter((other): other is number => other !== null)]));
  const seen = new Set<number>();
  const found: Array<{ ids: number[]; pipe: Run }> = [];
  for (const head of dashes) {
    if (seen.has(head) || (links.get(head)?.length ?? 0) !== 1) continue;
    const chain: number[] = [];
    for (let next: number | undefined = head; next !== undefined; next = links.get(next)?.find((other) => !seen.has(other))) {
      chain.push(next);
      seen.add(next);
    }
    const reference = runs[head];
    const ordered = chain.map((id) => ({ id, ...place(reference, segments[id]) })).sort((left, right) => left.lo - right.lo);
    // A series lies on one line: where the chain leaves it (a curve), the series ends.
    for (const { axis, line } of straightPieces(ordered.map(({ id }) => id), segments, reference)) for (const series of regularSeries(line)) {
      const members = series.map(({ id }) => runs[id]);
      let weight = 0, offset = 0;
      for (const { id, lo, hi } of series) {
        const { x0, y0, x1, y1 } = segments[id];
        offset += (hi - lo) * (((x0 + x1) / 2) * axis.n.x + ((y0 + y1) / 2) * axis.n.y);
        weight += hi - lo;
      }
      const a = series[0].lo, b = series[series.length - 1].hi;
      const pipe: Run = {
        a, b, offset: offset / weight, width: Math.max(...members.map((member) => member.width)), u: axis.u, n: axis.n,
        network: reference.network, candidates: [...new Set(members.flatMap((member) => member.candidates))],
        styles: [...new Set(members.flatMap((member) => member.styles))], printed: members.flatMap((member) => member.printed),
        labelRails: members.flatMap(member => member.labelRails ?? []),
        dashGaps: series.slice(1).map(({ lo }, i) => ({ lo: series[i].hi, hi: lo })),
        // A size may change at the end of any dash, as at the end of any stroke.
        breaks: series.flatMap(({ lo, hi }) => [lo, hi]).filter((value) => value > a && value < b),
      };
      if (near) {
        const { x0, y0, x1, y1 } = runSegment(pipe);
        if (!acceptsDashLabels([{ x: x0, y: y0 }, { x: x1, y: y1 }], near, pipe.network)) continue;
      }
      found.push({ ids: series.map(({ id }) => id), pipe });
    }
  }
  // Two lines of dashes side by side are the edges of one band; dashes inside a pipe or by its edge its centre line,
  // its tint or one of its edges; lines of dashes on both sides of a pipe the edges of its insulation. None is one
  // more pipe, and they stay as drawn.
  const long = runs.filter((run) => run.b - run.a > DASH_MAX_PT);
  const beside = [...long, ...found.map(({ pipe }) => pipe)];
  const series = new Set(found.map((_, id) => long.length + id));
  const besideIndex = new SegmentIndex(beside.map(runSegment), width);
  const joined = new Map<number, Run>();
  const absorbed = new Set<number>();
  for (const { ids, pipe } of found) {
    if (drawsAnother(pipe, beside, series, besideIndex, { band, edge })) continue;
    joined.set(ids[0], pipe);
    for (const id of ids.slice(1)) absorbed.add(id);
  }
  if (joined.size === 0) return [...runs];
  return runs.flatMap((run, id) => (absorbed.has(id) ? [] : [joined.get(id) ?? run]));
}

/** The pieces of one line lie on it to the plotting precision, and a little more for a pipe drawn as a filled band. */
const PIECE_ALIGN_PT = 0.75;

/** Whether the page's clip cut the run short at its end `at`. Along the run, as its strokes may lie on both its edges. */
const cutAt = ({ printed, u }: Run, at: Point) => printed.some(({ segment: { x0, y0, x1, y1 }, clipped = 0 }) =>
  [[x0, y0], [x1, y1]].some(([x, y], end) => (clipped & (end + 1)) !== 0 && Math.abs((x - at.x) * u.x + (y - at.y) * u.y) < 0.01));

/**
 * Two pieces of one line as one run, the gap between them noted as a blank; null when they are not on one line, end to
 * end, or when the page's clip cut either beside the gap: what lies past it is not shown.
 */
function joinPair(left: Run, right: Run, named: boolean): Run | null {
  const pieces = [left, right].map((run) => ({ run, segment: runSegment(run) }));
  const at = (x: number, y: number) => x * left.u.x + y * left.u.y;
  const [first, last] = pieces.map(({ run, segment: { x0, y0, x1, y1 } }) => ({ run,
    ends: ([{ x: x0, y: y0 }, { x: x1, y: y1 }] as [Point, Point]).sort((one, other) => at(one.x, one.y) - at(other.x, other.y)) }))
    .sort((one, other) => at(one.ends[0].x, one.ends[0].y) - at(other.ends[0].x, other.ends[0].y));
  const from = first.ends[0], to = last.ends[1], length = distance(from, to);
  if (!(length > 0)) return null;
  const u = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  const turn = left.u.x * left.n.y - left.u.y * left.n.x, n = turn > 0 ? { x: -u.y, y: u.x } : { x: u.y, y: -u.x };
  const offset = from.x * n.x + from.y * n.y, along = ({ x, y }: Point) => x * u.x + y * u.y;
  if ([first.ends[1], last.ends[0]].some(({ x, y }) => Math.abs(x * n.x + y * n.y - offset) > PIECE_ALIGN_PT)) return null;
  const [lo, hi] = [along(first.ends[1]), along(last.ends[0])], runs = [first.run, last.run];
  if (hi <= lo || cutAt(first.run, first.ends[1]) || cutAt(last.run, last.ends[0])) return null;
  const point = (run: Run, t: number) => ({ x: t * run.u.x + run.offset * run.n.x, y: t * run.u.y + run.offset * run.n.y });
  const project = (run: Run, t: number) => along(point(run, t));
  const a = along(from), b = along(to);
  const gaps = runs.flatMap((run) => (run.dashGaps ?? []).map((gap) => {
    const ends = [project(run, gap.lo), project(run, gap.hi)];
    return { ...gap, lo: Math.min(...ends), hi: Math.max(...ends) };
  }));
  return {
    ...first.run, a, b, offset, u, n, width: Math.max(left.width, right.width),
    candidates: [...new Set(runs.flatMap((run) => run.candidates))], styles: [...new Set(runs.flatMap((run) => run.styles))],
    printed: runs.flatMap((run) => run.printed), labelRails: runs.flatMap((run) => run.labelRails ?? []),
    dashGaps: [...gaps, { lo, hi, ...(named && { named: true as const }) }].sort((one, other) => one.lo - other.lo),
    breaks: [...runs.flatMap((run) => run.breaks.map((t) => project(run, t))), lo, hi].filter((t) => t > a && t < b).sort((one, other) => one - other),
  };
}

/** The gap of a curve between two of its pieces, on both sides of `middle`: a run of its own, all of it a blank. */
function chordAcross(left: Run, right: Run, named: boolean, middle: Point): Run | null {
  const [from, to] = [left, right].map((run) => {
    const { x0, y0, x1, y1 } = runSegment(run), ends = [{ x: x0, y: y0 }, { x: x1, y: y1 }];
    return ends.sort((one, other) => distance(one, middle) - distance(other, middle))[0];
  });
  const length = distance(from, to);
  if (!(length > 0) || cutAt(left, from) || cutAt(right, to)) return null;
  const u = { x: (to.x - from.x) / length, y: (to.y - from.y) / length }, n = { x: -u.y, y: u.x };
  const a = from.x * u.x + from.y * u.y, b = a + length;
  return { a, b, offset: from.x * n.x + from.y * n.y, u, n, width: Math.max(left.width, right.width), network: left.network,
    candidates: [...left.candidates], styles: left.styles.filter((style) => right.styles.includes(style)), printed: [], labelRails: [],
    dashGaps: [{ lo: a, hi: b, ...(named && { named: true as const }) }], breaks: [] };
}

/** Two runs of one network drawn, in part at least, with one pen. */
export const sharePen = (left: Run, right: Run) => networkOf(left) === networkOf(right) && left.styles.some((style) => right.styles.includes(style));

/** The runs of a page while pieces of one line are joined two by two, whatever already holds each of them. */
export function joinPieces(runs: readonly Run[]) {
  const bends: Run[] = [], into = runs.map((_, id) => id), whole = [...runs];
  const root = (id: number): number => (into[id] === id ? id : (into[id] = root(into[id])));
  return {
    /** `middle`: the middle of a gap which is known to be the line's own; where the line turns there, a chord bridges it. */
    join(left: number, right: number, named: boolean, middle?: Point) {
      const [one, other] = [root(left), root(right)], joined = one === other ? null : joinPair(whole[one], whole[other], named);
      if (!joined) {
        const bend = middle && one !== other ? chordAcross(runs[left], runs[right], named, middle) : null;
        if (bend) bends.push(bend);
        return;
      }
      whole[one] = joined;
      into[other] = one;
    },
    runs: () => [...whole.filter((_, id) => into[id] === id), ...bends],
    /** The same, each with the pieces it is made of. */
    lines: (): Array<{ line: Run; parts: Run[] }> => {
      const parts = new Map<number, Run[]>();
      runs.forEach((run, id) => { const line = root(id), list = parts.get(line); if (list) list.push(run); else parts.set(line, [run]); });
      return [...[...parts].map(([id, pieces]) => ({ line: whole[id], parts: pieces })), ...bends.map((bend) => ({ line: bend, parts: [bend] }))];
    },
  };
}

/** Most dots a dash-dot line draws between two dashes. */
const MOST_DOTS = 4;
/** A dot of the drawing: a stroke of no length, which only a round pen shows. */
export type Dot = Point & { style: number };

/**
 * The runs of a page, the dashes of each dash-dot line (« — · — », « — · · — ») made one run: between two dashes of one
 * pen, on their axis, one to MOST_DOTS dots of that pen, evenly spread. The dots prove the line, whatever its dashes.
 */
export function joinDottedLines(runs: readonly Run[], width: number, dots: readonly Dot[], gap: number): Run[] {
  if (dots.length === 0 || runs.length < 2) return [...runs];
  const segments = runs.map(runSegment), index = new SegmentIndex(segments, width), pieces = joinPieces(runs);
  const dotIndex = new SegmentIndex(dots.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })), width);
  runs.forEach((run, id) => {
    if (run.profileWidth !== undefined || run.b - run.a <= 0) return;
    const at = (t: number) => ({ x: t * run.u.x + run.offset * run.n.x, y: t * run.u.y + run.offset * run.n.y });
    // Forwards only: the dash beyond looks back at the same blank.
    let t = run.b, pitch: number | null = null;
    const fits = (blank: number) => blank > gap && blank <= BLANK_MAX_PT && (pitch === null || regularBlank(blank, pitch));
    for (let count = 0; count <= MOST_DOTS; count += 1) {
      const mark = at(t);
      if (count > 0) {
        const next = index.near(mark, BLANK_MAX_PT).find((other) => {
          if (other === id || !sharePen(run, runs[other])) return false;
          const placed = place(run, segments[other]);
          return placed.across <= ALIGN_PT && fits(placed.lo - t);
        });
        if (next !== undefined) {
          pieces.join(id, next, false);
          return;
        }
      }
      const ahead = dotIndex.near(mark, BLANK_MAX_PT).flatMap((dot) => {
        const { x, y, style } = dots[dot], along = x * run.u.x + y * run.u.y, across = Math.abs(x * run.n.x + y * run.n.y - run.offset);
        return run.styles.includes(style) && across <= ALIGN_PT && fits(along - t) ? [along] : [];
      });
      if (ahead.length === 0) return;
      const following = Math.min(...ahead);
      pitch ??= following - t;
      t = following;
    }
  });
  return pieces.runs();
}
