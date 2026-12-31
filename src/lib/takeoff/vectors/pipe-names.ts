import { isPen } from "@/lib/takeoff/vectors/colors";
import type { VectorPageExtraction, VectorText } from "@/lib/takeoff/vectors/extraction";
import { distanceToSegment, foldedAngle, orientation, orientationGap, SegmentIndex, textCentre, type Point, type Segment, type SegmentGrid } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { PageModel, PageStrokes } from "@/lib/takeoff/vectors/page-model";
import { joinPieces, sharePen } from "@/lib/takeoff/vectors/pipe-dashes";
import { runSegment } from "@/lib/takeoff/vectors/pipe-strokes";
import type { Run } from "@/lib/takeoff/vectors/run-bundling";
import { fitsNetwork } from "@/lib/takeoff/vectors/run-labels";

// A line that writes its name in its own gaps (« — EF — EF — », a CAD linetype with text) is one pipe, its names
// included: each gap that a name of the pipe's network, or its size, fills between two pieces of one pen, end to end on
// the name's axis, is pipe. So is a gap a mark without a letter fills (« — ++ — ++ — »), written in the pen of its line. A
// name printed beside a pipe, or between two pipes out of line, joins nothing. The regular blanks of dashes without a name
// are pipe-dashes.ts's.
// The word of a line need not be a name we read (« — CD — CD — », « — EUEV — »): written in the pen of its line and again in
// OWN_WORD gaps of that pen at least, it is the line's own. A curve turns under its word: the gap is then its chord.

/** Room left between a name and the ends of its line, and how far off its axis those ends may lie, over the text's height. */
const GAP_ROOM = 2.5, GAP_AXIS = 0.6;
/** A stroke this near to the end of a piece closes it (pt). */
const CLOSED_PT = 0.5;
const GAP_ANGLE = (5 * Math.PI) / 180;
/** In how many gaps of one pen a word is written to be its line's own: once may be a note between two pipes. */
const OWN_WORD = 2;
/** The most letters of a line's own word: a sentence between two pipes is a note. */
const OWN_WORD_LETTERS = 12;
/** How much a curve turns between its word and either end of the gap. */
const CURVE_ANGLE = (15 * Math.PI) / 180;

type Sided<T> = { left: T[]; right: T[] };

/**
 * What ends on each side of a name, on its axis: the segments of `index` (their ids, the nearest first) one end of which
 * lies beside the name, the other away from it. Empty for a text of several lines.
 */
