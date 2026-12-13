import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { distanceToSegment, orientation, orientationGap, SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";
import type { RawSegment } from "@/lib/takeoff/vectors/measure";

export type IndependentRails = (rails: readonly (readonly RawSegment[])[]) => boolean;
export type ProjectedStroke = { lo: number; hi: number; offset: number; member: RawSegment; printedOffset?: number; labelSource?: Segment; jacket?: true };
type Span = [number, number];
export type MonochromeBand = { axis: Segment; pen: number; bore: number; jacket: number; ends: Point[][]; elbows: Point[][]; accept: () => void };
type Pair = { low: ProjectedStroke; high: ProjectedStroke; radius: number; axis: number; from: number; to: number; jacket?: true };

// In physical points on the PDF. Width alone never establishes that two strokes belong to one pipe.
const MAX_RADIUS = 12;
export const INK_TOLERANCE = 0.18;

/** Consecutive collinear strokes of one printed path are one straight for recognition. The measuring
 * pass still receives the original printed segments and every original station for changes of bore. */
export function straightPathIds(model: PageModel, eligible?: readonly boolean[]) {
  const at = readStrokes(model);
  const ids = new Int32Array(model.segmentGroup.length);
  model.extraction.paths.forEach((path, i) => {
    const first = model.pathSegment[i];
    if (path.count < 3 || first < 0 || (eligible && !eligible[model.segmentGroup[first]])) return;
    let start = first;
    const end = first + path.count - 1;
    for (let id = first + 1; id <= end; id++) {
      if (id < end) {
        const a = at(id - 1), b = at(id);
        const dx = a.x1 - a.x0, dy = a.y1 - a.y0, ex = b.x1 - b.x0, ey = b.y1 - b.y0;
        if (dx * ex + dy * ey > 0 && Math.abs(dx * ey - dy * ex) <= 0.001 * Math.min(Math.hypot(dx, dy), Math.hypot(ex, ey))) continue;
      }
      if (id - start > 1) ids.fill(start + 1, start, id);
      start = id;
    }
  });
  return ids;
}

function continuousStrokes(input: readonly ProjectedStroke[], direction: Point) {
  const fragments = new Map<number, ProjectedStroke[]>();
  const whole: ProjectedStroke[] = [];
  for (const stroke of input) {
    const id = stroke.member.straight;
    if (!id || stroke.member.band !== undefined) { whole.push(stroke); continue; }
    const pieces = fragments.get(id);
    if (pieces) pieces.push(stroke);
    else fragments.set(id, [stroke]);
  }
  const originals = new Map<ProjectedStroke, ProjectedStroke[]>();
  const endpoint = (stroke: ProjectedStroke, low: boolean) => {
    const { x0, y0, x1, y1 } = stroke.member.segment;
    return (((x1 - x0) * direction.x + (y1 - y0) * direction.y >= 0) === low) ? { x: x0, y: y0 } : { x: x1, y: y1 };
  };
  for (const pieces of fragments.values()) {
    pieces.sort((a, b) => a.lo - b.lo);
    if (pieces.length === 1 || pieces.some((piece, i) => i > 0 && Math.abs(piece.lo - pieces[i - 1].hi) > 0.001)) {
      whole.push(...pieces);
      continue;
    }
    const first = pieces[0], last = pieces[pieces.length - 1];
    const a = endpoint(first, true), b = endpoint(last, false);
    const joined = { ...first, hi: last.hi, member: { ...first.member, segment: { x0: a.x, y0: a.y, x1: b.x, y1: b.y } } };
    whole.push(joined);
    originals.set(joined, pieces);
  }
  return { whole, originals };
}

function nearestRailPair(centre: ProjectedStroke, left: readonly ProjectedStroke[], right: readonly ProjectedStroke[],
  inner?: Pair): Pair | undefined {
  const minimum = (inner?.radius ?? 0) + INK_TOLERANCE;
  const target = inner ?? { from: centre.lo, to: centre.hi };
  let first = 0;
  let nearestOffset: number | undefined;
  let best: Pair | undefined;
  let bestEnds = Infinity;
  let ambiguous = false;
  for (const low of left) {
    const distance = centre.offset - low.offset;
    if (distance <= minimum) continue;
    if (nearestOffset !== undefined && low.offset < nearestOffset - INK_TOLERANCE) break;
    const reflected = centre.offset + distance;
    while (first < right.length && right[first].offset < reflected - 2 * INK_TOLERANCE) first++;
    for (let i = first; i < right.length && right[i].offset <= reflected + 2 * INK_TOLERANCE; i++) {
      const high = right[i];
      if (high.offset - centre.offset <= minimum || low.member.style !== high.member.style) continue;
      const radius = (high.offset - low.offset) / 2, axis = (high.offset + low.offset) / 2;
      const from = (low.lo + high.lo) / 2, to = (low.hi + high.hi) / 2;
      if (Math.abs(axis - centre.offset) > Math.min(INK_TOLERANCE, radius / 5)
        || Math.abs(low.lo - high.lo) > 8 * radius + INK_TOLERANCE
        || Math.abs(low.hi - high.hi) > 8 * radius + INK_TOLERANCE || to - from < 3 * radius) continue;
      // At a shared edge, several copies can occupy the same offset. Keep the one whose
      // endpoints best agree with the pipe walls.
      const ends = Math.abs(from - target.from) + Math.abs(to - target.to);
      if (best && Math.abs(ends - bestEnds) <= 1e-6) {
        const sameInk = (a: ProjectedStroke, b: ProjectedStroke) => a.member.style === b.member.style
          && Math.abs(a.offset - b.offset) <= INK_TOLERANCE
          && Math.abs(a.lo - b.lo) <= INK_TOLERANCE && Math.abs(a.hi - b.hi) <= INK_TOLERANCE;
        ambiguous ||= !sameInk(low, best.low) || !sameInk(high, best.high);
        continue;
      }
      if (ends > bestEnds) continue;
      ambiguous = false;
      nearestOffset ??= low.offset;
      best = { low, high, radius, axis, from, to };
      bestEnds = ends;
    }
  }
  return ambiguous ? undefined : best;
}

/** Match two pairs of rails around a separately printed axis. Each pair uses one pen and has matching
 * ends (including a mitred elbow). A single pair, a parallel neighbour, and a crossing give no match.
 * The station of a centre dash is enough to identify a longer, continuous pair of tube walls. */
export function locateInsulatedStrokes(projected: readonly ProjectedStroke[], direction: Point, monochrome: MonochromeBand[],
  independentlyMarked?: IndependentRails, scopeReview?: Set<NetworkCode>): () => readonly ProjectedStroke[] {
  if (projected.length < 5) return () => projected;
  const { whole, originals } = continuousStrokes(projected, direction);
  const eligible = whole.filter(stroke => stroke.member.band === undefined && stroke.member.network !== null && stroke.hi - stroke.lo >= 1);
  if (eligible.length < 5) return () => projected;
  const byStart = [...eligible].sort((a, b) => a.lo - b.lo);
  const byEnd = [...eligible].sort((a, b) => a.hi - b.hi);
  const byCentre = eligible.sort((a, b) => (a.lo + a.hi) - (b.lo + b.hi));
  const rows = new Map<number, Set<ProjectedStroke>>();
  const aligned = new Map<ProjectedStroke, (Pair & { spans: Span[] })[]>();
  const protectedStrokes = new Set<ProjectedStroke>();
  const outerAxes = new Map<ProjectedStroke, { axis: number; span: Span }[]>();
  const resolveLabels: (() => void)[] = [];
  const sharedEdge = (stroke: ProjectedStroke, span: Span) => {
    const station = (span[0] + span[1]) / 2;
    const owners = outerAxes.get(stroke)?.filter(owner => owner.span[0] <= station && station <= owner.span[1]);
    return !!owners?.some(owner => owner.axis < stroke.offset - INK_TOLERANCE) && owners.some(owner => owner.axis > stroke.offset + INK_TOLERANCE);
  };
  const save = (pair: Pair, span: Span) => {
    for (const stroke of [pair.low, pair.high]) {
      const matches = aligned.get(stroke) ?? [];
      const old = matches.find(old => old.low === pair.low && old.high === pair.high && old.jacket === pair.jacket);
      if (old) old.spans.push(span);
      else matches.push({ ...pair, spans: [span] });
      aligned.set(stroke, matches);
    }
  };
  // Sweep the intervals once. Long PDF coordinates use the same memory as short ones.
  let start = 0, end = 0;
  for (const centre of byCentre) {
    const at = (centre.lo + centre.hi) / 2;
    while (start < byStart.length && byStart[start].lo <= at) {
      const stroke = byStart[start++];
      const row = Math.floor(stroke.offset / MAX_RADIUS);
      let active = rows.get(row);
      if (!active) rows.set(row, active = new Set());
      active.add(stroke);
    }
    while (end < byEnd.length && byEnd[end].hi < at) {
      const stroke = byEnd[end++];
      rows.get(Math.floor(stroke.offset / MAX_RADIUS))?.delete(stroke);
    }
    const row = Math.floor(centre.offset / MAX_RADIUS);
    const angle = orientation(centre.member.segment);
    const nearby = [row - 1, row, row + 1].flatMap(key => [...(rows.get(key) ?? [])]).filter(stroke =>
      Math.abs(stroke.offset - centre.offset) <= MAX_RADIUS && orientationGap(angle, orientation(stroke.member.segment)) < 0.002);
    // A duplicated central line can be the coincident outer walls of adjacent pipes.
    if (nearby.some(s => s !== centre && s.member.style === centre.member.style
      && Math.abs(s.offset - centre.offset) < 0.05 && Math.abs(s.lo - centre.lo) < 0.05 && Math.abs(s.hi - centre.hi) < 0.05)) continue;
    const left = nearby.filter(s => s.offset < centre.offset - INK_TOLERANCE).sort((a, b) => b.offset - a.offset);
    const right = nearby.filter(s => s.offset > centre.offset + INK_TOLERANCE).sort((a, b) => a.offset - b.offset);
    // Nearby parallel jackets may put an unmatched rail between the axis and its own rails.
    const walls = nearestRailPair(centre, left, right);
    const jacket = walls && nearestRailPair(centre, left, right, walls);
    if (!walls || !jacket) continue;
    const sameStart = Math.abs(walls.from - jacket.from) <= INK_TOLERANCE;
    const sameEnd = Math.abs(walls.to - jacket.to) <= INK_TOLERANCE;
    // At an acute elbow both pairs terminate on the same bisector; their tip offsets scale with their radius.
    const consistentEnd = (side: "lo" | "hi", sameStation: boolean) => {
      const wallSlope = (walls.low[side] - walls.high[side]) / (2 * walls.radius);
      const jacketSlope = (jacket.low[side] - jacket.high[side]) / (2 * jacket.radius);
      return Math.max(Math.abs(wallSlope), Math.abs(jacketSlope)) <= 1 + INK_TOLERANCE / (2 * walls.radius)
        || (sameStation && Math.abs(wallSlope - jacketSlope) < 0.12);
    };
    if (!consistentEnd("lo", sameStart) || !consistentEnd("hi", sameEnd)) continue;
    if (walls.low.member.style === jacket.low.member.style && !(sameStart && sameEnd)) continue;
    const motif = [centre, walls.low, walls.high, jacket.low, jacket.high];
    const common: Span = [Math.max(walls.from, jacket.from), Math.min(walls.to, jacket.to)];
    if (common[1] <= common[0]) continue;
    const accept = () => {
      const jackets = [{ ...jacket, jacket: true as const }];
      // The two boundaries can be printed twice where two jackets touch.
      for (const side of ["low", "high"] as const) {
        const edge = jacket[side];
        for (const copy of nearby) {
          if (copy !== edge && copy.member.style === edge.member.style && Math.abs(copy.offset - edge.offset) < 0.05
            && Math.abs(copy.lo - edge.lo) < 0.05 && Math.abs(copy.hi - edge.hi) < 0.05) jackets.push({ ...jacket, [side]: copy, jacket: true });
        }
      }
      for (const pair of jackets) {
        for (const edge of [pair.low, pair.high]) {
          const axes = outerAxes.get(edge) ?? [];
          axes.push({ axis: pair.axis, span: common });
          outerAxes.set(edge, axes);
        }
      }
      resolveLabels.push(() => {
        // A single shared boundary between two attested jackets is neither a third axis nor an independent callout target.
        if (sharedEdge(centre, common)) return;
        const distinct = motif.filter(stroke => !sharedEdge(stroke, common));
        if (independentlyMarked?.(distinct.map(stroke => (originals.get(stroke) ?? [stroke]).map(piece => piece.member)))) {
          for (const stroke of distinct) protectedStrokes.add(stroke);
          return;
        }
        if (scopeReview && centre.member.network && motif.some(stroke => stroke.member.retained)) scopeReview.add(centre.member.network);
        save(walls, common);
        for (const pair of jackets) save(pair, common);
      });
    };
    const samePen = centre.member.style === walls.low.member.style || centre.member.style === jacket.low.member.style;
    if (!samePen) { accept(); continue; }
    if (walls.low.member.style !== jacket.low.member.style || !sameStart || !sameEnd
      || Math.abs(centre.lo - walls.from) > INK_TOLERANCE || Math.abs(centre.hi - walls.to) > INK_TOLERANCE) continue;
    const sides = ["lo", "hi"] as const;
    const ends = sides.map(side => motif.map(({ member: { segment: { x0, y0, x1, y1 } } }) => {
      const forwards = (x1 - x0) * direction.x + (y1 - y0) * direction.y >= 0;
      return (side === "lo") === forwards ? { x: x0, y: y0 } : { x: x1, y: y1 };
    }));
    const elbows = ends.filter((_, i) => {
      const side = sides[i];
      const inner = (walls.low[side] - walls.high[side]) / (2 * walls.radius);
      const outer = (jacket.low[side] - jacket.high[side]) / (2 * jacket.radius);
      return Math.abs(inner) > 0.3 && Math.abs(outer - inner) < 0.12;
    });
    monochrome.push({ axis: centre.member.segment, pen: centre.member.style, bore: walls.radius, jacket: jacket.radius, ends, elbows, accept });
  }
  const locate = (stroke: ProjectedStroke): ProjectedStroke[] => {
    const pieces = originals.get(stroke) ?? [stroke];
    const pairs = aligned.get(stroke);
    if (!pairs || protectedStrokes.has(stroke)) return pieces;
    const supported = pairs.filter(pair => !protectedStrokes.has(pair.low) && !protectedStrokes.has(pair.high));
    if (supported.length === 0) return pieces;
    const axes = supported.filter((pair, i) => supported.slice(0, i).every(other => Math.abs(other.axis - pair.axis) > INK_TOLERANCE));
    // Coincident outer walls belong to the two neighbouring jackets. Other competing axes remain unresolved.
    if (axes.length > 1 && (!axes.every(pair => pair.jacket) || axes.length !== 2
      || (axes[0].axis - stroke.offset) * (axes[1].axis - stroke.offset) >= 0)) return pieces;
    const projected: ProjectedStroke[] = [];
    const covered: Span[] = [];
    for (const pair of axes) {
      const wall: Span[] = [], jacket: Span[] = [];
      for (const support of supported) {
        if (Math.abs(pair.axis - support.axis) > INK_TOLERANCE) continue;
        for (const [lo, hi] of support.spans) {
          (support.jacket ? jacket : wall).push([lo, hi]);
          // A mitred end reaches the centreline only inside the span supported by its matching pair.
          covered.push([lo <= support.from + INK_TOLERANCE ? stroke.lo : lo, hi >= support.to - INK_TOLERANCE ? stroke.hi : hi]);
        }
      }
      for (const [isJacket, spans] of [[undefined, wall], [true, jacket]] as const) {
        for (const [lo, hi] of mergeSpans(spans)) {
          projected.push({ ...stroke, offset: pair.axis, printedOffset: stroke.offset, jacket: isJacket, lo, hi });
        }
      }
    }
    let from = stroke.lo;
    for (const [lo, hi] of mergeSpans(covered)) {
      if (lo > from + INK_TOLERANCE) projected.push({ ...stroke, lo: from, hi: Math.min(lo, stroke.hi) });
      from = Math.max(from, hi);
    }
    if (from < stroke.hi - INK_TOLERANCE) projected.push({ ...stroke, lo: from });
    if (pieces.length === 1) return projected;
    return projected.flatMap(part => pieces.flatMap((piece, i) => {
      const lo = i === 0 ? part.lo : Math.max(part.lo, piece.lo);
      const hi = i === pieces.length - 1 ? part.hi : Math.min(part.hi, piece.hi);
      return hi > lo ? [{ ...part, member: piece.member, lo, hi,
        labelSource: part.printedOffset === undefined ? undefined : stroke.member.segment }] : [];
    }));
  };
  return () => {
    for (const resolve of resolveLabels) resolve();
    return aligned.size ? whole.flatMap(locate) : projected;
  };
}

function mergeSpans(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const [lo, hi] of spans.sort((a, b) => a[0] - b[0])) {
    const previous = merged.at(-1);
    if (previous && lo <= previous[1] + INK_TOLERANCE) previous[1] = Math.max(previous[1], hi);
    else merged.push([lo, hi]);
  }
  return merged;
}

