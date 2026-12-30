import { isAirNetwork, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { relatedNetworks } from "@/lib/takeoff/vectors/doubts";
import { distanceToSegment, orientation, orientationGap, pointsToMetres, SegmentIndex, segmentLength, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { NetworkRun } from "@/lib/takeoff/vectors/measure";
import { joined } from "@/lib/takeoff/vectors/symbol-strokes";

// A few strokes in the pen of a network, away from its pipes and without a size or a name, are more often a mark than a pipe:
// a letter, an arrow, a tap, the corner of an outline. No longer in all than LOOSE_MAX_PT on the sheet and SITE_MAX_M on site,
// they wait for a person: a pipe so short drawn alone may look so, it is not dropped. Two cases where they stay in the lengths:
// - they make more than a tenth of their network on the sheet: marks are few beside its pipes, the short ends it repeats at
//   every shaft, radiator or tap are not;
// - they are less than LEAST_M for their network: a line to check costs more than such an error.
// The same strokes at several places prove nothing: a storey repeats the branch of every flat, joined to nothing.

/** Longest piece to be checked: 5 mm of the sheet, in points, and its length on site, in metres. */
const LOOSE_MAX_PT = 14.2, SITE_MAX_M = 0.5;
/** Least length of a line to check, on site, in metres. */
const LEAST_M = 0.5;
/** Share of the lengths of a network its marks may make on a sheet. */
const MARKS_SHARE = 0.1;
/** A piece this near a pipe of its network or of a related one touches it, in points. On its line, to LINE_PT and LINE_ANGLE, a pipe this near goes on past a valve or a name. */
const TOUCH_PT = 6, IN_LINE_PT = 28.4, LINE_PT = 1, LINE_ANGLE = Math.PI / 60;

/** The runs of the pieces, strokes that touch or go on in line, that are to be checked. `aside`: what is there already, or greyed as if it were, which a new pipe may start from. */
export function loosePieces(runs: readonly NetworkRun[], width: number, denominator: number | null, aside: readonly Segment[] = []): Set<number> {
  const index = new SegmentIndex(runs.map(({ segment }) => segment), width), beside = new SegmentIndex(aside, width);
  const metres = (length: number) => (denominator === null ? null : pointsToMetres(length, denominator));
  const lengthOf = (some: readonly NetworkRun[]) => some.reduce((sum, run) => sum + run.length_pt, 0);
  const startsAside = ({ segment: { x0, y0, x1, y1 } }: NetworkRun) => [{ x: x0, y: y0 }, { x: x1, y: y1 }]
    .some((end) => beside.near(end, TOUCH_PT).some((id) => distanceToSegment(end, aside[id]) <= TOUCH_PT));
  /** The runs of a run's network, or of a related one, that it touches by an end, or that go on in line past it. */
  const joinedTo = ({ network, segment }: NetworkRun) => {
    const from = { x: segment.x0, y: segment.y0 }, to = { x: segment.x1, y: segment.y1 }, length = Math.max(segmentLength(segment), 1e-6);
    return ([[from, to], [to, from]] as const).flatMap(([start, end]) => {
      const ux = (end.x - start.x) / length, uy = (end.y - start.y) / length;
      const inLine = ({ x, y }: Point) => {
        const along = (x - end.x) * ux + (y - end.y) * uy;
        return along > 0 && along <= IN_LINE_PT && Math.abs((y - end.y) * ux - (x - end.x) * uy) <= LINE_PT;
      };
      return index.near(end, IN_LINE_PT).filter((other) => {
        const { network: its, segment: next } = runs[other];
        return its !== null && relatedNetworks(its, network!) && (distanceToSegment(end, next) <= TOUCH_PT
          || (orientationGap(orientation(next), orientation(segment)) <= LINE_ANGLE && (inLine({ x: next.x0, y: next.y0 }) || inLine({ x: next.x1, y: next.y1 }))));
      });
    });
  };
  const pieces = joined(runs.flatMap((run, id) => (run.network === null || isAirNetwork(run.network) ? [] : [[id, ...joinedTo(run)]])));
  const loose = pieces.filter((ids) => {
    const piece = ids.map((id) => runs[id]), total = lengthOf(piece);
    return total <= LOOSE_MAX_PT && (metres(total) ?? 0) <= SITE_MAX_M && !piece.some((run) => run.dn !== null || run.label !== null || startsAside(run));
  }).flat();
  const isMarks = (network: NetworkCode | null) => {
    const inNetwork = (run: NetworkRun) => run.network === network, length = lengthOf(loose.map((id) => runs[id]).filter(inNetwork));
    return length <= MARKS_SHARE * lengthOf(runs.filter(inNetwork)) && (metres(length) ?? LEAST_M) >= LEAST_M;
  };
  const marks = new Set([...new Set(loose.map((id) => runs[id].network))].filter(isMarks));
  return new Set(loose.filter((id) => marks.has(runs[id].network)));
}
