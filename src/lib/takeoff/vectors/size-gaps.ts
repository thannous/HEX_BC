import { orientation, orientationGap, type Point, type Segment, type SegmentIndex } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { networksJoin } from "@/lib/takeoff/vectors/legend";
import { besideName, type ClosedBeside } from "@/lib/takeoff/vectors/pipe-names";
import { pensOfRun, provenPens, strokesBeside } from "@/lib/takeoff/vectors/label-pens";
import type { PageModel, PageStrokes } from "@/lib/takeoff/vectors/page-model";
import type { Run } from "@/lib/takeoff/vectors/run-bundling";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";

// Which runs one pipe goes on along, for its size alone (size-spread.ts).
//
// Past a gap of its line: the reading keeps the pieces of the line
// apart, and their lengths as drawn, but a size printed on one is the next one's too. A gap is the line's own when its name
// is written in it (« — EF — EF — », where joinNamedGaps could not make one run of the pieces, one of them holding the edges
// of a radiator), or when it is no longer than the blank of a dash, both ends on one axis. Two pieces are paired by their ends:
// a piece another run already continues there takes no other.
//
// Not onto the pipe of another pen: where the page writes its labels in the pen of their pipes (label-pens.ts), two pens of
// one network are two circuits, or a main and its branches, and the lines of a bundle touch at every corner. Only a pipe
// that goes straight on, end to end, in another pen is still the same one.

/** The longest blank of a dash, in sheet points, how far off the axis its ends may lie and how much the pieces may turn. */
const BLANK_PT = 6, AXIS_PT = 1, TURN = (3 * Math.PI) / 180;

const ends = ({ x0, y0, x1, y1 }: Segment): [Point, Point] => [{ x: x0, y: y0 }, { x: x1, y: y1 }];
const away = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Whether two joined runs are drawn in two pens the page writes its labels in, and neither goes straight on from the other. */
export function inOtherPens(model: PageModel, runs: readonly Run[], segments: readonly Segment[], labels: readonly LabelBlock[], allStrokes: PageStrokes): (one: number, other: number) => boolean {
  const proven = provenPens(model, labels.filter(({ label }) => label.network !== null), strokesBeside(model, allStrokes()));
  if (proven.size < 2) return () => false;
  const pens = runs.map((run) => [...pensOfRun(run, (style) => model.extraction.groups[style].color)].filter((color) => proven.has(color)));
  return (one, other) => pens[one].length > 0 && pens[other].length > 0 && !pens[one].some((pen) => pens[other].includes(pen))
    && !(orientationGap(orientation(segments[one]), orientation(segments[other])) <= TURN && ends(segments[one]).some((p) => ends(segments[other]).some((q) => away(p, q) <= AXIS_PT)));
}

/**
 * The pairs of runs one pipe crosses a gap of its line between. `joined`: the runs that already meet each one; `closed`: the
 * side of an appliance that holds the name, past which the size may be another; `cut`: the ends of each one the file itself
 * cuts, at the edge of a view (1 the first end, 2 the second), past which nothing goes on.
 */
export function runsAcrossGaps(runs: ReadonlyArray<{ network: NetworkCode | null; segment: Segment }>, index: SegmentIndex,
  joined: readonly (readonly number[])[], labels: readonly LabelBlock[], closed: ClosedBeside, cut?: readonly number[]): Array<[number, number]> {
  const pairs = new Map<string, [number, number]>();
  const same = (a: number, b: number) => runs[a].network !== null && networksJoin(runs[a].network, runs[b].network);
  /** Whether the file itself cuts the end of a run that is the nearer to a point. */
  const cutBeside = (id: number, at: Point) => {
    const [first, second] = ends(runs[id].segment);
    return cut !== undefined && (cut[id] & (away(first, at) <= away(second, at) ? 1 : 2)) !== 0;
  };
  const pair = (a: number, b: number) => { if (a !== b && !joined[a].includes(b)) pairs.set(`${Math.min(a, b)}|${Math.max(a, b)}`, [Math.min(a, b), Math.max(a, b)]); };
  for (const block of labels) {
    if (block.label.network === null || block.superposed) continue;
    const { left, right } = besideName(block, index);
    const [one, other] = [left, right].map((side) => side.find((id) => networksJoin(runs[id].network, block.label.network)));
    if (one !== undefined && other !== undefined && same(one, other) && ![one, other].some((id) => cutBeside(id, block.centre))
      && ![one, other].every((id) => closed(runs[id].segment, block.centre))) pair(one, other);
  }
  runs.forEach(({ segment }, id) => {
    ends(segment).forEach((end, side) => {
      const back = ends(segment)[1 - side], length = away(end, back);
      if (length < 1e-6 || (cut && cut[id] & (side + 1)) || joined[id].some((other) => ends(runs[other].segment).some((point) => away(point, end) <= BLANK_PT / 2))) return;
      const u = { x: (end.x - back.x) / length, y: (end.y - back.y) / length };
      const next = index.near(end, BLANK_PT).flatMap((other) => {
        if (other === id || !same(id, other) || orientationGap(orientation(segment), orientation(runs[other].segment)) > TURN) return [];
        const [near, far] = ends(runs[other].segment).sort((a, b) => away(a, end) - away(b, end));
        if (cutBeside(other, end)) return [];
        const ahead = (near.x - end.x) * u.x + (near.y - end.y) * u.y, across = Math.abs((near.x - end.x) * u.y - (near.y - end.y) * u.x);
        return ahead > 0 && ahead <= BLANK_PT && across <= AXIS_PT && away(far, end) > ahead ? [{ other, ahead }] : [];
      }).sort((a, b) => a.ahead - b.ahead)[0];
      if (next) pair(id, next.other);
    });
  });
  return [...pairs.values()];
}
