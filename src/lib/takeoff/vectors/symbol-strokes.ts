import { angleGap, boxContains, distance, returnsToStart, ringArea, segmentLength, SegmentIndex, type Point } from "@/lib/takeoff/vectors/geometry";
import { BAND_MAX_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";
import { triangleEdges, wideLines } from "@/lib/takeoff/vectors/pipe-outlines";
import type { sizePrintedAlong } from "@/lib/takeoff/vectors/sized-strokes";

// What the pen of a network draws besides its pipes, told by its shape alone:
// - a circle, the riser, pump or mark of a storey plan, in one path or as a disc of filled triangles;
// - the head of an arrow: a closed triangle, or a filled one whose two sides are equal. The half of a wide line, printed as
//   two triangles, has a right angle instead. A head with a notch in its base is two triangles too, one the mirror of the other;
// - a small closed shape as wide as long, a square, a hexagon: a floor drain, a valve. A smaller one is a dot of a line.
//   What the pen draws whole inside a square is the symbol's too: the cross of a floor drain;
// - filled shapes laid edge to edge, wider than a pipe and without the size of one along them: a surface, an air duct in the
//   colour of a pipe. With a size along it, or the narrow slices of a round elbow in it, it may as well be a drain filled at
//   its width: its two edges are not symbols, they stay in the measure (`surfaces`, measure.ts), to be checked unless a
//   label names the pipe, it is read on its axis, or its pen is a duct's.

/** Round: how far its corners lie from its radius, how many they are and how far apart around its centre. */
const ROUND = 0.08, ROUND_CORNERS = 6, ROUND_STEP = (75 * Math.PI) / 180;
/** The diameter of a circle that is a symbol, on paper: 20 mm. A wider one is a pipe laid in a ring, around a roundabout or a tank, unless its paint covers this share of it: a disc. */
const ROUND_MAX_PT = 57, DISC = 0.5;
/** An arrow's head, on paper, how much its two base angles differ, and how far both are from square: the half of a wide line has a right angle. */
const HEAD_MAX_PT = 40, HEAD_SKEW = (6 * Math.PI) / 180, HEAD_BASE_MAX = (84 * Math.PI) / 180;
/** The sides of a notched head over the halves of its base, at least, and how much its two halves differ. */
const DART = 1.3, DART_SKEW = 0.1;
/** A small shape, on paper: 5 mm. */
const SMALL_PT = 14;
/** The side of a dot of a dash-dot line, at most. */
const DOT_PT = 3;
/** The area of a shape over that of the square of its perimeter: 1 for a square, 0.94 when 1.7 times longer than wide. */
const COMPACT = 0.94;
/** Filled shapes that share their edges, in number, for a surface. */
const SURFACE = 3;
/** The corners of a symbol, at most: past that, a contour of the building or a drawing in one path. */
const MOST_CORNERS = 400;
/** A pipe that ends this near a shape goes on through it. */
const FITTING_PT = 1.5;
/** The cross of a square may start this far outside its side: the width of a pen. */
const INSIDE_PT = 0.5;

/** Rectangles larger than a symbol, in number, and their share of a pen's ink, for a pen that draws the building. */
const BUILDING_SHAPES = 5, BUILDING_SHARE = 0.5;

/** The groups whose pen draws rooms and furniture: rectangles, for the most part. A label that points at one names its neighbour. */
export function buildingPens({ extraction, groupOf, groups, pathSegment }: PageModel): Set<number> {
  const { points } = extraction, shapes = groups.map(() => 0), drawn = groups.map(() => 0);
  extraction.paths.forEach(({ start, count, closed, group }, id) => {
    if (pathSegment[id] < 0 || count !== 5 || !(closed || returnsToStart(points, start, count))) return;
    const corners = Array.from({ length: 4 }, (_, k): Point => ({ x: points[2 * (start + k)], y: points[2 * (start + k) + 1] }));
    if (widthOf(corners) <= SMALL_PT) return;
    shapes[groupOf[group]] += 1;
    drawn[groupOf[group]] += corners.reduce((sum, corner, k) => sum + distance(corner, corners[(k + 1) % corners.length]), 0);
  });
  return new Set(groups.flatMap(({ length_pt }, id) => (shapes[id] >= BUILDING_SHAPES && drawn[id] >= BUILDING_SHARE * length_pt ? [id] : [])));
}

/** The strokes among `read` that draw a symbol, by segment of the page model, and the edges of the surfaces to be checked. */
export function symbolStrokes(model: PageModel, read: readonly number[], sized: ReturnType<typeof sizePrintedAlong>): { symbols: Set<number>; surfaces: Set<number> } {
  const { extraction, pathSegment } = model, { points, paths } = extraction, at = readStrokes(model);
  const symbols = new Set<number>(), surfaces = new Set<number>(), measured = new Set(read), wide = new Set(wideLines(model, BAND_MAX_PT).flatMap(({ segments }) => segments));
  const cornersOf = (start: number, count: number) => Array.from({ length: count }, (_, k): Point => ({ x: points[2 * (start + k)], y: points[2 * (start + k) + 1] }));
  const edges = new Map<string, Set<number>>();
  // The ends of the longer strokes: a head that two of them reach is drawn along their pipe.
  const ends = read.flatMap((id) => {
    const segment = at(id);
    return segmentLength(segment) > SMALL_PT ? [{ id, x: segment.x0, y: segment.y0 }, { id, x: segment.x1, y: segment.y1 }] : [];
  });
  const endIndex = new SegmentIndex(ends.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })), 1);
  const inkOf = (id: number) => model.groupOf[model.segmentStyle[id]];
  /** The longer strokes of a shape's ink, its own sides apart, that end by it. */
  const reaching = (first: number, corners: readonly Point[]) => {
    const xs = corners.map(({ x }) => x), ys = corners.map(({ y }) => y), box = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    return new Set(endIndex.near({ x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 }, Math.max(box.x1 - box.x0, box.y1 - box.y0) / 2 + FITTING_PT)
      .filter((end) => (ends[end].id < first || ends[end].id >= first + corners.length) && inkOf(ends[end].id) === inkOf(first) && boxContains(box, ends[end], FITTING_PT)).map((end) => ends[end].id));
  };
  /** Whether the measure reads a side of a shape: those that filled triangles share are left out already. */
  const drawn = (first: number, sides: number) => Array.from({ length: sides }, (_, k) => first + k).some((id) => measured.has(id));
  const inkIndex = new SegmentIndex(read.map(at), Math.max(extraction.width, 1));
  /** The strokes the pen of a square draws whole inside it. */
  const insideSquare = (first: number, corners: readonly Point[]) => {
    const centre = { x: (corners[0].x + corners[2].x) / 2, y: (corners[0].y + corners[2].y) / 2 }, side = distance(corners[0], corners[1]);
    const ux = (corners[1].x - corners[0].x) / side, uy = (corners[1].y - corners[0].y) / side, half = side / 2 + INSIDE_PT;
    const inside = (x: number, y: number) => Math.abs((x - centre.x) * ux + (y - centre.y) * uy) <= half && Math.abs((y - centre.y) * ux - (x - centre.x) * uy) <= half;
    return inkIndex.near(centre, half).map((k) => read[k]).filter((id) => colorOf(id) === colorOf(first) && inside(at(id).x0, at(id).y0) && inside(at(id).x1, at(id).y1));
  };
  const colorOf = (id: number) => { const { color, layer } = extraction.groups[model.segmentStyle[id]]; return `${color}|${layer}`; };
  const take = (id: number, set = symbols) => { for (let k = 0; k < paths[id].count - 1; k += 1) set.add(pathSegment[id] + k); };
  paths.forEach((path, id) => {
    const first = pathSegment[id];
    if (first < 0 || !drawn(first, path.count - 1) || wide.has(first) || path.count < 4 || path.count > MOST_CORNERS || !(path.closed || returnsToStart(points, path.start, path.count))) return;
    const corners = cornersOf(path.start, path.count - 1), sides = corners.length;
    const lengths = corners.map((corner, k) => distance(corner, corners[(k + 1) % sides])), around = lengths.reduce((sum, length) => sum + length, 0);
    if (sides === 3) {
      if (Math.max(...lengths) > HEAD_MAX_PT) return;
      const base = lengths.indexOf(Math.min(...lengths)), [a, b, tip] = [0, 1, 2].map((k) => corners[(base + k) % 3]);
      const angle = (from: Point, to: Point) => Math.atan2(to.y - from.y, to.x - from.x), [one, other] = [angleGap(angle(a, b), angle(a, tip)), angleGap(angle(b, a), angle(b, tip))];
      // An arrow along its own pipe breaks the line: both pieces end by it.
      if (reaching(first, corners).size > 1) return;
      if (!path.filled || (Math.max(one, other) <= HEAD_BASE_MAX && Math.abs(one - other) <= HEAD_SKEW)) take(id);
      return;
    }
    if (isRound(corners)) {
      if (acrossOf(corners) <= ROUND_MAX_PT) take(id);
      return;
    }
    if (around > 4 * DOT_PT && around <= 4 * SMALL_PT && Math.abs(ringArea(points, path.start, path.count)) >= COMPACT * (around / 4) ** 2) {
      if (sides === 4) for (const stroke of insideSquare(first, corners)) symbols.add(stroke);
      return take(id);
    }
    if (path.filled) corners.forEach((corner, k) => {
      const key = `${path.group}|${[corner, corners[(k + 1) % sides]].map(({ x, y }) => `${Math.round(20 * x)},${Math.round(20 * y)}`).sort().join("|")}`;
      edges.set(key, (edges.get(key) ?? new Set()).add(id));
    });
  });
  for (const group of joined([...edges.values()].filter(({ size }) => size > 1).map((shapes) => [...shapes]))) {
    const shapes = group.map((id) => cornersOf(paths[id].start, paths[id].count - 1));
    // The slices of a round elbow are narrow, but each goes across the whole surface.
    const wide = shapes.map((corners) => widthOf(corners) > BAND_MAX_PT), whole = wide.every(Boolean);
    if (shapes.length < SURFACE || (!whole && (!wide.some(Boolean) || shapes.some((corners) => acrossOf(corners) <= BAND_MAX_PT)))) continue;
    // The size of a pipe printed along one of its long sides: a drain filled at its width, piece by piece.
    const named = shapes.some((corners) => corners.some((from, k) => {
      const to = corners[(k + 1) % corners.length];
      return distance(from, to) > widthOf(corners) && sized({ x0: from.x, y0: from.y, x1: to.x, y1: to.y }, 0);
    }));
    for (const id of group) take(id, whole && !named ? symbols : surfaces);
  }
  for (const { triangles } of triangleEdges(model).values()) {
    if (triangles.size !== 2) continue;
    const halves = [...triangles.values()], [[from, a, to], [, b]] = halves.map(({ triangle: { segment }, side }) => [0, 2, 1].map((step) => ({ x: at(segment + ((side + step) % 3)).x0, y: at(segment + ((side + step) % 3)).y0 })));
    // The axis runs from the notch to the tip, the end farther from both barbs.
    const [notch, tip] = distance(a, from) < distance(a, to) ? [from, to] : [to, from], long = [a, b].map((barb) => distance(barb, tip)), short = [a, b].map((barb) => distance(barb, notch));
    const alike = ([one, other]: number[]) => Math.abs(one - other) <= DART_SKEW * Math.max(one, other);
    if (Math.max(...long) > HEAD_MAX_PT || !alike(long) || !alike(short) || long[0] < DART * short[0] || !halves.some(({ triangle }) => drawn(triangle.segment, 3))) continue;
    if (reaching(halves[0].triangle.segment, [from, a, to, b]).size > 1) continue;
    for (const { triangle } of halves) for (let side = 0; side < 3; side += 1) symbols.add(triangle.segment + side);
  }
  // The filled triangles of a disc share their sides, a wide line's and its elbow's too.
  for (const group of joined([...triangleEdges(model).values()].filter(({ triangles }) => triangles.size > 1).map(({ triangles }) => [...triangles.values()].map(({ triangle }) => triangle.segment)))) {
    if (3 * group.length > MOST_CORNERS) continue;
    const corners = group.flatMap((first) => [0, 1, 2].map((side) => ({ x: at(first + side).x0, y: at(first + side).y0 })));
    if (!group.some((first) => drawn(first, 3)) || !isRound(corners)) continue;
    // A pipe laid in a ring is painted along its line only.
    const across = acrossOf(corners), paint = group.reduce((sum, _, k) => sum + areaOf(corners[3 * k], corners[3 * k + 1], corners[3 * k + 2]), 0);
    if (across <= ROUND_MAX_PT || paint >= (DISC * Math.PI * across ** 2) / 4) group.forEach((first) => [0, 1, 2].forEach((side) => symbols.add(first + side)));
  }
  return { symbols, surfaces };
}

