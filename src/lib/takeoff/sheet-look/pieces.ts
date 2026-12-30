import { isAirNetwork, type PipeNetworkCode } from "@/lib/takeoff/trade-keys";
import { distance, orientation, orientationGap, pointsToMetres, SegmentIndex, segmentLength, type Segment } from "@/lib/takeoff/vectors/geometry";
import { networksJoin } from "@/lib/takeoff/vectors/legend";
import type { VectorItemGeometry, VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { covered } from "@/lib/takeoff/vectors/pipe-edges";
import { DRAWING_CHECK } from "./reader";

/**
 * The counted drawing of a finished reading, cut in numbered pieces that can be shown, asked about and lit again. Pure, and
 * made from the stored lines alone: whatever the order they come in, the same drawing gives the same numbers.
 */

/**
 * A line of the takeoff: what it says, which never leaves, and the strokes it was measured on. The caller gives those that count and
 * those a card proposes, never one held or set aside. A correction of the line writes `item` alone: its strokes keep the network they
 * were counted in.
 */
export type CountedLine = { id: string; item: { designation: string; quantity: number; unit: string }; geometry: VectorItemGeometry };
/** A stroke in points of the page. `index` is its place in the line's `segments_m`, `repeated_m` what another stroke beside it already counts. */
export type CountedStroke = { line: CountedLine; network: PipeNetworkCode; index: number; segment: Segment; metres: number; repeated_m: number };
/**
 * Its strokes are of one network, sometimes of several lines: a pipe changes line where its name is printed. `within_m` is what of its
 * `repeated_m` its own strokes count: a flow with a size, or measured, counts all of its return, which has another number.
 */
export type Piece = { n: number; network: PipeNetworkCode; strokes: CountedStroke[]; length_pt: number; metres: number; repeated_m: number; within_m: number };

/** Two ends this close touch; two dashes this far apart, in the same direction, are one line. */
const TOUCH_PT = 1.5, DASH_PT = 9;
/** Strokes this close side by side make one piece: the two edges of a pipe, a pipe and its axis, a bundle. */
const BESIDE_PT = 6;
/** Closer still, they may draw one pipe: at 5 points, a flow and its return are two. */
const SAME_PIPE_PT = 4;
const ALIGNED = Math.cos((10 * Math.PI) / 180), PARALLEL_RAD = (8 * Math.PI) / 180;

const ends = ({ x0, y0, x1, y1 }: Segment) => [{ x: x0, y: y0, back: { x: x1, y: y1 } }, { x: x1, y: y1, back: { x: x0, y: y0 } }];

/** Whether an end of one meets an end of the other, or faces it across the gap of a dash. */
function meet(left: Segment, right: Segment) {
  return ends(left).some((a) => ends(right).some((b) => {
    const gap = distance(a, b);
    if (gap <= TOUCH_PT) return true;
    if (gap > DASH_PT) return false;
    const x = (b.x - a.x) / gap, y = (b.y - a.y) / gap, la = distance(a, a.back), lb = distance(b, b.back);
    return ((a.x - a.back.x) * x + (a.y - a.back.y) * y) / la > ALIGNED && ((b.back.x - b.x) * x + (b.back.y - b.y) * y) / lb > ALIGNED;
  }));
}

/** The stretch of a stroke that another runs beside, from its start; an empty one when they are not parallel or farther apart than `most`. */
function beside(stroke: Segment, other: Segment, most: number): [number, number] {
  if (orientationGap(orientation(stroke), orientation(other)) > PARALLEL_RAD) return [0, 0];
  const length = segmentLength(stroke), x = (stroke.x1 - stroke.x0) / length, y = (stroke.y1 - stroke.y0) / length;
  const [first, last] = ends(other).map((end) => ({ along: (end.x - stroke.x0) * x + (end.y - stroke.y0) * y, off: Math.abs((end.y - stroke.y0) * x - (end.x - stroke.x0) * y) }))
    .sort((a, b) => a.along - b.along);
  const from = Math.max(0, first.along), to = Math.min(length, last.along);
  return (first.off + last.off) / 2 <= most && to > from ? [from, to] : [0, 0];
}

/** Whether two strokes run side by side over more than half of the shorter. */
function sideBySide(left: Segment, right: Segment) {
  const [long, short] = segmentLength(left) >= segmentLength(right) ? [left, right] : [right, left], [from, to] = beside(long, short, BESIDE_PT);
  return to - from > segmentLength(short) / 2;
}

/** The strokes of the lines that carry water or gas, in one order whatever that of the lines. An air duct is never priced: it is left out. */
function countedStrokes({ scale }: Pick<VectorPageRecord, "scale">, lines: readonly CountedLine[]): CountedStroke[] {
  const named = new Map(lines.map((line) => [line, JSON.stringify({ ...line.geometry, segments_m: null })]));
  const strokes = lines.flatMap((line) => {
    const { kind, network, scale_zone: zone, segments_m } = line.geometry;
    const denominator = zone === undefined ? scale.denominator ?? scale.calibration?.denominator : scale.zones?.[zone]?.denominator;
    if (kind !== "network" || network === null || isAirNetwork(network) || !denominator) return [];
    const metre = pointsToMetres(1, denominator);
    return segments_m.flatMap(([x0, y0, x1, y1], index): CountedStroke[] => {
      const metres = Math.hypot(x1 - x0, y1 - y0);
      return metres > 0 ? [{ line, network, index, segment: { x0: x0 / metre, y0: y0 / metre, x1: x1 / metre, y1: y1 / metre }, metres, repeated_m: 0 }] : [];
    });
  });
  // The same stroke in two lines: by what the lines are, never by their ids, which change with each reading.
  return strokes.sort(({ segment: a, line }, { segment: b, line: other }) => a.x0 - b.x0 || a.y0 - b.y0 || a.x1 - b.x1 || a.y1 - b.y1
    || (named.get(line)! < named.get(other)! ? -1 : Number(named.get(line) !== named.get(other))));
}

/** A line is asked about when no size was read on it: that is where what is no pipe gathers, and a size printed beside a stroke is already its proof. */
const isAsked = ({ line }: CountedStroke) => line.geometry.dn === null;

/** Which of two strokes side by side counts first: what was measured before what a card proposes, a size before none, then the longer. */
const comesFirst = (a: CountedStroke, b: CountedStroke) => Number(a.line.geometry.proposed ?? false) - Number(b.line.geometry.proposed ?? false)
  || Number(isAsked(a)) - Number(isAsked(b)) || segmentLength(b.segment) - segmentLength(a.segment);

/** What one number may hold: one network, what a card proposes apart from what was measured. */
const together = (a: CountedStroke, b: CountedStroke) => a.network === b.network && a.line.geometry.proposed === b.line.geometry.proposed && isAsked(b);

/**
 * The strokes that count, and the pieces asked about, the longest first. A piece holds the strokes of one network that touch, follow
 * each other as dashes or run side by side. Too short to be recognised, or past DRAWING_CHECK.maxPieces, a stroke has no number.
 */
export function numberDrawing(page: Pick<VectorPageRecord, "scale">, lines: readonly CountedLine[]): { strokes: CountedStroke[]; pieces: Piece[] } {
  const strokes = countedStrokes(page, lines), index = new SegmentIndex(strokes.map(({ segment }) => segment), 0);
  const root = strokes.map((_, id) => id);
  const find = (id: number): number => { while (root[id] !== id) id = root[id] = root[root[id]]; return id; };
  /** The length of a stroke that some others count. */
  const countedBy = ({ segment, metres }: CountedStroke, others: readonly number[]) =>
    covered(others.map((other) => beside(segment, strokes[other].segment, SAME_PIPE_PT))) / segmentLength(segment) * metres;
  const firsts: number[][] = [];
  strokes.forEach((stroke, id) => {
    if (!isAsked(stroke)) return;
    const around = index.along(stroke.segment, DASH_PT);
    for (const other of around) {
      if (other >= id || !together(stroke, strokes[other]) || find(other) === find(id)) continue;
      if (meet(stroke.segment, strokes[other].segment) || sideBySide(stroke.segment, strokes[other].segment)) root[Math.max(find(id), find(other))] = Math.min(find(id), find(other));
    }
    // A return is not counted by its flow. EUV beside EU may be one pipe, but only a stroke that nobody is asked about counts the other:
    // of two numbers, one could be said no pipe and the other its repeat.
    firsts[id] = around.filter((other) => other !== id && (isAsked(strokes[other]) ? strokes[other].network === stroke.network : networksJoin(strokes[other].network, stroke.network))
      && (comesFirst(strokes[other], stroke) || other - id) < 0);
    stroke.repeated_m = countedBy(stroke, firsts[id]);
  });
  const groups = new Map<number, { own: CountedStroke[]; within_m: number }>();
  strokes.forEach((stroke, id) => {
    if (!isAsked(stroke)) return;
    const group = groups.get(find(id)) ?? { own: [], within_m: 0 };
    group.own.push(stroke);
    group.within_m += countedBy(stroke, firsts[id].filter((other) => find(other) === find(id)));
    groups.set(find(id), group);
  });
  const sum = (of: CountedStroke[], value: (stroke: CountedStroke) => number) => of.reduce((total, stroke) => total + value(stroke), 0);
  const pieces = [...groups.values()].map(({ own, within_m }) => ({ network: own[0].network, strokes: own, length_pt: sum(own, ({ segment }) => segmentLength(segment)),
    metres: sum(own, ({ metres }) => metres), repeated_m: sum(own, ({ repeated_m }) => repeated_m), within_m }))
    // Equal lengths keep the order of their first strokes: the sort is stable.
    .filter(({ length_pt }) => length_pt >= DRAWING_CHECK.minPiece_pt).sort((a, b) => Math.round(100 * b.length_pt) - Math.round(100 * a.length_pt));
  return { strokes, pieces: pieces.slice(0, DRAWING_CHECK.maxPieces).map((piece, at) => ({ n: at + 1, ...piece })) };
}