/** Identical pens need a common mitred joint, or a take-off ending on an already established axis
 * of the same cross-section. Five straight lines merely printed next to one another prove neither. */
export function resolveMonochromeBands(bands: readonly MonochromeBand[]) {
  if (!bands.some(band => band.elbows.length)) return;
  const index = new SegmentIndex(bands.map(band => band.axis), 1000);
  const established = new Set<number>();
  const neighbours = bands.map(() => new Set<number>());
  const sameCuts = (a: Point[], b: Point[]) => a.every(tip => b.some(end => Math.hypot(tip.x - end.x, tip.y - end.y) <= INK_TOLERANCE));
  bands.forEach((band, id) => {
    for (const tips of band.ends) {
      const point = tips[0];
      for (const otherId of index.near(point, INK_TOLERANCE)) {
        const other = bands[otherId];
        if (otherId === id || band.pen !== other.pen || Math.abs(band.bore - other.bore) >= INK_TOLERANCE
          || Math.abs(band.jacket - other.jacket) >= INK_TOLERANCE || distanceToSegment(point, other.axis) > INK_TOLERANCE) continue;
        const cross = orientationGap(orientation(band.axis), orientation(other.axis)) >= 0.05;
        const joint = other.ends.find(end => sameCuts(tips, end));
        if (cross && joint && band.elbows.includes(tips) && other.elbows.includes(joint)) {
          established.add(id);
          established.add(otherId);
        }
        // A straight join continues all five rails, or a take-off ends inside an attested crossing pipe.
        if (joint || (cross && other.ends.every(end => Math.hypot(point.x - end[0].x, point.y - end[0].y) > INK_TOLERANCE))) {
          neighbours[otherId].add(id);
        }
      }
    }
  });
  // Set traversal also visits the newly reached sections, independently of PDF path order.
  for (const id of established) {
    bands[id].accept();
    for (const next of neighbours[id]) established.add(next);
  }
}
