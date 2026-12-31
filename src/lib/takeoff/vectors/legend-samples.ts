import { segmentLength, textCentre, type Box, type Segment } from "@/lib/takeoff/vectors/geometry";
import { usualWriting } from "@/lib/takeoff/vectors/label-writings";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";
import { parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";

// The samples of a legend no frame holds, told by their place alone, whatever the language of its texts: lines of one
// length, one under the other, each facing the start of its text. The branches of a riser diagram, named at their ends,
// hang on a riser that runs across their column. The stubs of a storey, each named by its room, meet the three signs too:
// a legend tells its lines apart, each by its pen or its dashes, and none goes on as a pipe. The pipes of three networks side
// by side, each with its name and its size at its end, meet them all: lines that print sizes are a legend under its title only.

/** A legend draws this many samples at least, or two under its title. */
const ROWS = 3;
/** The length of a sample on the sheet (pt), and how far the ends of two samples, or the starts of their texts, may differ. */
const SAMPLE_MIN_PT = 12, SAMPLE_MAX_PT = 200, ALIGNED_PT = 3;
/** The longest sample of a legend without a title (pt), where the longest one read so far makes 79: longer lines, each named at its end, are pipes. */
const UNTITLED_MAX_PT = 100;
/** A text starts this near its sample, and two rows follow one another this near, in heights of the text. */
const TEXT_GAP = 10, ROW_GAP = 8;
/** Two dashes of a sample lie this near, in heights of the text. */
const DASH_GAP = 2;
/** The different drawings of a legend, pen and dashes, for each of its rows, at least: a supply and its return may share one. Stubs share one, or two in turn. */
const OWN_LOOK = 0.5;
/** A stroke that leaves a sample, longer than a symbol and this near its end: the sample is the end of a pipe. */
const LEAVES_PT = 1;

type Stroke = Segment & { style: number };
type Row = { x0: number; x1: number; y: number; start: number; height: number; pens: readonly number[]; dashes: number; sized: boolean };

/** Whether a text prints a size; in the writings of label-writings.ts, a network with it too: « Tubulação pluvial Ø100mm » describes a sample. */
function printsSize(text: string) {
  if (parsePipeLabel(text).dn !== null) return true;
  const { network, dn } = parsePipeLabel(usualWriting(text));
  return network !== null && dn !== null;
}

/** The columns of samples of the page's legends. `isTitle` tells the heading of a legend. */
export function sampleColumns(model: PageModel, isTitle: (text: string) => boolean): Box[] {
  const at = readStrokes(model), level: Stroke[] = [], rows: Row[] = [];
  const texts = model.extraction.texts.filter(({ str, angle }) => Math.abs(angle) < 0.01 && /\p{L}{2,}/u.test(str))
    .map((text) => ({ str: text.str, sized: printsSize(text.str), start: text.x, height: text.height, y: textCentre(text).y }));
  if (texts.length < 2) return [];
  model.segmentGroup.forEach((group, id) => {
    if (model.groups[group].hidden || model.segmentNearWhite[id]) return;
    const { x0, y0, x1, y1 } = at(id);
    if (Math.abs(y1 - y0) <= 0.2 && Math.abs(x1 - x0) > 0.2) level.push({ x0: Math.min(x0, x1), y0, x1: Math.max(x0, x1), y1: y0, style: model.segmentStyle[id] });
  });
  // The level strokes by line of the sheet, so that a text reads only those that face it.
  const lines = new Map<number, Stroke[]>();
  for (const stroke of level) {
    const key = Math.floor(stroke.y0 / 4), line = lines.get(key);
    if (line) line.push(stroke); else lines.set(key, [stroke]);
  }
  for (const { start, height, y, sized } of texts) {
    const facing: Stroke[] = [];
    for (let key = Math.floor((y - height / 2) / 4); key <= Math.floor((y + height / 2) / 4); key += 1) {
      for (const stroke of lines.get(key) ?? []) if (Math.abs(stroke.y0 - y) <= height / 2 && stroke.x0 < start && stroke.x1 > start - TEXT_GAP * height - SAMPLE_MAX_PT) facing.push(stroke);
    }
    facing.sort((one, two) => two.x1 - one.x1);
    const x1 = facing[0]?.x1 ?? Infinity;
    let x0 = facing[0]?.x0 ?? Infinity;
    // The dashes of the sample, from its text back to its other end.
    const pens = new Set<number>();
    let dashes = 0;
    for (const stroke of facing) if (x0 - stroke.x1 <= DASH_GAP * height) { x0 = Math.min(x0, stroke.x0); pens.add(stroke.style); dashes += 1; }
    if (x1 - x0 >= SAMPLE_MIN_PT && x1 - x0 <= SAMPLE_MAX_PT && x1 <= start && start - x1 <= TEXT_GAP * height) rows.push({ x0, x1, y, start, height, pens: [...pens].sort((one, two) => one - two), dashes, sized });
  }
  rows.sort((one, two) => one.y - two.y);
  const columns: Row[][] = [];
  for (const row of rows) {
    const column = columns.find((held) => {
      const last = held[held.length - 1];
      return (["x0", "x1", "start"] as const).every((end) => Math.abs(last[end] - row[end]) <= ALIGNED_PT) && row.y - last.y <= ROW_GAP * row.height && row.y > last.y;
    });
    if (column) column.push(row); else columns.push([row]);
  }
  const boxes = columns.flatMap((column) => {
    const [first] = column, last = column[column.length - 1];
    const titled = texts.some(({ str, start, y }) => isTitle(str) && y < first.y && first.y - y <= ROW_GAP * first.height && start < first.start && start > first.x0 - ROW_GAP * first.height);
    if (column.length < (titled ? 2 : ROWS)) return [];
    const isLegend = titled || (first.x1 - first.x0 <= UNTITLED_MAX_PT && column.filter(({ sized }) => sized).length <= column.length / 2 && new Set(column.map(({ pens, dashes }) => `${pens.join()}/${dashes}`)).size >= OWN_LOOK * column.length && !leaveTheirColumn(model, column));
    return isLegend ? [{ x0: first.x0 - ALIGNED_PT, y0: first.y - first.height, x1: first.x1 + ALIGNED_PT, y1: last.y + last.height }] : [];
  });
  // A line that runs down a column, longer than its samples are apart, is the riser its branches leave.
  return boxes.filter((box) => !model.segmentGroup.some((group, id) => {
    const stroke = at(id), top = Math.max(Math.min(stroke.y0, stroke.y1), box.y0), bottom = Math.min(Math.max(stroke.y0, stroke.y1), box.y1);
    return !model.groups[group].hidden && bottom - top > (box.y1 - box.y0) / 2 && segmentLength(stroke) > SAMPLE_MIN_PT
      && Math.min(stroke.x0, stroke.x1) <= box.x1 && Math.max(stroke.x0, stroke.x1) >= box.x0;
  }));
}

/** Whether most lines of a column go on, in their own pen, past the end they do not name: pipes, cut there by nothing. */
function leaveTheirColumn(model: PageModel, column: readonly Row[]): boolean {
  const at = readStrokes(model), going = new Set<Row>(), pens = new Set(column.flatMap((row) => row.pens));
  model.segmentStyle.forEach((style, id) => {
    if (!pens.has(style) || model.segmentNearWhite[id]) return;
    const stroke = at(id);
    if (segmentLength(stroke) <= SAMPLE_MIN_PT) return;
    for (const row of column) {
      if (going.has(row) || !row.pens.includes(style)) continue;
      const ends = [{ x: stroke.x0, y: stroke.y0 }, { x: stroke.x1, y: stroke.y1 }], near = ends.findIndex((end) => Math.hypot(end.x - row.x0, end.y - row.y) <= LEAVES_PT + row.height / 2);
      if (near >= 0 && (ends[1 - near].x < row.x0 - LEAVES_PT || Math.abs(ends[1 - near].y - row.y) > row.height)) going.add(row);
    }
  });
  return going.size > column.length / 2;
}