/** How far the corners of a round shape go from the first: near its diameter. */
const acrossOf = (corners: readonly Point[]) => Math.max(...corners.map((corner) => distance(corner, corners[0])));
const areaOf = (a: Point, b: Point, c: Point) => Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;

/** Whether these corners lie on a circle, all around it. That of a fan of triangles may have one at its centre. */
function isRound(corners: readonly Point[]) {
  const xs = corners.map(({ x }) => x), ys = corners.map(({ y }) => y), centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  const reach = Math.max(...corners.map((corner) => distance(corner, centre))), rim = corners.filter((corner) => distance(corner, centre) > ROUND * reach);
  if (rim.some((corner) => distance(corner, centre) < (1 - 2 * ROUND) * reach)) return false;
  const angles = rim.map(({ x, y }) => Math.atan2(y - centre.y, x - centre.x)).sort((a, b) => a - b).filter((angle, k, all) => k === 0 || angle - all[k - 1] > 0.01);
  return angles.length >= ROUND_CORNERS && angles.every((angle, k) => (k + 1 < angles.length ? angles[k + 1] - angle : angles[0] + 2 * Math.PI - angle) <= ROUND_STEP);
}

/** The groups that links make of the ids they join. */
export function joined(links: ReadonlyArray<readonly number[]>): number[][] {
  const parent = new Map<number, number>();
  const root = (id: number) => {
    let top = id;
    for (let up = parent.get(top); up !== undefined && up !== top; up = parent.get(top)) top = up;
    for (let at = id; at !== top;) { const up = parent.get(at)!; parent.set(at, top); at = up; }
    return top;
  };
  for (const [first, ...others] of links) for (const other of [first, ...others]) parent.set(root(other), root(first));
  const groups = new Map<number, number[]>();
  for (const id of parent.keys()) {
    const top = root(id), group = groups.get(top);
    if (group) group.push(id); else groups.set(top, [id]);
  }
  return [...groups.values()];
}

/** The least width of a shape, across one of its sides. */
function widthOf(corners: readonly Point[]) {
  return Math.min(...corners.map((from, k) => {
    const to = corners[(k + 1) % corners.length], length = distance(from, to);
    const across = corners.map(({ x, y }) => (length < 1e-6 ? Infinity : ((y - from.y) * (to.x - from.x) - (x - from.x) * (to.y - from.y)) / length));
    return length < 1e-6 ? Infinity : Math.max(...across) - Math.min(...across);
  }));
}
