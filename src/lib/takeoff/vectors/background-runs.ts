import { orientation, orientationGap, type Segment } from "@/lib/takeoff/vectors/geometry";
import { networksJoin } from "@/lib/takeoff/vectors/legend";
import { ANGLE_SPAN, RUN_GAP_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import { MIN_DASHES } from "@/lib/takeoff/vectors/pipe-dashes";
import { ON_LINE_PT } from "@/lib/takeoff/vectors/pipe-edges";
import { regularBlank } from "@/lib/takeoff/vectors/pipe-gaps";
import { runSegment } from "@/lib/takeoff/vectors/pipe-strokes";
import type { Run } from "@/lib/takeoff/vectors/run-bundling";

type Interval = [number, number];
/** Coloured strokes this near along a line are one line, its dashes for one; a change of ink shorter than this is none (pt). */
const APART_PT = 12;
/**
 * On a pipe of one ink, a line of the other no longer than this is a symbol, unless it goes along half of the pipe (pt). In
 * colour on a grey pipe, a valve or a meter is shorter than the section of pipe replaced there.
 */
const SYMBOL_PT = { grey: 40, coloured: 24 } as const;
/** The dashes of a pipe over the grey, and the longest blank between two (pt): valves are shorter, sections replaced one by one longer. */
const DASH_PT = [12, 45] as const, BLANK_PT = 20;

function union(intervals: readonly Interval[], gap = 0): Interval[] {
  const joined: Interval[] = [];
  for (const [lo, hi] of [...intervals].sort((left, right) => left[0] - right[0])) {
    const last = joined.at(-1);
    if (last && lo <= last[1] + gap) last[1] = Math.max(last[1], hi);
    else joined.push([lo, hi]);
  }
  return joined;
}

/** Each series of dashes drawn one by one, from its first dash to its last one: three of them at least (pipe-dashes.ts), alike but for the two ends, with regular blanks. */
function dashSeries(intervals: readonly Interval[]): Interval[] {
  const series: Interval[] = [], blank = (at: number) => intervals[at + 1][0] - intervals[at][1];
  let first = 0;
  for (let last = 1; last < intervals.length; last += 1) {
    if (last + 1 < intervals.length && regularBlank(blank(last), blank(first))) continue;
    const lengths = intervals.slice(first, last + 1).map(([lo, hi]) => hi - lo), whole = lengths.slice(1, -1), dash = Math.max(...whole, 0);
    const alike = whole.every((length) => regularBlank(length, dash)) && Math.max(lengths[0], lengths.at(-1)!) <= 1.2 * dash;
    if (lengths.length >= MIN_DASHES && alike && dash >= DASH_PT[0] && dash <= DASH_PT[1] && blank(first) <= BLANK_PT) series.push([intervals[first][0], intervals[last][1]]);
    first = last;
  }
  return series;
}

function without(intervals: readonly Interval[], others: readonly Interval[]): Interval[] {
  return others.reduce<Interval[]>((left, [from, to]) => left.flatMap(([lo, hi]) => ([[lo, Math.min(hi, from)], [Math.max(lo, to), hi]] as Interval[]).filter(([a, b]) => b > a)), [...intervals]);
}

const lengthOf = (intervals: readonly Interval[]) => intervals.reduce((sum, [lo, hi]) => sum + hi - lo, 0);

/** The part of a run a segment goes along, no farther than `reach` from its axis: one interval, or none. */
function along(run: Run, { x0, y0, x1, y1 }: Segment, reach: number): Interval[] {
  const from = x0 * run.u.x + y0 * run.u.y, to = x1 * run.u.x + y1 * run.u.y, near = x0 * run.n.x + y0 * run.n.y - run.offset, far = x1 * run.n.x + y1 * run.n.y - run.offset;
  const lo = Math.max(run.a, Math.min(from, to)), hi = Math.min(run.b, Math.max(from, to)), away = (t: number) => Math.abs(near + ((t - from) / (to - from)) * (far - near));
  return hi > lo && Math.max(away(lo), away(hi)) <= reach ? [[lo, hi]] : [];
}

/**
 * The runs of a page, those that hold the grey of its background (`held`, faded-strokes.ts) cut where their ink changes, and
 * marked (`background`) where that grey alone draws them. A new pipe in colour over the grey one is new, whichever of the two
 * was kept for both (`before`: the runs before each length was kept once), and so is what goes on in colour beyond the grey.
 * The ink that draws most of a pipe draws its gaps too, and what is short in the other is a symbol on it: a coloured valve on
 * a grey pipe is no new pipe, the grey axes of a drain on a new pipe hold back none of it.
 */
export function cutBackgroundRuns(runs: readonly Run[], before: readonly Run[], held: ReadonlySet<number>): Run[] {
  const hasGrey = (run: Run) => run.styles.some((style) => held.has(style));
  const coloured = before.filter((run) => run.styles.some((style) => !held.has(style)));
  return runs.flatMap((run): Run[] => {
    if (!hasGrey(run)) return [run];
    const theta = orientation(runSegment(run)), length = run.b - run.a;
    const onLine = (other: Run) => {
      const segment = runSegment(other), same = other.network && run.network ? networksJoin(other.network, run.network) : other.candidates.join() === run.candidates.join();
      return same && orientationGap(orientation(segment), theta) <= ANGLE_SPAN ? along(run, segment, Math.abs(run.width - other.width) / 2 + ON_LINE_PT) : [];
    };
    const inked = (other: Run, grey: boolean) => other.printed.flatMap(({ segment, style }) =>
      (held.has(style) === grey && orientationGap(orientation(segment), theta) <= ANGLE_SPAN ? along(run, segment, Infinity) : []));
    const drawn = coloured.flatMap((other) => (hasGrey(other) && onLine(other).length > 0 ? inked(other, false) : onLine(other)));
    const counted = runs.flatMap((other) => (hasGrey(other) ? [] : onLine(other)));
    const pieces = union(drawn, RUN_GAP_PT), series = dashSeries(pieces), colour = without(union([...pieces, ...series], APART_PT), counted);
    // Two small symbols side by side are no section: one long enough by itself is, or a series of dashes.
    const isSection = ([lo, hi]: Interval) => [...pieces, ...series].some(([a, b]) => b - a > SYMBOL_PT.coloured && a < hi && b > lo);
    const grey = without(union(inked(run, true), APART_PT), colour);
    const isGrey = colour.length === 0 || lengthOf(grey) > lengthOf(colour), [most, least] = isGrey ? [grey, colour] : [colour, grey];
    const from = Math.min(...most.map(([lo]) => lo)), to = Math.max(...most.map(([, hi]) => hi)), symbolOf = (part: Interval) => Math.min(SYMBOL_PT[isGrey && isSection(part) ? "coloured" : "grey"], length / 2);
    const apart = least.flatMap((part) => (part[1] - part[0] > symbolOf(part) ? [part] : without([part], [[from, to]])))
      .filter(([lo, hi]) => hi - lo > Math.min(APART_PT, length / 2));
    const rest = without([[run.a, run.b]], apart).filter(([lo, hi]) => apart.length === 0 || hi - lo > APART_PT);
    const bounds = [run.a, ...rest.flat().filter((at) => at > run.a && at < run.b), run.b];
    return bounds.slice(1).map((b, index) => {
      const a = bounds[index], middle = (a + b) / 2, inRest = rest.some(([lo, hi]) => middle > lo && middle < hi);
      return { ...run, a, b, breaks: run.breaks.filter((at) => at > a && at < b), ...(inRest === isGrey && { background: true }) };
    });
  });
}
