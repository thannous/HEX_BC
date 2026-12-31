import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import type { VectorGroupKey } from "@/lib/takeoff/vectors/extraction";
import { orientation, orientationGap, SegmentIndex, type Segment } from "@/lib/takeoff/vectors/geometry";
import { isTintOrShade, PARENT_NETWORK } from "@/lib/takeoff/vectors/legend";
import type { RawSegment, Run } from "@/lib/takeoff/vectors/measure";

type Interval = [number, number];
type Overlap = { id: number; onAxis: Interval; onMark: Interval; offset: number; deviation: number };
type Promotion = { interval: Interval; network: NetworkCode };
type Tolerance = { angle: number; band: number; gap: number };

export function runSegment(run: Run): Segment {
  return {
    x0: run.a * run.u.x + run.offset * run.n.x, y0: run.a * run.u.y + run.offset * run.n.y,
    x1: run.b * run.u.x + run.offset * run.n.x, y1: run.b * run.u.y + run.offset * run.n.y,
  };
}

/** What is left of a run once stretches of its axis are taken out, no piece of `least` or less; the run itself where none is. */
export function withoutStretches(run: Run, taken: readonly Interval[], least: number): Run[] {
  if (taken.length === 0) return [run];
  const pieces: Run[] = [];
  let cursor = run.a;
  for (const [lo, hi] of [...[...taken].sort((one, other) => one[0] - other[0]), [run.b, run.b]]) {
    if (lo - cursor > least) pieces.push({ ...run, a: cursor, b: lo, breaks: run.breaks.filter((point) => point > cursor && point < lo) });
    cursor = Math.max(cursor, hi);
  }
  return pieces;
}

/** Project a shorter mark onto the axis. Keep the actual interval on BOTH runs, including for a reversed mark. */
function overlap(axis: Run, mark: Run, segment: Segment): Omit<Overlap, "id"> | null {
  const t0 = segment.x0 * axis.u.x + segment.y0 * axis.u.y;
  const t1 = segment.x1 * axis.u.x + segment.y1 * axis.u.y;
  const lo = Math.max(axis.a, Math.min(t0, t1)), hi = Math.min(axis.b, Math.max(t0, t1));
  if (hi <= lo) return null;
  const f0 = (lo - t0) / (t1 - t0), f1 = (hi - t0) / (t1 - t0);
  const d0 = segment.x0 * axis.n.x + segment.y0 * axis.n.y - axis.offset;
  const delta = (segment.x1 - segment.x0) * axis.n.x + (segment.y1 - segment.y0) * axis.n.y;
  const n0 = d0 + f0 * delta, n1 = d0 + f1 * delta;
  const length = mark.b - mark.a;
  return { onAxis: [lo, hi], onMark: [mark.a + Math.min(f0, f1) * length, mark.a + Math.max(f0, f1) * length],
    offset: (n0 + n1) / 2, deviation: Math.max(Math.abs(n0), Math.abs(n1)) };
}

function union(intervals: Interval[], maxGap = 0): Interval[] {
  const result: Interval[] = [];
  for (const [lo, hi] of intervals.sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && lo <= last[1] + maxGap) last[1] = Math.max(last[1], hi);
    else result.push([lo, hi]);
  }
  return result;
}

function along(run: Pick<Run, "u">, s: Segment): [number, number] {
  return [s.x0 * run.u.x + s.y0 * run.u.y, s.x1 * run.u.x + s.y1 * run.u.y];
}

function across(run: Run, s: Segment): [number, number] {
  return [s.x0 * run.n.x + s.y0 * run.n.y - run.offset, s.x1 * run.n.x + s.y1 * run.n.y - run.offset];
}