export function besideName(block: Pick<LabelBlock, "glyphs" | "height" | "centre">, index: SegmentGrid, turn = GAP_ANGLE): Sided<number> {
  const sides: Sided<{ id: number; gap: number }> = { left: [], right: [] };
  if (block.glyphs.length === 1) {
    const [{ angle, width }] = block.glyphs, { height, centre } = block, room = GAP_ROOM * height;
    const c = Math.cos(angle), s = Math.sin(angle), flat = foldedAngle(angle);
    for (const id of new Set(index.near(centre, width / 2 + room))) {
      const segment = index.at(id);
      if (orientationGap(orientation(segment), flat) > turn) continue;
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

/** The pens (`penOf`, by segment id) that end on both sides of a name, on its axis: its line writes it. */
export function pensBeside(block: Written, index: SegmentGrid, penOf: ArrayLike<number>): number[] {
  const { left, right } = besideName(block, index), after = new Set(right.map((id) => penOf[id]));
  return [...new Set(left.map((id) => penOf[id]))].filter((pen) => after.has(pen));
}

/** The strokes that go on under a name of one line, as those of a hatch or of a ceiling do. */
export function strokesUnder({ centre, height, angle, glyphs: [{ width }] }: Written & Pick<LabelBlock, "angle">, index: SegmentGrid): number[] {
  const cos = Math.cos(angle), sin = Math.sin(angle), half = (width - height) / 2;
  return index.near(centre, width / 2).filter((id) => {
    const { x0, y0, x1, y1 } = index.at(id), ends = [[x0 - centre.x, y0 - centre.y], [x1 - centre.x, y1 - centre.y]];
    const along = ends.map(([x, y]) => x * cos + y * sin);
    return ends.every(([x, y]) => Math.abs(y * cos - x * sin) <= height) && Math.min(...along) < half && Math.max(...along) > -half;
  });
}

type Written = Pick<LabelBlock, "glyphs" | "height" | "centre">;
export const writtenBlock = (text: VectorText): Written => ({ glyphs: [text], height: text.height, centre: textCentre(text) });

/** A word a linetype may repeat: letters first, figures and points after (« CD », « CHf-R5 »). A size or a level is none. */
const OWN = /^\p{L}[\p{L}\p{N}.\-+/ ]*$/u;
/** A text of no letter nor figure, and more than a point or a dash, that a linetype repeats in its gaps. */
const MARK = /^(?=.*[+×*=~|°/])[^\p{L}\p{N}]{1,6}$/u;

/** Whether a printed stroke closes the end of a piece beside a name, passing across it: the side of an appliance. */
export type ClosedBeside = (piece: Segment, name: Point) => boolean;

/** The sides of the appliances of a page, read when a first name asks for them. `ends`: the strokes that end its wide lines, no side of anything. */
export function closedBeside(model: PageModel, allStrokes: PageStrokes, ends?: ReadonlySet<number>): ClosedBeside {
  return (piece, { x, y }) => {
    const { x0, y0, x1, y1 } = piece, end = Math.hypot(x0 - x, y0 - y) < Math.hypot(x1 - x, y1 - y) ? { x: x0, y: y0 } : { x: x1, y: y1 };
    const page = allStrokes();
    return page.near(end, CLOSED_PT).some((other) => {
      const line = page.at(other);
      return !ends?.has(other) && !model.segmentNearWhite[other] && !model.groups[model.segmentGroup[other]].hidden && distanceToSegment(end, line) <= CLOSED_PT
        && orientationGap(orientation(line), orientation(piece)) > Math.PI / 6
        && Math.min(Math.hypot(line.x0 - end.x, line.y0 - end.y), Math.hypot(line.x1 - end.x, line.y1 - end.y)) > 1;
    });
  };
}

/**
 * The runs of a page, the pieces of each line that writes its name in its gaps made one run: none through an appliance that
 * holds the name. `written`: the page's texts and styles, for the marks of its lines.
 */
export function joinNamedGaps(runs: readonly Run[], width: number, labels: readonly LabelBlock[], closed: ClosedBeside,
  written?: Pick<VectorPageExtraction, "texts" | "groups">): Run[] {
  const names = labels.filter(({ glyphs, label, superposed }) => glyphs.length === 1 && !superposed && !label.unlistedFluid && (label.network !== null || label.dn !== null));
  const marks = written?.texts.filter(({ str, color }) => isPen(color) && MARK.test(str.trim())) ?? [];
  const words = written ? written.texts.filter(({ str, color }) => isPen(color) && OWN.test(str.trim()) && str.trim().length <= OWN_WORD_LETTERS) : [];
  if (names.length + marks.length + words.length === 0 || runs.length < 2) return [...runs];
  const index = new SegmentIndex(runs.map(runSegment), width), pieces = joinPieces(runs);
  const inPenOf = ({ color }: VectorText, id: number) => runs[id].profileWidth === undefined && runs[id].styles.some((style) => written!.groups[style].color === color);
  /** The two pieces of one pen that end on each side of a text; none where an appliance closes both. */
  const pairAcross = (text: Written, usable: (id: number) => boolean, turn?: number) => {
    const { left, right } = besideName(text, index, turn);
    const pair = left.filter(usable).flatMap((one) => right.filter(usable).filter((other) => sharePen(runs[one], runs[other])).map((other) => [one, other] as const))[0];
    return pair && !pair.every((id) => closed(index.segments[id], text.centre)) ? pair : null;
  };
  /** Joins the two pieces that end on each side of a text. */
  const joinAcross = (text: Written, usable: (id: number) => boolean) => {
    const pair = pairAcross(text, usable);
    if (pair) pieces.join(pair[0], pair[1], true);
  };
  for (const block of names) joinAcross(block, (id) => runs[id].profileWidth === undefined && fitsNetwork(runs[id], block.label.network));
  for (const mark of marks) joinAcross(writtenBlock(mark), (id) => inPenOf(mark, id));
  /** The gaps of each pen by the word it writes in them. */
  const gaps = new Map<string, Array<{ block: Written; pair: readonly [number, number] }>>();
  for (const word of words) {
    const block = writtenBlock(word), pair = pairAcross(block, (id) => inPenOf(word, id), CURVE_ANGLE);
    if (!pair) continue;
    const key = `${word.color}|${word.str.trim()}`, list = gaps.get(key);
    if (list) list.push({ block, pair });
    else gaps.set(key, [{ block, pair }]);
  }
  for (const list of gaps.values()) if (list.length >= OWN_WORD) for (const { block, pair: [one, other] } of list) pieces.join(one, other, true, block.centre);
  return pieces.runs();
}
