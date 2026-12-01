import { orientation, orientationGap, returnsToStart, segmentLength, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";

// A pipe drawn as a closed outline (TI-751): the drawing tool exports the band as a polygon, filled, then stroked
// along its edge. The fill is not a stroke, so nothing lies between the two long edges: further apart than two
// strokes of one band may be, they read as two pipes, and the short edges closing the outline as more pipe.
// The outline itself says what it holds. Two of its edges that face each other across its inside, parallel,
// no further apart than a band is wide and alongside each other for twice that distance at least, are the two
// sides of one band: the measure takes them together, whatever lies between them. Where both stop within their
// distance of each other (a square end, or a mitred corner up to a right angle) the band ends halfway between
// the two, which is where its axis ends or turns. The edges closing the outline then lie across the end of a
// band, where the measure drops any cap (dropCapsAndFittings).
// Edges facing each other across the outside of the outline (the two legs of a band that turns back on itself),
// or with another edge of the outline between them (the outer edges of those two legs), are two pipes, and an
// outline wider than a band (a loop of pipe drawn as one closed stroke) keeps its strokes.

/** An edge of a closed outline that is a side of the band `band`, re-cut to where the band's axis ends or turns. */
export type OutlineSide = { band: number; segment: Segment };

/** Outlines of more edges are left to their strokes (a hatch or a contour drawn as one path): pairing is quadratic. */
const MAX_OUTLINE_EDGES = 1000;
/** Two sides nearer than this lie on each other: one stroke drawn out and back, banded as any two strokes are. */
const MIN_BAND_PT = 0.05;

type Edge = { id: number; segment: Segment; length: number; theta: number; ux: number; uy: number };

/** Whether `edge` passes between the two ends of `way`: it reaches or crosses the line of `way`, strictly between its ends. */
function crosses(way: Segment, edge: Segment) {
  const hand = (line: Segment, x: number, y: number) => (line.x1 - line.x0) * (y - line.y0) - (line.y1 - line.y0) * (x - line.x0);
  return hand(way, edge.x0, edge.y0) * hand(way, edge.x1, edge.y1) <= 0 && hand(edge, way.x0, way.y0) * hand(edge, way.x1, way.y1) < 0;
}

/**
 * The sides of the bands drawn as closed outlines, by segment of the page model. `measured` holds the
 * segments the measure reads; `limits.width` is the widest band, `limits.angle` the angle under which two sides
 * are parallel.
 */
export function closedOutlineBands(model: PageModel, measured: ReadonlySet<number>, limits: { angle: number; width: number }) {
  const sides = new Map<number, OutlineSide>();
  const { points, paths } = model.extraction;
  // Segments follow buildPageModel's order: the paths of visible groups, one segment per pair of points.
  let next = 0;
  for (const path of paths) {
    if (model.groups[model.groupOf[path.group]].hidden) continue;
    const first = next;
    next += path.count - 1;
    if (path.count < 5 || path.count - 1 > MAX_OUTLINE_EDGES || !returnsToStart(points, path.start, path.count)) continue;
    const edges: Edge[] = [];
    let twiceArea = 0;
    for (let offset = 0; offset < path.count - 1; offset += 1) {
      const segment = model.segments[first + offset];
      twiceArea += segment.x0 * segment.y1 - segment.x1 * segment.y0;
      const length = segmentLength(segment);
      if (length > 1e-6) edges.push({ id: first + offset, segment, length, theta: orientation(segment),
        ux: (segment.x1 - segment.x0) / length, uy: (segment.y1 - segment.y0) / length });
    }
    if (edges.length < 4 || Math.abs(twiceArea) < 1e-6 || !edges.every((edge) => measured.has(edge.id))) continue;
    // The inside of the outline is on one hand of every edge, whichever way the ring was drawn.
    const inward = twiceArea > 0 ? 1 : -1;
    const side = edges.map((_, index) => index);
    const find = (index: number): number => (side[index] === index ? index : (side[index] = find(side[index])));
    const isSide = edges.map(() => false);
    /** New along-position of each end (start, end) of each side, on its own line; null: as drawn. */
    const cuts = edges.map(() => [null, null] as [number | null, number | null]);
    for (let i = 0; i < edges.length; i += 1) {
      const a = edges[i];
      for (let j = i + 1; j < edges.length; j += 1) {
        const b = edges[j];
        // Facing sides run opposite ways around the ring.
        if (a.ux * b.ux + a.uy * b.uy >= 0 || orientationGap(a.theta, b.theta) > limits.angle) continue;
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
        if (edges.some((edge, k) => k !== i && k !== j && crosses(facing, edge.segment))) continue;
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
  }
  return sides;
}
