import { distanceToSegment, orientation, orientationGap, SegmentIndex, segmentLength, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { Run } from "@/lib/takeoff/vectors/measure";
import type { PageModel, PageStrokes } from "@/lib/takeoff/vectors/page-model";
import { besideName, writtenBlock } from "@/lib/takeoff/vectors/pipe-names";
import { runSegment } from "@/lib/takeoff/vectors/pipe-strokes";
import { fitsNetwork } from "@/lib/takeoff/vectors/run-labels";
import type { sizePrintedAlong } from "@/lib/takeoff/vectors/sized-strokes";
import { networkOfLegendText } from "@/lib/takeoff/vectors/vocabulary";

// A radiator, an air inlet over a window: the pen of a network draws the appliance as a long thin box, and the box reads as
// the two edges of a pipe. What tells it from a pipe is that the sheet repeats it: BOX_TWINS boxes at least of one length and
// one width, each closed by a stroke across both its ends, none touched by another line of its pen. A pipe drawn by its edges
// goes on in its elbows and its tees, in its own pen, and the dashes of a wide line have no stroke across their ends. Boxes
// that carry the size of a pipe are pipes: the drains of four WCs alike. So are the boxes of one row when the name of their
// network is written in its blanks (« ▬ AN ▬ AN ▬ »): the wide dashes of a duct, each printed as a closed box.

/** A box is this wide (pt) at least, and this long at most: 21 mm on paper, where the longest one read so far makes 17. */
const BOX_WIDTH_MIN_PT = 3, BOX_LENGTH_MAX_PT = 60;
/** How many boxes of one size make a symbol of the sheet. */
const BOX_TWINS = 3;
/** The sizes of twins are equal to the plotting precision (pt). */
const SAME_PT = 0.6;
/** A line this near an end of a box, past half its width, touches it. */
const TOUCH_PT = 1;

/** In how many blanks of a row its network is named: once may be a note between two appliances. */
const NAMED_BLANKS = 2;
/** The size written after a name (« AN Ø355 »). */
const SIZE = /\s*(?:[ØøΦφ⌀∅]|DN)\s*\d.*$/;

/** The stroke that closes a box spans this share of its width at least (an arrow drawn across a box widens its band), square to it within ACROSS. */
const CLOSING = 0.25, ACROSS = Math.PI / 12;

const endsOf = ({ x0, y0, x1, y1 }: Segment): Point[] => [{ x: x0, y: y0 }, { x: x1, y: y1 }];
/** How far a point lies from the line a segment is on. */
const distanceToLine = ({ x, y }: Point, { x0, y0, x1, y1 }: Segment) => Math.abs((x - x0) * (y1 - y0) - (y - y0) * (x1 - x0)) / Math.hypot(x1 - x0, y1 - y0);

/** The runs of a page without the appliances its pens repeat as closed boxes. `ends`: the strokes that end its wide lines, which close nothing. */
export function dropRepeatedBoxes(runs: readonly Run[], model: PageModel, allStrokes: PageStrokes, ends: ReadonlySet<number>, sized: ReturnType<typeof sizePrintedAlong>): Run[] {
  const long = (run: Run) => run.b - run.a, segments = runs.map(runSegment);
  const boxes = runs.flatMap((run, id) => (run.width >= BOX_WIDTH_MIN_PT && long(run) <= BOX_LENGTH_MAX_PT && long(run) > run.width ? [id] : []));
  if (boxes.length < BOX_TWINS) return [...runs];
  const index = new SegmentIndex(segments, model.extraction.width), page = allStrokes();
  /** Whether a stroke of the run's pen lies across it by this end, the middle of a rounded end a little way in. */
  const closedAt = (id: number, end: Point) => page.near(end, runs[id].width / 2 + TOUCH_PT).some((other) => {
    const stroke = page.at(other);
    return !ends.has(other) && runs[id].styles.some((style) => model.groupOf[style] === model.segmentGroup[other]) && segmentLength(stroke) >= CLOSING * runs[id].width
      && Math.abs(orientationGap(orientation(stroke), orientation(segments[id])) - Math.PI / 2) <= ACROSS && distanceToSegment(end, stroke) <= runs[id].width / 2 + TOUCH_PT;
  });
  const alone = boxes.filter((id) => {
    const run = runs[id];
    return endsOf(segments[id]).every((end) => closedAt(id, end)
      && !index.near(end, run.width / 2 + TOUCH_PT).some((other) => other !== id && long(runs[other]) > run.width
        && runs[other].styles.some((style) => run.styles.includes(style)) && distanceToSegment(end, segments[other]) <= run.width / 2 + TOUCH_PT));
  });
  const twins = (id: number) => alone.filter((other) => runs[other].styles.some((style) => runs[id].styles.includes(style))
    && Math.abs(long(runs[other]) - long(runs[id])) <= SAME_PT && Math.abs(runs[other].width - runs[id].width) <= SAME_PT);
  // The size printed along one of them says it of all.
  const named = new Set(alone.filter((id) => sized(segments[id], runs[id].width)));
  const repeated = alone.filter((id) => {
    const same = twins(id);
    return same.length >= BOX_TWINS && !same.some((twin) => named.has(twin));
  });
  if (!repeated.length) return [...runs];
  // The rows whose blanks name their network, size included or not, by the boxes on each side of each name.
  const candidates = new Set(repeated), blanks = model.extraction.texts.flatMap((text) => {
    const network = networkOfLegendText(text.str.replace(SIZE, ""));
    if (network === null) return [];
    const { left, right } = besideName(writtenBlock(text), index), own = (id: number) => candidates.has(id) && fitsNetwork(runs[id], network);
    const one = left.find(own), other = right.find(own);
    return one !== undefined && other !== undefined && twins(one).includes(other) ? [{ one, other }] : [];
  });
  const inRow = (id: number, box: number) => twins(box).includes(id) && endsOf(segments[id]).every((end) => distanceToLine(end, segments[box]) <= runs[box].width / 2);
  const dropped = new Set(repeated.filter((id) => blanks.filter(({ one }) => inRow(id, one)).length < NAMED_BLANKS));
  return runs.filter((_, id) => !dropped.has(id));
}