/** Cut a mapped tint only where two printed rails of the same pen enclose it. */
export function trimEnclosedTint(tint: Run, outlines: readonly Run[], styles: readonly VectorGroupKey[], tolerance: Tolerance,
  isMappedOutline: (style: number) => boolean): Run[] {
  const ink = styles[tint.styles[0]];
  const theta = orientation(runSegment(tint));
  const covered: Interval[] = [];
  for (const outline of outlines) {
    const axis = runSegment(outline);
    if (orientationGap(theta, orientation(axis)) > tolerance.angle) continue;
    const hit = overlap(tint, outline, axis);
    if (!hit || hit.deviation > tolerance.gap) continue;
    const rails = new Map<number, [Interval[], Interval[]]>();
    for (const { style, segment } of outline.printed) {
      const pen = styles[style];
      if (pen.layer !== ink.layer || pen.color === ink.color || !isMappedOutline(style)) continue;
      if (!isTintOrShade(ink.color, pen.color) && !isTintOrShade(pen.color, ink.color)) continue;
      if (orientationGap(theta, orientation(segment)) > tolerance.angle) continue;
      const [a, b] = along(tint, segment);
      const lo = Math.max(hit.onAxis[0], Math.min(a, b)), hi = Math.min(hit.onAxis[1], Math.max(a, b));
      if (hi <= lo) continue;
      const [n0, n1] = across(tint, segment);
      const start = n0 + (n1 - n0) * (lo - a) / (b - a);
      const end = n0 + (n1 - n0) * (hi - a) / (b - a);
      if (Math.max(Math.abs(start), Math.abs(end)) > tolerance.band / 2 || start * end <= 0) continue;
      const sides = rails.get(style) ?? [[], []];
      sides[start < 0 ? 0 : 1].push([lo, hi]);
      rails.set(style, sides);
    }
    for (const [negative, positive] of rails.values()) {
      const left = union(negative), right = union(positive);
      let leftIndex = 0, rightIndex = 0;
      while (leftIndex < left.length && rightIndex < right.length) {
        const [leftStart, leftEnd] = left[leftIndex], [rightStart, rightEnd] = right[rightIndex];
        const lo = Math.max(leftStart, rightStart), hi = Math.min(leftEnd, rightEnd);
        if (hi > lo) covered.push([lo, hi]);
        if (leftEnd <= rightEnd) leftIndex += 1;
        else rightIndex += 1;
      }
    }
  }
  return withoutStretches(tint, covered, 1e-6);
}

/** Source geometry is clipped to its own section of the pipe before a surviving fitting is drawn again. */
export function clipToRun(stroke: RawSegment, run: Pick<Run, "a" | "b" | "u">): RawSegment[] {
  const s = stroke.segment;
  const [a, b] = along(run, s);
  if (Math.min(a, b) >= run.a - 1e-7 && Math.max(a, b) <= run.b + 1e-7) return [stroke];
  if (Math.abs(b - a) < 1e-7) return [];
  const t0 = (run.a - a) / (b - a), t1 = (run.b - a) / (b - a);
  const lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(1, Math.max(t0, t1));
  if (hi <= lo) return [];
  return [{ ...stroke, segment: {
    x0: s.x0 + lo * (s.x1 - s.x0), y0: s.y0 + lo * (s.y1 - s.y0),
    x1: s.x0 + hi * (s.x1 - s.x0), y1: s.y0 + hi * (s.y1 - s.y0),
  } }];
}

/** A composite includes parts of a fitting. Only an identifiable printed centre mark already present in the
 * host's pen is redundant: it must lie between two actual, same-style rails all along its length. */
function enclosedCentreMark(stroke: RawSegment, axis: Run, styles: readonly VectorGroupKey[], theta: number, tolerance: Tolerance) {
  const s = stroke.segment, pen = styles[stroke.style].width;
  const [t0, t1] = along(axis, s), lo = Math.min(t0, t1), hi = Math.max(t0, t1);
  if (!axis.styles.includes(stroke.style) || hi - lo < 4 * pen || lo < axis.a - 1e-7 || hi > axis.b + 1e-7) return false;
  if (orientationGap(theta, orientation(s)) > tolerance.angle || Math.max(...across(axis, s).map(Math.abs)) > Math.min(tolerance.gap, pen) / 2) return false;
  const borders = new Map<number, number>();
  for (const other of axis.printed) {
    if (other.style === stroke.style || orientationGap(theta, orientation(other.segment)) > tolerance.angle) continue;
    const [a, b] = along(axis, other.segment);
    if (Math.min(a, b) > lo + 1e-7 || Math.max(a, b) < hi - 1e-7) continue;
    const n = across(axis, other.segment);
    if (Math.max(...n.map(Math.abs)) > tolerance.band / 2) continue;
    const side = Math.min(...n) > pen / 2 ? 1 : Math.max(...n) < -pen / 2 ? 2 : 0;
    const mask = (borders.get(other.style) ?? 0) | side;
    if (mask === 3) return true;
    borders.set(other.style, mask);
  }
  return false;
}

