import { distanceToSegment, orientation, orientationGap, SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { RawSegment } from "@/lib/takeoff/vectors/measure";

export type ProjectedStroke = { lo: number; hi: number; offset: number; member: RawSegment; printedOffset?: number; jacket?: true };
type Span = [number, number];
export type MonochromeBand = { axis: Segment; pen: number; bore: number; jacket: number; elbows: Point[][]; accept: () => void };
type Pair = { low: ProjectedStroke; high: ProjectedStroke; radius: number; axis: number; from: number; to: number; jacket?: true };

// In physical points on the PDF. Width alone never establishes that two strokes belong to one pipe.
const MAX_RADIUS = 12;
const INK_TOLERANCE = 0.18;

/** Match two pairs of rails around a separately printed axis. Each pair uses one pen and has matching
 * ends (including a mitred elbow). A single pair, a parallel neighbour, and a crossing give no match.
 * The station of a centre dash is enough to identify a longer, continuous pair of tube walls. */
export function locateInsulatedStrokes(projected: readonly ProjectedStroke[], direction: Point, monochrome: MonochromeBand[],
  independentlyMarked?: (strokes: readonly RawSegment[]) => boolean): () => readonly ProjectedStroke[] {
  const eligible = projected.filter(stroke => stroke.member.band === undefined && stroke.member.network !== null && stroke.hi - stroke.lo >= 1);
  if (eligible.length < 5) return () => projected;
  const byStart = [...eligible].sort((a, b) => a.lo - b.lo);
  const byEnd = [...eligible].sort((a, b) => a.hi - b.hi);
  const byCentre = eligible.sort((a, b) => (a.lo + a.hi) - (b.lo + b.hi));
  const rows = new Map<number, Set<ProjectedStroke>>();
  const aligned = new Map<ProjectedStroke, (Pair & { spans: Span[] })[]>();
  const protectedStrokes = new Set<ProjectedStroke>();
  const save = (pair: Pair, span: Span) => {
    for (const stroke of [pair.low, pair.high]) {
      const matches = aligned.get(stroke) ?? [];
      const old = matches.find(old => old.low === pair.low && old.high === pair.high);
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
    const pairs: Pair[] = [];
    for (let i = 0; i < 2; i++) {
      const low = left.find(stroke => centre.offset - stroke.offset > (pairs.at(-1)?.radius ?? 0) + INK_TOLERANCE);
      const high = right.find(stroke => stroke.offset - centre.offset > (pairs.at(-1)?.radius ?? 0) + INK_TOLERANCE);
      if (!low || !high || low.member.style !== high.member.style) break;
      const radius = (high.offset - low.offset) / 2, axis = (high.offset + low.offset) / 2;
      const from = (low.lo + high.lo) / 2, to = (low.hi + high.hi) / 2;
      if (Math.abs(axis - centre.offset) > Math.min(INK_TOLERANCE, radius / 5)
        || Math.abs(low.lo - high.lo) > 8 * radius + INK_TOLERANCE
        || Math.abs(low.hi - high.hi) > 8 * radius + INK_TOLERANCE || to - from < 3 * radius) break;
      pairs.push({ low, high, radius, axis, from, to });
    }
    if (pairs.length !== 2) continue;
    const [walls, jacket] = pairs;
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
    if (independentlyMarked?.(motif.map(stroke => stroke.member))) {
      for (const stroke of motif) protectedStrokes.add(stroke);
      continue;
    }
    const common: Span = [Math.max(walls.from, jacket.from), Math.min(walls.to, jacket.to)];
    if (common[1] <= common[0]) continue;
    const accept = () => {
      save(walls, common);
      save({ ...jacket, jacket: true }, common);
      // The two boundaries can be printed twice where two jackets touch.
      for (const side of ["low", "high"] as const) {
        const edge = jacket[side];
        for (const copy of nearby) {
          if (copy !== edge && copy.member.style === edge.member.style && Math.abs(copy.offset - edge.offset) < 0.05
            && Math.abs(copy.lo - edge.lo) < 0.05 && Math.abs(copy.hi - edge.hi) < 0.05) save({ ...jacket, [side]: copy, jacket: true }, common);
        }
      }
    };
    const samePen = centre.member.style === walls.low.member.style || centre.member.style === jacket.low.member.style;
    if (!samePen) { accept(); continue; }
    if (walls.low.member.style !== jacket.low.member.style || !sameStart || !sameEnd
      || Math.abs(centre.lo - walls.from) > INK_TOLERANCE || Math.abs(centre.hi - walls.to) > INK_TOLERANCE) continue;
    const elbows = (["lo", "hi"] as const).filter(side => {
      const inner = (walls.low[side] - walls.high[side]) / (2 * walls.radius);
      const outer = (jacket.low[side] - jacket.high[side]) / (2 * jacket.radius);
      return Math.abs(inner) > 0.3 && Math.abs(outer - inner) < 0.12;
    }).map(side => motif.map(({ member: { segment: { x0, y0, x1, y1 } } }) => {
      const forwards = (x1 - x0) * direction.x + (y1 - y0) * direction.y >= 0;
      return (side === "lo") === forwards ? { x: x0, y: y0 } : { x: x1, y: y1 };
    }));
    monochrome.push({ axis: centre.member.segment, pen: centre.member.style, bore: walls.radius, jacket: jacket.radius, elbows, accept });
  }
  return () => !aligned.size ? projected : projected.flatMap(stroke => {
    const pairs = aligned.get(stroke);
    if (!pairs || protectedStrokes.has(stroke)) return [stroke];
    const supported = pairs.filter(pair => !protectedStrokes.has(pair.low) && !protectedStrokes.has(pair.high));
    if (supported.length === 0) return [stroke];
    const axes = supported.filter((pair, i) => supported.slice(0, i).every(other => Math.abs(other.axis - pair.axis) > INK_TOLERANCE));
    // Coincident outer walls belong to the two neighbouring jackets. Other competing axes remain unresolved.
    if (axes.length > 1 && (!axes.every(pair => pair.jacket) || axes.length !== 2
      || (axes[0].axis - stroke.offset) * (axes[1].axis - stroke.offset) >= 0)) return [stroke];
    const projected: ProjectedStroke[] = [];
    const covered: Span[] = [];
    for (const pair of axes) {
      const spans = supported.filter(other => Math.abs(pair.axis - other.axis) <= INK_TOLERANCE).flatMap(other => other.spans);
      for (const [lo, hi] of mergeSpans(spans)) {
        projected.push({ ...stroke, offset: pair.axis, printedOffset: stroke.offset, jacket: pair.jacket, lo, hi });
        // A mitred end belongs to the centreline only when its matching pair reaches that end.
        covered.push([lo <= pair.from + INK_TOLERANCE ? stroke.lo : lo, hi >= pair.to - INK_TOLERANCE ? stroke.hi : hi]);
      }
    }
    let from = stroke.lo;
    for (const [lo, hi] of mergeSpans(covered)) {
      if (lo > from + INK_TOLERANCE) projected.push({ ...stroke, lo: from, hi: Math.min(lo, stroke.hi) });
      from = Math.max(from, hi);
    }
    if (from < stroke.hi - INK_TOLERANCE) projected.push({ ...stroke, lo: from });
    return projected;
  });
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
  if (!bands.length) return;
  const indexAll = new SegmentIndex(bands.map(band => band.axis), 1000);
  const sameSection = (band: MonochromeBand, other: MonochromeBand) => band.pen === other.pen
    && Math.abs(other.bore - band.bore) < INK_TOLERANCE && Math.abs(other.jacket - band.jacket) < INK_TOLERANCE;
  const known = bands.filter(band => band.elbows.some(tips => indexAll.near(tips[0], INK_TOLERANCE).some(id => {
    const other = bands[id];
    if (!sameSection(band, other) || orientationGap(orientation(band.axis), orientation(other.axis)) < 0.05) return false;
    return other.elbows.some(ends => tips.every(tip => ends.some(end => Math.hypot(tip.x - end.x, tip.y - end.y) <= INK_TOLERANCE)));
  })));
  if (!known.length) return;
  const established = new Set(known);
  for (const band of known) band.accept();
  const index = new SegmentIndex(known.map(band => band.axis), 1000);
  for (const band of bands) {
    if (established.has(band)) continue;
    const { x0, y0, x1, y1 } = band.axis;
    const connected = [{ x: x0, y: y0 }, { x: x1, y: y1 }].some(point => index.near(point, INK_TOLERANCE).some(id => {
      const other = known[id];
      return sameSection(band, other) && distanceToSegment(point, other.axis) <= INK_TOLERANCE;
    }));
    if (connected) band.accept();
  }
}
