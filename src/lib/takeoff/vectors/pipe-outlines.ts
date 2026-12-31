import { distance, orientation, orientationGap, segmentEntersBox, SegmentIndex, segmentLength, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";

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
// or with another edge of the outline anywhere between them along their overlap (the outer edges of those two legs,
// even where a branch joins them), are two pipes, and an outline wider than a band, or shorter than twice its
// width, keeps its strokes.
// The measure then takes a band's sides together with the strokes of its network lying between them, alongside
// them (its axis, its core), and those just outside its sides as any band takes them (a redrawn edge, a second
// outline line, a tint): one pipe (outlineBandClusters). A band whose width lies within another's and that
// overlaps or meets it along is the same pipe: an outline drawn twice, one whose sides are cut at different
// points, an insulation outline around its pipe, the two sections of a reducer. Two pipes between its sides
// (inner outlines apart, or strokes further apart than two strokes of one band) make the outline a sleeve: it is
// no band, its edges are strokes again.
// Limits: the turnaround edges of a band folded back on itself are measured as pipe, a corner sharper than a
// right angle is not cut, its outer edges running past the axis's turn, and a branch of a T or a cross drawn as
// one polygon stops at the edge of the bar, half a band width short of its axis.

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

const middleOf = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** The filled triangles of a page, each in the ink of its path, and their corners in order. `segment`: that of the first side. */
function filledTriangles({ extraction, pathSegment }: PageModel) {
  const { points } = extraction;
  return extraction.paths.flatMap((path, id) => {
    if (pathSegment[id] < 0 || !path.filled || !path.closed || path.count !== 4) return [];
    const ends = [0, 1, 2, 3].map((k) => `${points[2 * (path.start + k)]},${points[2 * (path.start + k) + 1]}`);
    if (ends[3] !== ends[0] || new Set(ends).size !== 3) return [];
    return [{ triangle: { ink: path.group, start: path.start, segment: pathSegment[id] }, ends }];
  });
}
type FilledTriangle = ReturnType<typeof filledTriangles>[number]["triangle"];

/** An edge that several filled triangles of one pen share: these triangles, and every segment that draws it. */
type SharedEdge = { triangles: ReadonlyArray<{ triangle: FilledTriangle; side: number }>; segments: readonly number[] };

/** The edges that filled triangles share, a triangle printed twice, known by its corners, counted once. */
export function sharedEdges(model: PageModel): readonly SharedEdge[] {
  let edges = sharedEdgesOf.get(model);
  if (!edges) sharedEdgesOf.set(model, edges = findSharedEdges(model));
  return edges;
}
/** Each step of the measure asks for them. The other edges, four times as many, are not kept. */
const sharedEdgesOf = new WeakMap<PageModel, readonly SharedEdge[]>();

function findSharedEdges(model: PageModel): SharedEdge[] {
  type Edge = { triangles: Map<string, SharedEdge["triangles"][number]>; segments: number[] };
  const edges = new Map<string, Edge>();
  for (const { triangle, ends } of filledTriangles(model)) {
    const corners = ends.slice(1).sort().join("|");
    for (let side = 0; side < 3; side += 1) {
      const key = `${triangle.ink}|${[ends[side], ends[side + 1]].sort().join("|")}`, edge: Edge = edges.get(key) ?? { triangles: new Map(), segments: [] };
      if (!edge.triangles.has(corners)) edge.triangles.set(corners, { triangle, side });
      edge.segments.push(triangle.segment + side);
      edges.set(key, edge);
    }
  }
  return [...edges.values()].flatMap(({ triangles, segments }) => (triangles.size > 1 ? [{ triangles: [...triangles.values()], segments }] : []));
}

/**
 * The seams of the shapes a drawing tool prints as filled triangles side by side: a wide line, or a « solid », is two
 * triangles sharing its diagonal, a disc a fan of them. An edge that two filled triangles of one pen share is inside the
 * shape: no side of a band, and no line. By segment of the page model.
 */
export function triangleSeams(model: PageModel): Set<number> {
  return new Set(sharedEdges(model).flatMap(({ segments }) => segments));
}

/** A wide line printed as two filled triangles: its axis, its width, the segments of its two sides and all of its segments. */
export type WideLine = { axis: Segment; width: number; sides: readonly [number, number]; segments: readonly number[] };

/** The steps of a printer's grid move a corner this far: a side may be as long as the diagonal of a long line. */
const GRID_PT = 0.3;
/** A dot of a dash-dot line lies this near the dash beside it, on its line, in its direction, and is as wide. */
const DOT_BLANK_PT = 10, DOT_LINE_PT = 0.5, DOT_ANGLE = (8 * Math.PI) / 180, DOT_WIDTH = 0.15;
/** The most dots between two dashes. */
const DOTS = 4;

/**
 * The wide lines printed as two filled triangles, piece by piece or dash by dash: the two triangles share the longest side
 * of both, their long sides face each other (those of a disc meet at its centre), and the shape is twice as long as wide at
 * least. The axis runs from the middle of one end to the middle of the other: a printer's grid tilts the sides of a short
 * dash, each its own way. A shorter shape is a dot of a dash-dot line, or the stub that ends a dashed one, when it
 * continues the line of a piece as wide.
 */
export function wideLines(model: PageModel, widest: number): readonly WideLine[] {
  const known = wideLinesOf.get(model) ?? new Map<number, readonly WideLine[]>(), lines = known.get(widest) ?? findWideLines(model, widest);
  wideLinesOf.set(model, known.set(widest, lines));
  return lines;
}
/** Each step of the measure asks for them. */
const wideLinesOf = new WeakMap<PageModel, Map<number, readonly WideLine[]>>();

function findWideLines(model: PageModel, widest: number): WideLine[] {
  type Side = { id: number; from: Point; to: Point };
  const { points } = model.extraction, found: Array<WideLine & { ink: number }> = [];
  let short: Array<{ ink: number; ways: WideLine[] }> = [];
  const corner = ({ start }: FilledTriangle, k: number): Point => ({ x: points[2 * (start + (k % 3))], y: points[2 * (start + (k % 3)) + 1] });
  const sideOf = (triangle: FilledTriangle, k: number): Side => ({ id: triangle.segment + (k % 3), from: corner(triangle, k), to: corner(triangle, k + 1) });
  const lengthOf = ({ from, to }: Side) => distance(from, to);
  const between = (one: Side, back: Side, segments: readonly number[]): WideLine | null => {
    const turned = (one.to.x - one.from.x) * (back.to.x - back.from.x) + (one.to.y - one.from.y) * (back.to.y - back.from.y) < 0;
    const other = turned ? { from: back.to, to: back.from } : back;
    const start = middleOf(one.from, other.from), end = middleOf(one.to, other.to);
    const ends = [distance(one.from, other.from), distance(one.to, other.to)], width = (ends[0] + ends[1]) / 2;
    if (width < MIN_BAND_PT || width > widest || Math.min(...ends) < width / 2) return null;
    return { axis: { x0: start.x, y0: start.y, x1: end.x, y1: end.y }, width, sides: [one.id, back.id], segments };
  };
  for (const { triangles: pair } of sharedEdges(model)) {
    if (pair.length !== 2) continue;
    const { ink } = pair[0].triangle;
    const [[a, b], [c, d]] = pair.map(({ triangle, side }) => [1, 2].map((step) => sideOf(triangle, side + step)).sort((one, other) => lengthOf(other) - lengthOf(one)));
    if (pair.some(({ triangle, side }, k) => lengthOf([a, c][k]) > lengthOf(sideOf(triangle, side)) + GRID_PT)) continue;
    const segments = pair.flatMap(({ triangle }) => [0, 1, 2].map((side) => triangle.segment + side));
    /** Whether a side of the second triangle faces one of the first, sharing no corner with it. */
    const faces = (one: Side, other: Side) => ![other.from, other.to].some((end) => distance(end, one.from) === 0 || distance(end, one.to) === 0);
    const line = faces(a, c) ? between(a, c, segments) : null;
    if (line && segmentLength(line.axis) >= 2 * line.width) found.push({ ...line, ink });
    else if (lengthOf(a) <= 2 * widest && lengthOf(c) <= 2 * widest) {
      // The sides of a square are as long as its ends.
      const ways = [a, b].flatMap((one) => [c, d].filter((other) => faces(one, other)).flatMap((other) => between(one, other, segments) ?? []));
      short.push({ ink, ways });
    }
  }
  for (let pass = 0, from = 0; pass < DOTS && short.length && from < found.length; pass += 1) {
    const near = found.slice(from), index = new SegmentIndex(near.map(({ axis }) => axis), Math.max(model.extraction.width, 1));
    from = found.length;
    short = short.filter(({ ink, ways }) => !ways.some((way) => {
      const { x0, y0, x1, y1 } = way.axis, middle = middleOf({ x: x0, y: y0 }, { x: x1, y: y1 }), length = segmentLength(way.axis);
      const line = index.near(middle, DOT_BLANK_PT + widest).map((id) => near[id]).find(({ axis, width, ink: pen }) => {
        const size = segmentLength(axis), ux = (axis.x1 - axis.x0) / size, uy = (axis.y1 - axis.y0) / size;
        const along = (middle.x - axis.x0) * ux + (middle.y - axis.y0) * uy, across = (middle.y - axis.y0) * ux - (middle.x - axis.x0) * uy;
        return pen === ink && Math.abs(width - way.width) <= DOT_WIDTH * width && Math.abs(across) <= DOT_LINE_PT && Math.max(-along, along - size) <= DOT_BLANK_PT + length / 2
          && Math.max(-along, along - size) > 0 && orientationGap(orientation(axis), orientation(way.axis)) <= DOT_ANGLE;
      });
      if (!line) return false;
      const { axis } = line, size = segmentLength(axis), dx = ((axis.x1 - axis.x0) / size) * (length / 2), dy = ((axis.y1 - axis.y0) / size) * (length / 2);
      found.push({ ...way, axis: { x0: middle.x - dx, y0: middle.y - dy, x1: middle.x + dx, y1: middle.y + dy }, ink });
      return true;
    }));
  }
  return found;
}

/**
 * The wide lines a pen draws, each as the band it is: its two sides, put parallel to its axis, by segment of the page
 * model, and `ends`, the segments that close it, which draw no pipe. Read as free strokes, two sides further apart than two
 * strokes of one band lie are two pipes, and each end a third. `measured` holds the segments the measure reads: a line one
 * side of which it does not read stays as drawn.
 */
export function wideLineBands(model: PageModel, measured: ReadonlySet<number>, widest: number) {
  const sides = new Map<number, OutlineSide>(), ends = new Set<number>();
  for (const { axis, width, sides: pair, segments } of measured.size ? wideLines(model, widest) : []) {
    const length = segmentLength(axis);
    if (!(length > 0) || !pair.every((id) => measured.has(id))) continue;
    const nx = (-(axis.y1 - axis.y0) / length) * (width / 2), ny = ((axis.x1 - axis.x0) / length) * (width / 2);
    pair.forEach((id, k) => {
      const [dx, dy] = k ? [-nx, -ny] : [nx, ny];
      sides.set(id, { band: pair[0], segment: { x0: axis.x0 + dx, y0: axis.y0 + dy, x1: axis.x1 + dx, y1: axis.y1 + dy } });
    });
    for (const id of segments) if (!pair.includes(id)) ends.add(id);
  }
  return { sides, ends };
}

/**
 * The sides of the bands drawn as filled closed outlines, by segment of the page model. `measured` holds the
 * segments the measure reads; `limits.width` is the widest band, `limits.angle` the angle under which two sides
 * are parallel.
 */
export function closedOutlineBands(model: PageModel, measured: ReadonlySet<number>, limits: { angle: number; width: number }) {
  const sides = new Map<number, OutlineSide>();
  if (!measured.size) return sides;
  const at = readStrokes(model);
  model.extraction.paths.forEach((path, pathId) => {
    const first = model.pathSegment[pathId];
    if (!path.filled || first < 0 || path.count < 5 || path.count - 1 > MAX_OUTLINE_EDGES) return;
    const edges: Edge[] = [];
    let twiceArea = 0;
    for (let offset = 0; offset < path.count - 1; offset += 1) {
      const segment = at(first + offset);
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
        // b's point at a given position along a.
        const onB = (at: number) => {
          const t = (at - bEnd) / (bStart - bEnd);
          return { x: b.segment.x0 + t * (b.segment.x1 - b.segment.x0), y: b.segment.y0 + t * (b.segment.y1 - b.segment.y0) };
        };
        const facing = onB((low + high) / 2);
        const gap = across(facing.x, facing.y);
        if (gap < MIN_BAND_PT || gap > limits.width || high - low < 2 * gap) continue;
        // Another edge of the outline anywhere between the two, along all their overlap, puts its outside between
        // them: the outer edges of two legs, side by side or joined by a branch. Strictly between: further than
        // MIN_BAND_PT from both and from both ends of the overlap, so that the caps, a branch leaving one side
        // and the next leg at a corner do not count.
        const bLow = onB(low), bHigh = onB(high);
        const strip = { x0: low + MIN_BAND_PT, y0: MIN_BAND_PT, x1: high - MIN_BAND_PT,
          y1: Math.min(across(bLow.x, bLow.y), across(bHigh.x, bHigh.y)) - MIN_BAND_PT };
        const corners = [a.segment.x0 + low * a.ux, a.segment.y0 + low * a.uy, a.segment.x0 + high * a.ux, a.segment.y0 + high * a.uy,
          bLow.x, bLow.y, bHigh.x, bHigh.y];
        const x0 = Math.min(corners[0], corners[2], corners[4], corners[6]), x1 = Math.max(corners[0], corners[2], corners[4], corners[6]);
        const y0 = Math.min(corners[1], corners[3], corners[5], corners[7]), y1 = Math.max(corners[1], corners[3], corners[5], corners[7]);
        if (edges.some((edge, k) => k !== i && k !== j && edge.box.x1 >= x0 && edge.box.x0 <= x1 && edge.box.y1 >= y0 && edge.box.y0 <= y1
          && segmentEntersBox(along(edge.segment.x0, edge.segment.y0), across(edge.segment.x0, edge.segment.y0),
            along(edge.segment.x1, edge.segment.y1), across(edge.segment.x1, edge.segment.y1), strip))) continue;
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
 * The bands of one angle class drawn as outlines, each one cluster. A band whose offsets across lie within
 * another's (to MIN_BAND_PT), and that overlaps or meets it along, is the same pipe: an outline drawn twice, the
 * pieces of one whose sides are cut at different points, an insulation outline around its pipe, the two sections
 * of a reducer. A band holding, strictly between its sides, two pipes or more is a sleeve: it is no band, and its
 * sides are free strokes again. Its pipes are the inner bands, apart unless one lies within the other, and the
 * free strokes inside, further than `limits.gap` from those bands and from each other.
 * Each band then takes the free strokes lying between its sides (to MIN_BAND_PT) that overlap it along, then, as
 * any band of strokes does, the free strokes alongside it: within `limits.gap` of a side or of a stroke it took,
 * the whole no wider than `limits.width`, unless another band lies between them or holds them. A stroke two
 * bands may take goes to the first. What no band takes stays in `rest`, in its order, for the measure's ordinary
 * clusters.
 */
export function outlineBandClusters<T extends Projected>(projected: readonly T[], limits: { gap: number; width: number }):
  { bands: T[][]; rest: T[] } {
  type Extent = { low: number; high: number; from: number; to: number; sides: T[] };
  const extents = new Map<number, Extent>();
  for (const entry of projected) {
    const { band } = entry.member;
    if (band === undefined) continue;
    const known = extents.get(band);
    if (!known) {
      extents.set(band, { low: entry.offset, high: entry.offset, from: entry.lo, to: entry.hi, sides: [entry] });
      continue;
    }
    known.low = Math.min(known.low, entry.offset);
    known.high = Math.max(known.high, entry.offset);
    known.from = Math.min(known.from, entry.lo);
    known.to = Math.max(known.to, entry.hi);
    known.sides.push(entry);
  }
  if (extents.size === 0) return { bands: [], rest: [...projected] };
  const { gap, width } = limits;
  /** Whether `inner`'s offsets lie within `outer`'s. */
  const within = (inner: Extent, outer: Extent) => inner.low >= outer.low - MIN_BAND_PT && inner.high <= outer.high + MIN_BAND_PT;
  /** Whether two extents overlap or meet along. */
  const meets = (left: Extent, right: Extent) => left.from <= right.to + MIN_BAND_PT && right.from <= left.to + MIN_BAND_PT;
  /** Whether a stroke overlaps an extent along. */
  const along = (entry: T, extent: Extent) => entry.hi > extent.from && entry.lo < extent.to;
  /** First position in `list`, sorted by offset, whose offset is at least `value`. */
  const lowerBound = (list: readonly T[], value: number) => {
    let first = 0, past = list.length;
    while (first < past) {
      const middle = (first + past) >> 1;
      if (list[middle].offset < value) first = middle + 1;
      else past = middle;
    }
    return first;
  };
  const free = projected.filter((entry) => entry.member.band === undefined).sort((left, right) => left.offset - right.offset);
  const outlines = [...extents.values()];
  // A sleeve holds two pipes or more strictly between its sides: inner bands apart, or free strokes apart from them.
  const sleeves = new Set(outlines.filter((outer) => {
    const inner = outlines.filter((other) => other !== outer && meets(other, outer) && within(other, outer) && !within(outer, other));
    let pipes = 0;
    const seen = new Set<Extent>();
    for (const first of inner) {
      if (seen.has(first)) continue;
      pipes += 1;
      const queue = [first];
      seen.add(first);
      while (queue.length > 0) {
        const current = queue.pop()!;
        for (const other of inner) {
          if (!seen.has(other) && (within(other, current) || within(current, other))) {
            seen.add(other);
            queue.push(other);
          }
        }
      }
    }
    let last = -Infinity;
    for (let at = lowerBound(free, outer.low + MIN_BAND_PT); at < free.length && free[at].offset < outer.high - MIN_BAND_PT; at += 1) {
      const entry = free[at];
      if (entry.offset <= outer.low + MIN_BAND_PT || !along(entry, outer)) continue;
      if (inner.some((band) => entry.offset >= band.low - gap && entry.offset <= band.high + gap)) continue;
      if (entry.offset - last > gap) pipes += 1;
      last = entry.offset;
    }
    return pipes >= 2;
  }));
  // The bands left, one within another and meeting it along, are one pipe.
  const kept = outlines.filter((extent) => !sleeves.has(extent)).sort((left, right) => left.low - right.low);
  const parent = kept.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  for (let i = 0; i < kept.length; i += 1) {
    for (let j = i + 1; j < kept.length && kept[j].low <= kept[i].high + MIN_BAND_PT; j += 1) {
      if ((within(kept[i], kept[j]) || within(kept[j], kept[i])) && meets(kept[i], kept[j])) parent[find(j)] = find(i);
    }
  }
  const merged = new Map<number, Extent>();
  kept.forEach((extent, index) => {
    const root = find(index);
    const known = merged.get(root);
    if (!known) {
      merged.set(root, { ...extent, sides: [...extent.sides] });
      return;
    }
    known.low = Math.min(known.low, extent.low);
    known.high = Math.max(known.high, extent.high);
    known.from = Math.min(known.from, extent.from);
    known.to = Math.max(known.to, extent.to);
    known.sides.push(...extent.sides);
  });
  const bands = [...merged.values()];
  // A sleeve's sides are free strokes again.
  const loose = [...free, ...[...sleeves].flatMap((sleeve) => sleeve.sides)].sort((left, right) => left.offset - right.offset);
  const taken = new Set<T>();
  const clusters = bands.map((band) => {
    const cluster = [...band.sides];
    for (let at = lowerBound(loose, band.low - MIN_BAND_PT); at < loose.length && loose[at].offset <= band.high + MIN_BAND_PT; at += 1) {
      const entry = loose[at];
      if (taken.has(entry) || !along(entry, band)) continue;
      taken.add(entry);
      cluster.push(entry);
    }
    return cluster;
  });
  // Then the strokes alongside, nearest first on either hand, as two strokes of one band are taken together.
  bands.forEach((band, index) => {
    let low = band.low, high = band.high;
    /** Whether another band lies between this one and a stroke at `offset` beyond its side, or holds it. */
    const barred = (entry: T) => bands.some((other) => other !== band && along(entry, other) && (entry.offset > band.high
      ? other.low < entry.offset + MIN_BAND_PT && other.high > band.high + MIN_BAND_PT
      : other.high > entry.offset - MIN_BAND_PT && other.low < band.low - MIN_BAND_PT));
    for (let at = lowerBound(loose, band.high + MIN_BAND_PT); at < loose.length; at += 1) {
      const entry = loose[at];
      if (entry.offset - high > gap || entry.offset - low > width) break;
      if (taken.has(entry) || !along(entry, band) || barred(entry)) continue;
      taken.add(entry);
      clusters[index].push(entry);
      high = entry.offset;
    }
    for (let at = lowerBound(loose, band.low - MIN_BAND_PT) - 1; at >= 0; at -= 1) {
      const entry = loose[at];
      if (low - entry.offset > gap || high - entry.offset > width) break;
      if (taken.has(entry) || !along(entry, band) || barred(entry)) continue;
      taken.add(entry);
      clusters[index].push(entry);
      low = entry.offset;
    }
  });
  for (const cluster of clusters) for (const entry of cluster) taken.add(entry);
  return { bands: clusters, rest: projected.filter((entry) => !taken.has(entry)) };
}