/** Two distinct pairs of matching dashes on opposite sides, centred on the same inked axis.
 * A lone nearby line, one crossing, or a full-length independent parallel pipe supplies no such evidence. */
function pairedMarks(axis: number, marks: Overlap[], gap: number, independentlyLabelled: (a: number, b: number) => boolean): Overlap[] {
  const matched = new Set<Overlap>();
  const sites: Interval[] = [];
  marks.sort((a, b) => a.onAxis[0] - b.onAxis[0]);
  for (let i = 0; i < marks.length; i++) {
    const first = marks[i];
    for (let j = i + 1; j < marks.length && marks[j].onAxis[0] < first.onAxis[1]; j++) {
      const other = marks[j];
      if (first.offset * other.offset >= 0 || Math.abs(first.offset + other.offset) > gap) continue;
      const start = other.onAxis[0], end = Math.min(first.onAxis[1], other.onAxis[1]);
      const shorter = Math.min(first.onAxis[1] - first.onAxis[0], other.onAxis[1] - other.onAxis[0]);
      if (end - start < shorter / 3) continue;
      if (independentlyLabelled(first.id, other.id) || independentlyLabelled(axis, first.id) || independentlyLabelled(axis, other.id)) return [];
      matched.add(first);
      matched.add(other);
      sites.push([start, end]);
    }
  }
  const pairs = [...matched];
  if (pairs.filter(mark => mark.offset < 0).length < 2 || pairs.filter(mark => mark.offset > 0).length < 2) return [];
  return union(sites).length >= 2 ? pairs : [];
}

/** Resolve two printed conventions after the first banding pass, before labels attach.
 * A slight angle difference can split a short stroke from the longer stroke under the very same pen.
 * A different tint on a pipe's axis can leave its two dashed outlines on a member network, outside the
 * normal parent/member reach. Their repeated, symmetric pairing identifies the same pipe. */
