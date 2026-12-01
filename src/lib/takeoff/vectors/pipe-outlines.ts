import { orientation, orientationGap, segmentLength, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";

// A pipe drawn as a closed outline (TI-751): the drawing tool exports the band as a polygon, filled, then stroked
// along its edge. The fill is not a stroke, so nothing lies between the two long edges: further apart than two
// strokes of one band may be, they read as two pipes, and the short edges closing the outline as more pipe.
// Only a closed stroke drawn over its own fill (the extraction's `filled`) is such an outline: a narrow loop of
// single-line pipe drawn as one closed stroke has the same shape, without the fill, and keeps its strokes.
// Two edges of a filled outline that face each other across its inside, parallel, no further apart than a band
// is wide and alongside each other for twice that distance at least, are the two sides of one band. Where both
// stop within their distance of each other (a square end, or a mitred corner up to a right angle) the band ends
// halfway between the two, which is where its axis ends or turns. The edges closing the outline then lie across
// the end of a band, where the measure drops a run as short as a cap (dropCapsAndFittings).
// Edges facing each other across the outside of the outline (the two legs of a band that turns back on itself),
// or with another edge of the outline between them (the outer edges of those two legs), are two pipes, and an
// outline wider than a band, or shorter than twice its width, keeps its strokes.
// The measure then takes a band's sides together with the strokes of its network lying between them, alongside
// them (its axis, its core): one pipe (outlineBandClusters). Strokes between them in two groups or more, further
// apart than two strokes of one band, are pipes in a sleeve: the outline is no band, its edges are strokes again.
// Limits: the turnaround edges of a band folded back on itself are measured as pipe, and a corner sharper than a
// right angle is not cut, its outer edges running past the axis's turn.

/** An edge of a closed outline that is a side of the band `band`, re-cut to where the band's axis ends or turns. */
export type OutlineSide = { band: number; segment: Segment };

/**
 * Outlines of more edges are left to their strokes: pairing compares the edges within the angle limit of each other,
 * then every edge for one lying between a pair, so its cost grows with the cube of the edges at worst. 400 holds a
 * branched pipe outline whose bends are flattened (the extraction cuts a curve into 16 chords at most: about ten
 * bends, an inner and an outer curve each, and their straight edges); a hatch or a contour of more vertices is
 * no pipe outline.
 */
const MAX_OUTLINE_EDGES = 400;
/** Two sides nearer than this lie on each other: one stroke drawn out and back, banded as any two strokes are. */
const MIN_BAND_PT = 0.05;

type Edge = { id: number; segment: Segment; length: number; theta: number; ux: number; uy: number;
  box: { x0: number; y0: number; x1: number; y1: number } };

/** Whether `edge` passes between the two ends of `way`: it reaches or crosses the line of `way`, strictly between its ends. */
function crosses(way: Segment, edge: Segment) {
  const hand = (line: Segment, x: number, y: number) => (line.x1 - line.x0) * (y - line.y0) - (line.y1 - line.y0) * (x - line.x0);
  return hand(way, edge.x0, edge.y0) * hand(way, edge.x1, edge.y1) <= 0 && hand(edge, way.x0, way.y0) * hand(edge, way.x1, way.y1) < 0;
}

/** For each edge, the edges after it (by index, ascending) whose orientation lies within `angle` of its own. */
function parallelPairs(edges: readonly Edge[], angle: number): number[][] {
  const sorted = edges.map((edge, index) => ({ theta: edge.theta, index })).sort((left, right) => left.theta - right.theta);
  const thetas = sorted.map((entry) => entry.theta);
  /** First position in `sorted` whose orientation is at least `value`. */
  const lowerBound = (value: number) => {
    let low = 0, high = thetas.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (thetas[middle] < value) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return edges.map((edge, index) => {
    const found: number[] = [];
    // Orientations lie in [0, π): those near 0 and near π are parallel too.
    for (const shift of [-Math.PI, 0, Math.PI]) {
      for (let at = lowerBound(edge.theta + shift - angle); at < sorted.length && thetas[at] <= edge.theta + shift + angle; at += 1) {
        const other = sorted[at].index;
        if (other > index && orientationGap(edge.theta, edges[other].theta) <= angle && !found.includes(other)) found.push(other);
      }
    }
    return found.sort((left, right) => left - right);
  });
}

/**
 * The sides of the bands drawn as filled closed outlines, by segment of the page model. `measured` holds the
 * segments the measure reads; `limits.width` is the widest band, `limits.angle` the angle under which two sides
 * are parallel.
 */
export function closedOutlineBands(model: PageModel, measured: ReadonlySet<number>, limits: { angle: number; width: number }) {
  const sides = new Map<number, OutlineSide>();
  model.extraction.paths.forEach((path, pathId) => {
    const first = model.pathSegment[pathId];
    if (!path.filled || first < 0 || path.count < 5 || path.count - 1 > MAX_OUTLINE_EDGES) return;
    const edges: Edge[] = [];
    let twiceArea = 0;
    for (let offset = 0; offset < path.count - 1; offset += 1) {
      const segment = model.segments[first + offset];
      twiceArea += segment.x0 * segment.y1 - segment.x1 * segment.y0;
      const length = segmentLength(segment);
      if (length > 1e-6) edges.push({ id: first + offset, segment, length, theta: orientation(segment),
        ux: (segment.x1 - segment.x0) / length, uy: (segment.y1 - segment.y0) / length,
        box: { x0: Math.min(segment.x0, segment.x1), y0: Math.min(segment.y0, segment.y1), x1: Math.max(segment.x0, segment.x1), y1: Math.max(segment.y0, segment.y1) } });
    }
    if (edges.length < 4 || Math.abs(twiceArea) < 1e-6 || !edges.every((edge) => measured.has(edge.id))) return;
    // The inside of the outline is on one hand of every edge, whichever way the ring was drawn.
    const inward = twiceArea > 0 ? 1 : -1;
    const side = edges.map((_, index) => index);
    const find = (index: number): number => (side[index] === index ? index : (side[index] = find(side[index])));
    const isSide = edges.map(() => false);
    /** New along-position of each end (start, end) of each side, on its own line; null: as drawn. */
    const cuts = edges.map(() => [null, null] as [number | null, number | null]);
    const pairs = parallelPairs(edges, limits.angle);
    for (let i = 0; i < edges.length; i += 1) {
      const a = edges[i];
      for (const j of pairs[i]) {
        const b = edges[j];
        // Facing sides run opposite ways around the ring.
        if (a.ux * b.ux + a.uy * b.uy >= 0) continue;
        // b in a's frame: along a from its start, and across a towards the inside of the outline.
        const along = (x: number, y: number) => (x - a.segment.x0) * a.ux + (y - a.segment.y0) * a.uy;
        const across = (x: number, y: number) => inward * ((y - a.segment.y0) * a.ux - (x - a.segment.x0) * a.uy);
        const bEnd = along(b.segment.x0, b.segment.y0), bStart = along(b.segment.x1, b.segment.y1);
        const low = Math.max(0, bStart), high = Math.min(a.length, bEnd);
        if (high <= low) continue;
        const middle = (low + high) / 2, ratio = (middle - bEnd) / (bStart - bEnd);
        const facing = { x0: a.segment.x0 + middle * a.ux, y0: a.segment.y0 + middle * a.uy,
          x1: b.segment.x0 + ratio * (b.segment.x1 - b.segment.x0), y1: b.segment.y0 + ratio * (b.segment.y1 - b.segment.y0) };
        const gap = across(facing.x1, facing.y1);
        if (gap < MIN_BAND_PT || gap > limits.width || high - low < 2 * gap) continue;
        // Another edge of the outline between the two puts its outside between them: the outer edges of two legs.
        const x0 = Math.min(facing.x0, facing.x1), x1 = Math.max(facing.x0, facing.x1);
        const y0 = Math.min(facing.y0, facing.y1), y1 = Math.max(facing.y0, facing.y1);
        if (edges.some((edge, k) => k !== i && k !== j && edge.box.x1 >= x0 && edge.box.x0 <= x1 && edge.box.y1 >= y0 && edge.box.y0 <= y1
          && crosses(facing, edge.segment))) continue;
        side[find(i)] = find(j);
        isSide[i] = isSide[j] = true;
        const reach = 1.05 * gap + 0.1;
        // a's start faces b's end, and a's end b's start. Each end is cut once, by the first side it ends against.
        if (Math.abs(bStart) <= reach && cuts[i][0] === null && cuts[j][1] === null) {
          cuts[i][0] = bStart / 2;
          cuts[j][1] = (bEnd - bStart / 2) * (b.length / (bEnd - bStart));
        }
        if (Math.abs(bEnd - a.length) <= reach && cuts[i][1] === null && cuts[j][0] === null) {
          const turn = (a.length + bEnd) / 2;
          cuts[i][1] = turn;
          cuts[j][0] = (bEnd - turn) * (b.length / (bEnd - bStart));
        }
      }
    }
    edges.forEach((edge, index) => {
      if (!isSide[index]) return;
      const [start, end] = [cuts[index][0] ?? 0, cuts[index][1] ?? edge.length];
      const { x0, y0 } = edge.segment;
      sides.set(edge.id, { band: edges[find(index)].id, segment: start === 0 && end === edge.length ? edge.segment
        : { x0: x0 + start * edge.ux, y0: y0 + start * edge.uy, x1: x0 + end * edge.ux, y1: y0 + end * edge.uy } });
    });
  });
  return sides;
}

/** A stroke of one angle class projected on its direction: `lo` to `hi` along, at `offset` across. */
type Projected = { lo: number; hi: number; offset: number; member: { band?: number } };

/**
 * The bands of one angle class drawn as outlines, each one cluster: the sides of the band and the strokes lying
 * between them (to MIN_BAND_PT of a side) that overlap them along. A band whose strictly inner strokes fall in two
 * groups or more across, further apart than `gap`, holds pipes (a sleeve): it is no band, and its sides stay in
 * `rest` with every stroke no band holds, in their order, for the measure's ordinary clusters. Two bands are
 * never one, whatever their widths share; a stroke held by two goes to the first.
 */
export function outlineBandClusters<T extends Projected>(projected: readonly T[], gap: number): { bands: T[][]; rest: T[] } {
  type Extent = { low: number; high: number; from: number; to: number; sides: T[]; held: T[] };
  const extents = new Map<number, Extent>();
  for (const entry of projected) {
    const { band } = entry.member;
    if (band === undefined) continue;
    const known = extents.get(band);
    if (!known) {
      extents.set(band, { low: entry.offset, high: entry.offset, from: entry.lo, to: entry.hi, sides: [entry], held: [] });
      continue;
    }
    known.low = Math.min(known.low, entry.offset);
    known.high = Math.max(known.high, entry.offset);
    known.from = Math.min(known.from, entry.lo);
    known.to = Math.max(known.to, entry.hi);
    known.sides.push(entry);
  }
  if (extents.size === 0) return { bands: [], rest: [...projected] };
  const free = projected.filter((entry) => entry.member.band === undefined).sort((left, right) => left.offset - right.offset);
  const bands: T[][] = [];
  const taken = new Set<T>();
  for (const extent of extents.values()) {
    let first = 0, past = free.length;
    while (first < past) {
      const middle = (first + past) >> 1;
      if (free[middle].offset < extent.low - MIN_BAND_PT) first = middle + 1;
      else past = middle;
    }
    const inner: number[] = [];
    for (let at = first; at < free.length && free[at].offset <= extent.high + MIN_BAND_PT; at += 1) {
      const entry = free[at];
      if (entry.hi <= extent.from || entry.lo >= extent.to) continue;
      extent.held.push(entry);
      if (entry.offset > extent.low + MIN_BAND_PT && entry.offset < extent.high - MIN_BAND_PT) inner.push(entry.offset);
    }
    // Inner offsets come sorted: two of them further apart than `gap` are two pipes inside the outline.
    if (inner.some((offset, index) => index > 0 && offset - inner[index - 1] > gap)) continue;
    const cluster = [...extent.sides, ...extent.held.filter((entry) => !taken.has(entry))];
    for (const entry of cluster) taken.add(entry);
    bands.push(cluster);
  }
  return { bands, rest: projected.filter((entry) => !taken.has(entry)) };
}
