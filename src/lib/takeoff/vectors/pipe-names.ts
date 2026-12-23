import { distanceToSegment, orientation, orientationGap, SegmentIndex, type Point } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { joinPieces, sharePen } from "@/lib/takeoff/vectors/pipe-dashes";
import { runSegment } from "@/lib/takeoff/vectors/pipe-strokes";
import type { Run } from "@/lib/takeoff/vectors/run-bundling";
import { fitsNetwork } from "@/lib/takeoff/vectors/run-labels";

// A line that writes its name in its own gaps (« — EF — EF — », a CAD linetype with text) is one pipe, its names
// included: each gap that a name of the pipe's network, or its size, fills between two pieces of one pen, end to end on
// the name's axis, is pipe. A name printed beside a pipe, or between two pipes out of line, joins nothing. The regular
// blanks of dashes without a name are pipe-dashes.ts's.

/** Room left between a name and the ends of its line, and how far off its axis those ends may lie, over the text's height. */
const GAP_ROOM = 2.5, GAP_AXIS = 0.6;
/** A stroke this near to the end of a piece closes it (pt). */
const CLOSED_PT = 0.5;
const GAP_ANGLE = (5 * Math.PI) / 180;

type Sided<T> = { left: T[]; right: T[] };

/**
 * What ends on each side of a name, on its axis: the segments of `index` (their ids, the nearest first) one end of which
 * lies beside the name, the other away from it. Empty for a text of several lines.
 */
export function besideName(block: LabelBlock, index: SegmentIndex): Sided<number> {
  const sides: Sided<{ id: number; gap: number }> = { left: [], right: [] };
  if (block.glyphs.length === 1) {
    const [{ angle, width }] = block.glyphs, { height, centre } = block, room = GAP_ROOM * height;
    const c = Math.cos(angle), s = Math.sin(angle), flat = ((angle % Math.PI) + Math.PI) % Math.PI;
    for (const id of new Set(index.near(centre, width / 2 + room))) {
      const segment = index.segments[id];
      if (orientationGap(orientation(segment), flat) > GAP_ANGLE) continue;
      const [near, far] = [[segment.x0, segment.y0], [segment.x1, segment.y1]].map(([x, y]) => ({
        along: (x - centre.x) * c + (y - centre.y) * s, across: Math.abs((y - centre.y) * c - (x - centre.x) * s) }))
        .sort((one, other) => Math.abs(one.along) - Math.abs(other.along));
      const gap = Math.abs(near.along) - width / 2;
      if (near.along * far.along < 0 || near.across > GAP_AXIS * height || gap < -0.5 * height || gap > room) continue;
      sides[near.along < 0 ? "left" : "right"].push({ id, gap });
    }
  }
  const ids = (side: { id: number; gap: number }[]) => side.sort((one, other) => one.gap - other.gap).map(({ id }) => id);
  return { left: ids(sides.left), right: ids(sides.right) };
}

/** The runs of a page, the pieces of each line that writes its name in its gaps made one run. */
export function joinNamedGaps(runs: readonly Run[], width: number, labels: readonly LabelBlock[], model?: PageModel): Run[] {
  const names = labels.filter(({ glyphs, label, superposed }) => glyphs.length === 1 && !superposed && !label.unlistedFluid && (label.network !== null || label.dn !== null));
  if (names.length === 0 || runs.length < 2) return [...runs];
  const index = new SegmentIndex(runs.map(runSegment), width), pieces = joinPieces(runs);
  let ink: SegmentIndex | undefined;
  /** Whether a printed stroke closes the end of a piece beside the name, passing across it: the side of an appliance. */
  const closed = (id: number, { x, y }: Point) => {
    if (!model) return false;
    ink ??= new SegmentIndex(model.segments, width);
    const { x0, y0, x1, y1 } = index.segments[id], end = Math.hypot(x0 - x, y0 - y) < Math.hypot(x1 - x, y1 - y) ? { x: x0, y: y0 } : { x: x1, y: y1 };
    return ink.near(end, CLOSED_PT).some((other) => {
      const line = ink!.segments[other];
      return !model.segmentNearWhite[other] && !model.groups[model.segmentGroup[other]].hidden && distanceToSegment(end, line) <= CLOSED_PT
        && orientationGap(orientation(line), orientation(index.segments[id])) > Math.PI / 6
        && Math.min(Math.hypot(line.x0 - end.x, line.y0 - end.y), Math.hypot(line.x1 - end.x, line.y1 - end.y)) > 1;
    });
  };
  for (const block of names) {
    const { left, right } = besideName(block, index), usable = (id: number) => runs[id].profileWidth === undefined && fitsNetwork(runs[id], block.label.network);
    const pair = left.filter(usable).flatMap((one) => right.filter(usable).filter((other) => sharePen(runs[one], runs[other])).map((other) => [one, other] as const))[0];
    if (pair && !pair.every((id) => closed(id, block.centre))) pieces.join(pair[0], pair[1], true);
  }
  return pieces.runs();
}
