import { DRAINAGE_NETWORKS } from "@/lib/takeoff/rules/network-diameters";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { isPen } from "@/lib/takeoff/vectors/colors";
import { distanceToSegment, orientation, orientationGap, returnsToStart, type Point, type Segment, type SegmentGrid, type SegmentIndex } from "@/lib/takeoff/vectors/geometry";
import { labelWidth } from "@/lib/takeoff/vectors/label-pens";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { networksJoin } from "@/lib/takeoff/vectors/legend";
import { JOIN_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import { pathsOfSegments, readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";
import type { Run } from "@/lib/takeoff/vectors/run-bundling";
import type { Attachment } from "@/lib/takeoff/vectors/run-labels";

// A size printed alone beside a pipe may be the hole's it goes through: « Ø125 » in a wall, for a « EU Ø100 ». The pipe
// would be cut there, and ordered in two sizes. So may it be a branch's, printed at its foot over the main. Three things tell
// it, whatever the words left out:
// - the complete labels of the pipe: a pipe changes size at a joint, never between two labels that agree;
// - the hole itself, drawn at the printed size on the pipe's axis, in a wall, in another pen than the pipe's;
// - the branch, within reach of the text, where the rest of the main prints another size (isByBranch).

const PT_PER_MM = 72 / 25.4;
/** How far a hole's drawn width may be from its printed size, how much longer than wide, and how far its centre lies off the pipe. */
const HOLE_WIDTH = 0.12, HOLE_ROUND = 1.15, HOLE_OFF_PT = 1;
/** A hole fills this share of its box, a square all of it and a circle 0.79: the triangle of an arrow, half at most. */
const HOLE_FILL = 0.7;
/** A hole stands this near its size, in heights of the text past its end. */
const HOLE_REACH = 2;
/** A wall's face is longer than its hole by this much, at least. */
const WALL = 3;
/** The corners of a circle, at most, once its curves are cut in strokes. */
const MOST_CORNERS = 200;

const isDrain = (network: NetworkCode | null) => network !== null && DRAINAGE_NETWORKS.includes(network);

/** Where another pipe of its network ends on a run, or any drain on a drain: a sewer grows where the toilets reach it. `at`: the station; `other`: the pipe that ends there. */
function junctions(id: number, runs: readonly Run[], axes: SegmentIndex): Array<{ at: number; other: number }> {
  const run = runs[id], segment = axes.segments[id], middle = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
  return axes.near(middle, (run.b - run.a) / 2 + JOIN_PT).flatMap((other) => {
    if (other === id || !(networksJoin(runs[other].network, run.network) || (isDrain(run.network) && isDrain(runs[other].network)))) return [];
    const { x0, y0, x1, y1 } = axes.segments[other];
    return [{ x: x0, y: y0 }, { x: x1, y: y1 }].filter((end) => distanceToSegment(end, segment) <= JOIN_PT + run.width / 2).map((end) => ({ at: end.x * run.u.x + end.y * run.u.y, other }));
  });
}

/** Whether a branch of a run passes this near a size printed alone, past the end of its text: at the foot of a branch, over its main, a size may be either's. */
export function isByBranch(id: number, block: LabelBlock, reach: number, runs: readonly Run[], axes: SegmentIndex): boolean {
  return junctions(id, runs, axes).some(({ other }) => orientationGap(orientation(axes.segments[other]), orientation(axes.segments[id])) > Math.PI / 6
    && distanceToSegment(block.centre, axes.segments[other]) <= labelWidth(block) / 2 + reach * block.height);
}

/**
 * Whether the complete labels of a run rule out another size at the station `t`: it lies between two that agree, or
 * nothing between it and one of them could change the size, no joint, no end of a stroke but those of dashes.
 */
export function isContradicted(id: number, t: number, dn: number | null, complete: readonly Attachment[], runs: readonly Run[], axes: SegmentIndex): boolean {
  const run = runs[id], sorted = [...complete].sort((one, other) => one.t - other.t);
  const before = sorted.filter((entry) => entry.t <= t).at(-1), after = sorted.find((entry) => entry.t > t);
  const sizeOf = (entry: Attachment | undefined) => entry?.block.label.dn ?? null;
  if (sizeOf(before) !== null && sizeOf(before) === sizeOf(after)) return sizeOf(before) !== dn;
  const against = [before, after].filter((entry) => entry !== undefined && sizeOf(entry) !== null && sizeOf(entry) !== dn) as Attachment[];
  if (!against.length) return false;
  const inDash = (at: number) => run.dashGaps?.some(({ lo, hi }) => at >= lo - 1e-6 && at <= hi + 1e-6) === true;
  const places = [...run.breaks.filter((at) => !inDash(at)), ...junctions(id, runs, axes).map(({ at }) => at)];
  return against.some((entry) => !places.some((at) => at > Math.min(t, entry.t) && at < Math.max(t, entry.t)));
}

/** Tells whether a size printed by a pipe is that of a hole drawn there, in a wall the pipe goes through. */
export function holeSizes(model: PageModel, page: SegmentGrid, denominator: number | null): (block: LabelBlock, at: Point, run: Run, axis: Segment) => boolean {
  const { points, paths, groups } = model.extraction, read = readStrokes(model);
  let pathOf: Int32Array | undefined;
  return (block, at, run, axis) => {
    if (denominator === null || block.label.dn === null) return false;
    pathOf ??= pathsOfSegments(model);
    const size = (block.label.dn * PT_PER_MM) / denominator, along = Math.hypot(at.x - block.centre.x, at.y - block.centre.y) > 1e-6 ? 0 : labelWidth(block) / 2;
    const near = page.near(at, along + HOLE_REACH * block.height + size).filter((id) => !model.segmentNearWhite[id]);
    const own = new Set(run.styles.map((style) => groups[style].color)), seen = new Set<number>();
    return near.some((id) => {
      const path = pathOf![id];
      if (seen.has(path)) return false;
      seen.add(path);
      const { start, count, closed, group } = paths[path];
      if (!(closed || returnsToStart(points, start, count)) || own.has(groups[group].color) || count > MOST_CORNERS) return false;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, twice = 0;
      for (let k = start; k < start + count; k += 1) {
        const next = k + 1 < start + count ? k + 1 : start;
        twice += points[2 * k] * points[2 * next + 1] - points[2 * next] * points[2 * k + 1];
        x0 = Math.min(x0, points[2 * k]); x1 = Math.max(x1, points[2 * k]);
        y0 = Math.min(y0, points[2 * k + 1]); y1 = Math.max(y1, points[2 * k + 1]);
      }
      const [least, most] = [Math.min(x1 - x0, y1 - y0), Math.max(x1 - x0, y1 - y0)], centre = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
      if (most > HOLE_ROUND * least || Math.abs((least + most) / 2 - size) > HOLE_WIDTH * size) return false;
      if (Math.abs(twice) / 2 < HOLE_FILL * (x1 - x0) * (y1 - y0)) return false;
      if (distanceToSegment(centre, axis) > HOLE_OFF_PT + run.width / 2) return false;
      return near.some((other) => {
        const wall = read(other);
        return !isPen(groups[model.segmentStyle[other]].color) && Math.hypot(wall.x1 - wall.x0, wall.y1 - wall.y0) > WALL * size
          && orientationGap(orientation(wall), orientation(axis)) > Math.PI / 6 && distanceToSegment(centre, wall) <= size;
      });
    });
  };
}
