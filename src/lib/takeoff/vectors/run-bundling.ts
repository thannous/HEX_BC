import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import {
  SegmentIndex,
  circularOrder,
  distanceToSegment,
  orientation,
  orientationGap,
  segmentLength,
  type Point,
  type Segment,
} from "@/lib/takeoff/vectors/geometry";
import { PARENT_NETWORK } from "@/lib/takeoff/vectors/legend";
import { ANGLE_SPAN, ANGLE_STEP, BAND_GAP_PT, BAND_MAX_PT, RUN_GAP_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import { locateInsulatedStrokes, resolveMonochromeBands, type IndependentRails, type MonochromeBand, type ProjectedStroke as Projected } from "@/lib/takeoff/vectors/pipe-insulation";
import { outlineBandClusters } from "@/lib/takeoff/vectors/pipe-outlines";
import { tubeWidth, widthSections, type BoreHints } from "@/lib/takeoff/vectors/pipe-profile";
import { clipToRun, runSegment } from "@/lib/takeoff/vectors/pipe-strokes";
import type { PipeLabel } from "@/lib/takeoff/vectors/vocabulary";

export type RawSegment = { segment: Segment; network: NetworkCode | null; candidates: NetworkCode[]; style: number;
  /** The band of a filled closed outline this stroke is a side of (pipe-outlines.ts): its sides and the strokes between them are one band. */
  band?: number; straight?: number; retained?: true; clipped?: number;
  /** An edge of a filled surface as wide as a duct, to be checked (symbol-strokes.ts): neither one read on its axis (`band`) nor a duct's own. */
  surface?: true };

/** A stroke can run either way along the bundle. Keep only the cut at this station. */
export function clippedAt({ segment, clipped }: RawSegment, u: Point, station: number) {
  return !!clipped && (((clipped & 1) !== 0 && Math.abs(segment.x0 * u.x + segment.y0 * u.y - station) < 1e-4)
    || ((clipped & 2) !== 0 && Math.abs(segment.x1 * u.x + segment.y1 * u.y - station) < 1e-4));
}

/** A size as a label of the page writes it. */
export type PrintedSize = Pick<PipeLabel, "notation"> & { dn: number };

export type Run = {
  a: number; b: number; offset: number; width: number; u: Point; n: Point; network: NetworkCode | null; candidates: NetworkCode[];
  /** Ends, along u, of the strokes the run is made of: where its sections may change DN. */
  breaks: number[];
  /** Successive blanks of a proven dash series, along u, and the gaps the line writes its name in (`named`). */
  dashGaps?: { lo: number; hi: number; named?: true }[];
  /** Present when paired outlines change width along this pipe; null inside the intervening fitting. */
  profileWidth?: number | null;
  /** The original, bounded rails on which a leader can land after they collapse onto this axis. */
  labelRails?: (RawSegment & { source?: Segment })[];
  /** Bores met by each explicit size on this axis, shared by its split pieces. */
  labelledWidths?: BoreHints;
  /** A pipe drawn by its two edges (pipe-edges.ts): the size its width proves, null where only the drawing tells the edges. */
  drawnSize?: PrintedSize | null;
  /** The second of two lines a printed size apart: a pipe, or the other edge of the first one, nothing says (side-by-side.ts). */
  second?: true;
  /** Drawn by nothing but the grey of the sheet's background (background-runs.ts). */
  background?: true;
  /** Exact ink styles (including layer, width and dash) of the strokes forming the band. */
  styles: number[];
  /** Printed strokes supporting this band, before its label or bore cuts. */
  printed: RawSegment[];
};

/**
 * Bands of one angle class, found locally: two strokes belong together when
 * they are within BAND_GAP_PT across and overlap (or touch within RUN_GAP_PT)
 * along; a group wider than BAND_MAX_PT (pipes side by side) is then split by
 * offset within itself only. An unrelated parallel stroke elsewhere on the
 * sheet never moves where a band starts. A filled outline's band is first taken
 * apart (pipe-outlines.ts): its sides and the strokes lying between them, at any
 * distance from a side, are one cluster, with the strokes alongside it as any
 * band takes them (within BAND_GAP_PT of a side, the whole within BAND_MAX_PT);
 * an outline within another and meeting it along is the same band, two outlines
 * whose widths only partly overlap are two. An outline holding two pipes (a
 * sleeve) is no band: its edges are clustered as any strokes. An air duct's band
 * (BandTolerance) is as wide as the widest duct its page prints, in both; two of
 * its strokes further apart across than a pipe's BAND_GAP_PT pair only when they
 * overlap along (beyond RUN_GAP_PT), so that a joint of a main ending where a
 * branch's edge starts never becomes that edge's pair.
 */
function localClusters(projected: readonly Projected[], band: BandTolerance): Projected[][] {
  const { bands, rest } = outlineBandClusters(projected, band);
  const parent = rest.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  const bins = new Map<number, number[]>();
  rest.forEach((entry, index) => {
    const key = Math.floor(entry.offset / band.gap);
    const list = bins.get(key);
    if (list) list.push(index);
    else bins.set(key, [index]);
  });
  for (const [key, list] of bins) {
    const pool = [...list, ...(bins.get(key + 1) ?? [])].sort((left, right) => rest[left].lo - rest[right].lo);
    let active: number[] = [];
    for (const index of pool) {
      const entry = rest[index];
      active = active.filter((other) => rest[other].hi + RUN_GAP_PT >= entry.lo);
      for (const other of active) {
        const across = Math.abs(rest[other].offset - entry.offset);
        if (across > band.gap) continue;
        if (band !== PIPE_BAND && across > BAND_GAP_PT && Math.min(rest[other].hi, entry.hi) - entry.lo <= RUN_GAP_PT) continue;
        parent[find(index)] = find(other);
      }
      active.push(index);
    }
  }
  const components = new Map<number, Projected[]>();
  rest.forEach((entry, index) => {
    const root = find(index);
    const list = components.get(root);
    if (list) list.push(entry);
    else components.set(root, [entry]);
  });
  const clusters: Projected[][] = [...bands];
  for (const component of components.values()) {
    const byOffset = [...component].sort((left, right) => left.offset - right.offset);
    let start = 0;
    while (start < byOffset.length) {
      let end = start + 1;
      while (end < byOffset.length && byOffset[end].offset - byOffset[end - 1].offset <= band.gap
        && byOffset[end].offset - byOffset[start].offset <= band.width) end += 1;
      clusters.push(byOffset.slice(start, end));
      start = end;
    }
  }
  return clusters;
}

/**
 * How far apart across two strokes of one band may lie (gap) and how wide a band may be (width): a pipe's
 * (PIPE_BAND), or an air duct's (measure.ts ductBand), whose two edges stand a whole section apart.
 */
export type BandTolerance = { gap: number; width: number };
export const PIPE_BAND: BandTolerance = { gap: BAND_GAP_PT, width: BAND_MAX_PT };

export function bundle(raw: readonly RawSegment[], independentlyMarked?: IndependentRails,
  scopeReview?: Set<NetworkCode>, band: BandTolerance = PIPE_BAND): Run[] {
  const items = circularOrder(raw.map((entry) => ({ ...entry, theta: orientation(entry.segment) })));
  const runs: Run[] = [];
  const monochrome: MonochromeBand[] = [];
  const directions: { u: Point; n: Point; strokes: () => readonly Projected[] }[] = [];
  let start = 0;
  while (start < items.length) {
    let end = start + 1;
    while (end < items.length && items[end].theta - items[end - 1].theta <= ANGLE_STEP && items[end].theta - items[start].theta <= ANGLE_SPAN) end += 1;
    const members = items.slice(start, end);
    let weight = 0, sx = 0, sy = 0;
    for (const member of members) {
      const length = segmentLength(member.segment);
      // Average the doubled angle so that orientations near 0 and π agree.
      sx += length * Math.cos(2 * member.theta);
      sy += length * Math.sin(2 * member.theta);
      weight += length;
    }
    const theta = weight > 0 ? Math.atan2(sy, sx) / 2 : members[0].theta;
    const u = { x: Math.cos(theta), y: Math.sin(theta) }, n = { x: -Math.sin(theta), y: Math.cos(theta) };
    const projected: Projected[] = members.map((member) => {
      const { x0, y0, x1, y1 } = member.segment;
      const a = x0 * u.x + y0 * u.y, b = x1 * u.x + y1 * u.y;
      return { lo: Math.min(a, b), hi: Math.max(a, b), offset: ((x0 + x1) / 2) * n.x + ((y0 + y1) / 2) * n.y, member };
    });
    directions.push({ u, n, strokes: locateInsulatedStrokes(projected, u, monochrome, independentlyMarked, scopeReview) });
    start = end;
  }
  resolveMonochromeBands(monochrome);
  for (const { u, n, strokes } of directions) {
    const located = strokes();
    for (const local of localClusters(scopeReview ? located.filter(stroke => !stroke.member.retained) : located, band)) {
      const cluster = [...local].sort((left, right) => left.lo - right.lo);
      type Bundle = Omit<Run, "printed"> & { cutEnd: boolean; weight: number; lowOffset: number; highOffset: number; strokes: Projected[] };
      let current: Bundle | null = null;
      const pending: Bundle[] = [];
      for (const entry of cluster) {
        const length = entry.hi - entry.lo;
        // The small export tolerance is for adjacent strokes, never for a gap
        // made by the edge of a visible window.
        if (current !== null && entry.lo <= current.b + (current.cutEnd || clippedAt(entry.member, u, entry.lo) ? 1e-6 : RUN_GAP_PT)) {
          if (entry.hi >= current.b) {
            current.cutEnd = (entry.hi === current.b && current.cutEnd) || clippedAt(entry.member, u, entry.hi);
          }
          current.b = Math.max(current.b, entry.hi);
          current.offset += entry.offset * length;
          current.weight += length;
          current.lowOffset = Math.min(current.lowOffset, entry.printedOffset ?? entry.offset);
          current.highOffset = Math.max(current.highOffset, entry.printedOffset ?? entry.offset);
          current.breaks.push(entry.lo, entry.hi);
          current.strokes.push(entry);
          if (!current.styles.includes(entry.member.style)) current.styles.push(entry.member.style);
          for (const candidate of entry.member.candidates) if (!current.candidates.includes(candidate)) current.candidates.push(candidate);
          continue;
        }
        current = { cutEnd: clippedAt(entry.member, u, entry.hi), a: entry.lo, b: entry.hi, offset: entry.offset * length, weight: length, width: 0, u, n,
          lowOffset: entry.printedOffset ?? entry.offset, highOffset: entry.printedOffset ?? entry.offset, network: entry.member.network, candidates: [...entry.member.candidates],
          breaks: [entry.lo, entry.hi], styles: [entry.member.style], strokes: [entry] };
        pending.push(current);
      }
      for (const run of pending) {
        const bundled: Run = { a: run.a, b: run.b, offset: run.weight > 0 ? run.offset / run.weight : run.lowOffset, width: tubeWidth(run.strokes) ?? run.highOffset - run.lowOffset,
          u: run.u, n: run.n, network: run.network, candidates: run.candidates, styles: run.styles, printed: run.strokes.map(stroke => stroke.member), breaks: run.breaks.filter((value) => value > run.a && value < run.b) };
        const railInk = run.strokes.flatMap(stroke => stroke.printedOffset === undefined ? []
          : clipToRun(stroke.member, { a: stroke.lo, b: stroke.hi, u }).map(ink =>
            ink === stroke.member && !stroke.labelSource ? ink : { ...ink, source: stroke.labelSource ?? stroke.member.segment }));
        if (railInk.length) bundled.labelRails = railInk;
        const sections = widthSections(run.strokes, bundled.offset, run.a, run.b);
        if (sections.length === 0) {
          runs.push(bundled);
          continue;
        }
        const labelledWidths = new Map<string, Set<number>>();
        for (const section of sections) runs.push({ ...bundled, ...section, labelledWidths, width: section.profileWidth ?? bundled.width,
          breaks: bundled.breaks.filter((value) => value > section.a && value < section.b) });
      }
    }
  }
  return runs;
}

/**
 * Short runs lying across a longer run of their bundle (caps, fittings). In a duct's bundle (`duct`, its band), a joint
 * spans the duct within its width, a flange overhanging its edges by a quarter of it at most: a duct crossing it from
 * beyond both its edges stays. `wide`: the bands of the lines filled at their width (wideLineBands), whose caps are out
 * already: what comes out of their ink is a pipe, such as the last dash of one that enters a radiator.
 */
export function dropCapsAndFittings(runs: Run[], duct?: Pick<BandTolerance, "width">, wide?: Pick<ReadonlyMap<number, unknown>, "has">): Run[] {
  const bandWidth = duct?.width ?? BAND_MAX_PT;
  const segments = runs.map(runSegment);
  const width = segments.reduce((max, segment) => Math.max(max, segment.x0, segment.x1), 1);
  const index = new SegmentIndex(segments, width);
  return runs.filter((run, id) => {
    const length = run.b - run.a;
    if (length > 2 * bandWidth) return true;
    const segment = segments[id];
    const mid = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
    return !index.near(mid, bandWidth).some((other) => {
      if (other === id) return false;
      const host = runs[other];
      if (host.b - host.a <= length) return false;
      if (orientationGap(orientation(segments[other]), orientation(segment)) < Math.PI / 6) return false;
      if (distanceToSegment(mid, segments[other]) > host.width / 2 + 1) return false;
      const inked = !duct && !!wide && host.printed.some(({ band }) => band !== undefined && wide.has(band));
      if (!duct && !inked) return true;
      const reach = host.width / 2 + (inked ? 1 : RUN_GAP_PT + 0.25 * host.width);
      const fromAxis = (x: number, y: number) => Math.abs(x * host.n.x + y * host.n.y - host.offset);
      return fromAxis(segment.x0, segment.y0) <= reach && fromAxis(segment.x1, segment.y1) <= reach;
    });
  });
}

/**
 * One pipe whose strokes fall in a parent network and one of its members (the outlines read as HW-S by its labels,
 * the tint as HW by the legend) is measured once, as the member. The part of a parent's run along a member's run,
 * parallel (within ANGLE_SPAN), its axis at both ends of their overlap within the larger of half the member's band
 * width and RUN_GAP_PT of the member's axis, is dropped from the parent's run; the pieces left longer than RUN_GAP_PT
 * stay the parent's. Members, other networks and shared colours are kept whole.
 */
export function dropParentDoubles(runs: readonly Run[], width: number): Run[] {
  const parents = new Set<NetworkCode>(Object.values(PARENT_NETWORK));
  const segments = runs.map(runSegment);
  const index = new SegmentIndex(segments, width);
  return runs.flatMap((run, id) => {
    if (run.network === null || !parents.has(run.network)) return [run];
    const theta = orientation(segments[id]);
    const covered: Array<[number, number]> = [];
    const seen = new Set<number>([id]);
    for (let t = run.a; ; t = Math.min(run.b, t + index.cell)) {
      const point = { x: t * run.u.x + run.offset * run.n.x, y: t * run.u.y + run.offset * run.n.y };
      for (const other of index.near(point, index.cell)) {
        if (seen.has(other)) continue;
        seen.add(other);
        const member = runs[other];
        if (member.network === null || PARENT_NETWORK[member.network] !== run.network) continue;
        const segment = segments[other];
        if (orientationGap(orientation(segment), theta) > ANGLE_SPAN) continue;
        const t0 = segment.x0 * run.u.x + segment.y0 * run.u.y, t1 = segment.x1 * run.u.x + segment.y1 * run.u.y;
        const lo = Math.max(run.a, Math.min(t0, t1)), hi = Math.min(run.b, Math.max(t0, t1));
        if (hi <= lo) continue;
        const across = (along: number) => {
          const f = (along - t0) / (t1 - t0);
          return Math.abs((segment.x0 + f * (segment.x1 - segment.x0)) * run.n.x + (segment.y0 + f * (segment.y1 - segment.y0)) * run.n.y - run.offset);
        };
        const reach = Math.max(member.width / 2, RUN_GAP_PT);
        if (across(lo) <= reach && across(hi) <= reach) covered.push([lo, hi]);
      }
      if (t >= run.b) break;
    }
    if (covered.length === 0) return [run];
    const pieces: Run[] = [];
    const keep = (a: number, b: number) => {
      if (b - a > RUN_GAP_PT) pieces.push({ ...run, a, b, breaks: run.breaks.filter((value) => value > a && value < b) });
    };
    let cursor = run.a;
    for (const [lo, hi] of covered.sort((left, right) => left[0] - right[0])) {
      if (lo > cursor) keep(cursor, lo);
      cursor = Math.max(cursor, hi);
    }
    keep(cursor, run.b);
    return pieces;
  });
}
