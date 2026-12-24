import { DRAINAGE_NETWORKS } from "@/lib/takeoff/rules/network-diameters";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { orientation, orientationGap, type Segment, type SegmentGrid } from "@/lib/takeoff/vectors/geometry";
import { pathsOfSegments, type PageModel } from "@/lib/takeoff/vectors/page-model";

// Two parallel strokes a pipe's width apart: the two edges of one pipe, or two pipes laid side by side (a supply and its
// return, two drains drawn 1 mm apart on paper)? Their gap and the size printed beside them fit both. What tells them
// apart on the plans read so far is how they end:
// - the edges of one pipe end together, on one drawing that spans them both: the joint of an elbow or of a tee, a cap, the
//   chamber the drain runs into. Every such pipe of the tuning plans does, at one end at least;
// - two pipes go each its own way: one runs on, or turns, where the other does not.
// Nothing else is a proof, and half the length is at stake: without one, both lines stay and the second is to be checked.

/** One line goes on this far beyond the end of the other, in gaps between them: each its own pipe. A mitred elbow leaves one gap, a fitting drawn over one edge two or three. */
const UNEVEN = 4;
/** How far from the ends of the two lines the drawing that closes them stands, in gaps, and how long its strokes are: a circle, a cap, never a wall. */
const HOLD_REACH = 2.5, HOLD_STROKE = 6;
/** That drawing crosses the lines: it does not run along them. */
const HOLD_ANGLE = Math.PI / 9;
/** How far a line may be plotted from its place, on paper. */
const PLACE_PT = 0.3;
/**
 * A drain runs from chamber to chamber, wider than itself, and stops at one of them. Any other pipe goes by two, a supply
 * and its return, a hot water and its loop, between the same appliances and manifolds, wider than the pair: only joints at
 * both ends, about as wide as the pipe, make one of it.
 */
const JOINT = 1.6;

/** Two lines facing each other: a unit vector along them, the offsets of both across it, and where each one ends along it. */
export type Facing = { u: { x: number; y: number }; n: { x: number; y: number }; offsets: readonly [number, number]; ends: readonly [readonly [number, number], readonly [number, number]]; network: NetworkCode | null };

const gapOf = ({ offsets: [one, other] }: Facing) => Math.abs(other - one);

/** Whether one of the two lines goes on well past the other: two pipes. */
export function endsApart(pair: Facing): boolean {
  const [one, other] = pair.ends;
  return Math.max(Math.abs(one[0] - other[0]), Math.abs(one[1] - other[1])) > UNEVEN * gapOf(pair);
}

/** Tells whether two lines are held together: at an end, one path of the page, short beside them, crosses both. */
export function heldTogether(model: PageModel, strokes: SegmentGrid): (pair: Facing) => boolean {
  let paths: Int32Array | undefined;
  return (pair) => {
    paths ??= pathsOfSegments(model);
    const pathOf = paths, gap = gapOf(pair), { u, n, offsets } = pair, middle = (offsets[0] + offsets[1]) / 2;
    const theta = Math.atan2(u.y, u.x), drained = pair.network !== null && DRAINAGE_NETWORKS.includes(pair.network);
    const holds = (end: number) => {
      const crossed = new Map<number, { sides: Set<number>; far: number }>();
      for (const id of strokes.near({ x: end * u.x + middle * n.x, y: end * u.y + middle * n.y }, (HOLD_REACH + 1) * gap)) {
        if (model.segmentNearWhite[id]) continue;
        const stroke = strokes.at(id);
        if (Math.hypot(stroke.x1 - stroke.x0, stroke.y1 - stroke.y0) > HOLD_STROKE * gap || orientationGap(orientation(stroke), ((theta % Math.PI) + Math.PI) % Math.PI) < HOLD_ANGLE) continue;
        const across = acrossOf(stroke, n), along = acrossOf(stroke, u), known = crossed.get(pathOf[id]) ?? { sides: new Set<number>(), far: 0 };
        offsets.forEach((offset, side) => {
          if (Math.min(...across) > offset + PLACE_PT || Math.max(...across) < offset - PLACE_PT) return;
          const share = Math.min(1, Math.max(0, (offset - across[0]) / ((across[1] - across[0]) || 1)));
          if (Math.abs(along[0] + share * (along[1] - along[0]) - end) <= HOLD_REACH * gap) known.sides.add(side);
        });
        known.far = Math.max(known.far, ...across.map((value) => Math.abs(value - middle)));
        crossed.set(pathOf[id], known);
      }
      return [...crossed.values()].some(({ sides, far }) => sides.size === 2 && (drained || far <= (JOINT * gap) / 2));
    };
    const ends = ([0, 1] as const).map((end) => holds((pair.ends[0][end] + pair.ends[1][end]) / 2));
    return drained ? ends.some(Boolean) : ends.every(Boolean);
  };
}

const acrossOf = ({ x0, y0, x1, y1 }: Segment, n: { x: number; y: number }) => [x0 * n.x + y0 * n.y, x1 * n.x + y1 * n.y];
