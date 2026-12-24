import { isAirNetwork } from "@/lib/takeoff/trade-keys";
import { isMarked, isMeasuredNetwork, type GroupClass } from "@/lib/takeoff/vectors/classify";
import { isGrey, isMidGrey } from "@/lib/takeoff/vectors/colors";
import { distanceToSegment, segmentLength, SegmentIndex, type Point } from "@/lib/takeoff/vectors/geometry";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";

/** Least share of a layer's ink in colour that makes a coloured layer of it, not a grey one with a few symbols. */
const COLOURED_LAYER = 0.1;
/** Strokes this near to one another are one drawing; the largest side of a symbol, and of the leader or the underline of a label (pt). */
const APART_PT = 12, SYMBOL_PT = 40, LABEL_PT = 150;

/** The strokes, among `ids`, of the symbols, leaders and underlines that stand alone: no pipe, whatever their colour. */
function marksOf(model: PageModel, ids: readonly number[]): number[] {
  const at = readStrokes(model), { texts, width } = model.extraction, squares = new Map<string, number[]>(), seen = new Set<number>();
  const written = new SegmentIndex(texts.map(({ x, y, width: long, angle }) => ({ x0: x, y0: y, x1: x + long * Math.cos(angle), y1: y + long * Math.sin(angle) })), Math.max(width, 1));
  const squaresOf = (id: number): Array<[number, number]> => {
    const { x0, y0, x1, y1 } = at(id), steps = Math.max(1, Math.ceil((2 * segmentLength(at(id))) / APART_PT));
    return Array.from({ length: steps + 1 }, (_, k) => [Math.floor((x0 + (k / steps) * (x1 - x0)) / APART_PT), Math.floor((y0 + (k / steps) * (y1 - y0)) / APART_PT)]);
  };
  for (const id of ids) for (const square of squaresOf(id)) {
    const key = square.join(), there = squares.get(key);
    if (there) there.push(id); else squares.set(key, [id]);
  }
  return ids.flatMap((first) => {
    if (seen.has(first)) return [];
    const drawing = [first], ends: Point[] = [];
    let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
    seen.add(first);
    for (const id of drawing) {
      const { x0, y0, x1, y1 } = at(id);
      ends.push({ x: x0, y: y0 }, { x: x1, y: y1 });
      left = Math.min(left, x0, x1); right = Math.max(right, x0, x1); low = Math.min(low, y0, y1); high = Math.max(high, y0, y1);
      for (const [column, row] of squaresOf(id)) for (let x = column - 1; x <= column + 1; x += 1) for (let y = row - 1; y <= row + 1; y += 1) {
        const key = `${x},${y}`;
        for (const other of squares.get(key) ?? []) if (!seen.has(other)) { seen.add(other); drawing.push(other); }
        squares.delete(key);
      }
    }
    const side = Math.max(right - left, high - low);
    const atText = () => ends.some((end) => written.near(end, 10).some((text) => distanceToSegment(end, written.segments[text]) <= texts[text].height));
    return side <= SYMBOL_PT || (side <= LABEL_PT && atText()) ? drawing : [];
  });
}

/**
 * The mid-grey styles of the layers drawn in colour: in its own layer, a sheet greys the networks of another lot, or those
 * that are there already, behind the ones it draws. Never pipe, as its near-white strokes. A grey network with coloured
 * symbols or labels is no such layer: where another layer of the sheet proves that grey, its length is held, to be checked
 * by a person, never dropped (an office may draw a new network in that grey). A pen whose network a member says is counted.
 */
export function fadedStyles(model: PageModel, classes: readonly GroupClass[]): { faded: Set<number>; held: Set<number> } {
  const { groups } = model.extraction, faded = new Set<number>(), held = new Set<number>();
  groups.forEach(({ layer, color }, style) => { if (layer !== null && isMidGrey(color)) faded.add(style); });
  if (faded.size === 0) return { faded, held };
  const at = readStrokes(model), ink = new Map([...faded].map((style) => [model.groupOf[style], { all: 0, coloured: [] as number[] }]));
  model.segmentStyle.forEach((style, id) => {
    const layer = ink.get(model.groupOf[style]);
    if (!layer || model.segmentNearWhite[id]) return;
    layer.all += segmentLength(at(id));
    if (!isGrey(groups[style].color)) layer.coloured.push(id);
  });
  const lengthOf = (ids: readonly number[]) => ids.reduce((sum, id) => sum + segmentLength(at(id)), 0);
  // Of a layer: whether a tenth of it is in colour, and whether that tenth is more than its symbols.
  const drawnIn = new Map([...ink].map(([group, { all, coloured }]) => {
    const least = COLOURED_LAYER * all, drawn = lengthOf(coloured), colour = drawn > 0 && drawn >= least;
    return [group, { colour, lines: colour && drawn - lengthOf(marksOf(model, coloured)) >= Math.max(least, 1) }];
  }));
  const of = (style: number) => drawnIn.get(model.groupOf[style])!;
  // The proof is the layer of a network of pipes, to lay or not: the grey of the walls, the dimensions, the ducts or the electricity
  // says nothing of the pipes, nor does that of a layer « démolition » or « existant » that names none.
  const ofNetwork = (style: number) => {
    const entry = classes[model.groupOf[style]], named = isMeasuredNetwork(entry) ? [entry.class] : isMarked(entry) ? entry.legendReviewNetworks ?? [] : [];
    return named.some((network) => !isAirNetwork(network));
  };
  const proven = new Set([...faded].filter((style) => of(style).lines && ofNetwork(style)).map((style) => groups[style].color));
  for (const style of faded) {
    if (of(style).lines) continue;
    faded.delete(style);
    // What a member says of a pen goes for its grey too: they pointed at it.
    if (of(style).colour && proven.has(groups[style].color) && classes[model.groupOf[style]].source !== "user") held.add(style);
  }
  return { faded, held };
}