export function removeRepeatedPipeStrokes(runs: readonly Run[], styles: readonly VectorGroupKey[], width: number, tolerance: Tolerance,
  rebundle: (segments: readonly RawSegment[]) => Run[], independentlyLabelled: (a: number, b: number) => boolean): Run[] {
  const segments = runs.map(runSegment);
  const directions = segments.map(orientation);
  const index = new SegmentIndex(segments, width);
  const cuts = runs.map(() => [] as Interval[]);
  const promotions = runs.map(() => [] as Promotion[]);
  const redundantInk = new Map<number, Set<RawSegment>>();
  const marksByAxis = new Map<number, Map<number, Overlap[]>>();
  const tints = new Map<number, Map<number, boolean>>();
  const relatedInk = (a: number, b: number) => {
    const compared = tints.get(a) ?? new Map<number, boolean>();
    let answer = compared.get(b);
    if (answer !== undefined) return answer;
    const left = styles[a].color, right = styles[b].color;
    answer = left !== right && (isTintOrShade(left, right) || isTintOrShade(right, left));
    compared.set(b, answer);
    tints.set(a, compared);
    return answer;
  };
  runs.forEach((mark, id) => {
    if (mark.network === null) return;
    const style = mark.styles[0], ink = styles[style], segment = segments[id];
    const nearby = new Set<number>();
    for (const f of [0, 0.5, 1]) {
      const point = { x: segment.x0 + (segment.x1 - segment.x0) * f, y: segment.y0 + (segment.y1 - segment.y0) * f };
      for (const other of index.near(point, tolerance.band)) nearby.add(other);
    }
    for (const other of nearby) {
      const axis = runs[other];
      if (axis.network === null || axis.b - axis.a < 2 * (mark.b - mark.a)) continue;
      if (axis.network !== mark.network && PARENT_NETWORK[axis.network] !== mark.network && PARENT_NETWORK[mark.network] !== axis.network) continue;
      if (orientationGap(directions[id], directions[other]) > tolerance.angle) continue;
      const hit = overlap(axis, mark, segment);
      if (!hit || hit.deviation > tolerance.band / 2) continue;
      if (mark.styles.length > 1) {
        if (axis.network === mark.network && axis.width > 0 && hit.deviation <= tolerance.gap && !independentlyLabelled(id, other)) {
          for (const stroke of mark.printed) {
            if (!enclosedCentreMark(stroke, axis, styles, directions[other], tolerance)) continue;
            const removed = redundantInk.get(id) ?? new Set<RawSegment>();
            removed.add(stroke);
            redundantInk.set(id, removed);
          }
        }
        continue;
      }
      if (axis.network === mark.network && axis.styles.includes(style) && hit.deviation <= Math.min(tolerance.gap, ink.width) / 2 && !independentlyLabelled(id, other)) {
        cuts[id].push(hit.onMark);
        continue;
      }
      if (!axis.styles.some(s => relatedInk(style, s) && (axis.network !== mark.network || styles[s].layer === ink.layer))) continue;
      const groups = marksByAxis.get(other) ?? new Map<number, Overlap[]>();
      const group = groups.get(style) ?? [];
      group.push({ id, ...hit });
      groups.set(style, group);
      marksByAxis.set(other, groups);
    }
  });
  for (const [id, groups] of marksByAxis) {
    const pairs = [...groups.values()].map(group => pairedMarks(id, group, tolerance.gap, independentlyLabelled)).filter(group => group.length);
    // Two different member networks claiming the same parent axis are independent evidence to review.
    const members = new Set(pairs.map(group => runs[group[0].id].network).filter(network => network !== runs[id].network));
    if (members.size > 1) continue;
    for (const group of pairs) {
      const network = runs[group[0].id].network!;
      for (const hit of group) cuts[hit.id].push(hit.onMark);
      if (PARENT_NETWORK[network] !== runs[id].network) continue;
      // The more specific member is supported through the normal whitespace of its repeated dash.
      // A long unmarked part of the centreline retains the original network.
      const lengths = group.map(hit => hit.onAxis[1] - hit.onAxis[0]).sort((a, b) => a - b);
      for (const interval of union(group.map(hit => hit.onAxis), lengths[Math.floor(lengths.length / 2)])) {
        promotions[id].push({ interval, network });
      }
    }
  }
  return runs.flatMap((run, id) => {
    const duplicate = redundantInk.get(id);
    if (duplicate && !promotions[id].length && !cuts[id].length) {
      const remaining = run.printed.filter(stroke => !duplicate.has(stroke)).flatMap(stroke => clipToRun(stroke, run));
      return rebundle(remaining).map(part => ({ ...run, ...part }));
    }
    if (!cuts[id].length && !promotions[id].length) return [run];
    const removed = union(cuts[id]);
    const marks = promotions[id];
    const limits = [...new Set([run.a, run.b, ...removed.flat(), ...marks.flatMap(p => p.interval)])].sort((a, b) => a - b);
    const kept: Run[] = [];
    for (let i = 1; i < limits.length; i++) {
      const a = Math.max(run.a, limits[i - 1]), b = Math.min(run.b, limits[i]), mid = (a + b) / 2;
      if (b - a < 1e-7 || removed.some(([lo, hi]) => mid >= lo && mid <= hi)) continue;
      const network = marks.find(p => mid >= p.interval[0] && mid <= p.interval[1])?.network ?? run.network;
      kept.push({ ...run, network, a, b, breaks: run.breaks.filter(t => t > a && t < b) });
    }
    return kept;
  });
}
