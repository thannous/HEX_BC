import { fitClaudeImage } from "@/lib/ai/access/claude-pricing";
import type { PdfPageCrop } from "@/lib/pdf/page-render-server";
import { boxContains, distance, distanceToSegment, emptyBox, extendBox, segmentEntersBox, segmentLength, SegmentIndex, type Box, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { CountedStroke, Piece } from "./pieces";
import { DRAWING_CHECK } from "./reader";

/**
 * Where the numbered drawing is shown: the whole sheet, then the places that hold the numbers, as large as their count allows.
 * Each picture stacks two views of one box: above, the sheet greyed with the counted strokes in colour, below, as printed. Pure.
 */
export type CheckView = Required<Pick<PdfPageCrop, "overlay">> & Pick<PdfPageCrop, "box" | "frame" | "scale"> & { width: number; height: number;
  /** The numbers written on it: none on the whole sheet, where they would hide the plan. */
  numbers: number[] };

/** Pixels for a point: the whole range tried for the places, and the most for the sheet. Under 1.6, a printed size is not readable. */
const SCALES = [4, 3.5, 3, 2.5, 2, 1.6];
/** One of the two views at its largest: 52 columns and 46 rows of 28 pixels, twice, are the 4 784 Claude reads at most. */
const PANEL = { width: 1_456, height: 1_288 };
/** The numbered length the places must show for a scale to do. */
const SHOWN = 0.97;
/**
 * The colours of a picture for Claude, not of the interface: far enough apart in hue, dark enough on the greyed sheet. And the
 * one of the counted strokes that have no number.
 */
const COLORS = ["rgb(230, 0, 45)", "rgb(0, 87, 255)", "rgb(0, 138, 46)", "rgb(200, 0, 200)", "rgb(232, 112, 0)", "rgb(0, 149, 160)",
  "rgb(122, 43, 224)", "rgb(138, 75, 0)"];
const UNASKED = "rgb(75, 85, 99)";
/** The width of the counted strokes, in pixels. From close by, thin enough to tell two strokes counted along one pipe. */
const WIDTH = { sheet: 4, place: 3 };
const LABEL = { height: 28, digit: 14, padding: 12, repeatPx: 520, most: 4 };
/** A window's cells: a place holds what falls in its inner 9 by 9, so that no number stands on its edge. */
const CELLS = 10;

type Sample = Point & { n: number; weight: number };

const samplesOf = (pieces: ReadonlyArray<Pick<Piece, "n" | "strokes">>, every: number): Sample[] => pieces.flatMap(({ n, strokes }) => strokes.flatMap(({ segment: s }) => {
  const length = segmentLength(s), count = Math.max(1, Math.round(length / every));
  return Array.from({ length: count }, (_, at) => ({ n, weight: length / count, x: s.x0 + ((s.x1 - s.x0) * (at + 0.5)) / count, y: s.y0 + ((s.y1 - s.y0) * (at + 0.5)) / count }));
}));

/** The windows of one size that hold the most length, each after the others, and the share of the length they hold. */
function windows(samples: readonly Sample[], scale: number) {
  const inner = CELLS - 1, column = ({ x }: Point) => Math.floor((x * scale * CELLS) / PANEL.width), row = ({ y }: Point) => Math.floor((y * scale * CELLS) / PANEL.height);
  const weightOf = (of: readonly Sample[]) => of.reduce((sum, { weight }) => sum + weight, 0);
  let left = [...samples];
  const held: Sample[][] = [];
  while (left.length > 0 && held.length < DRAWING_CHECK.maxPlaces) {
    const cells = new Map<string, { x: number; y: number; weight: number }>(), found = new Map<string, { x: number; y: number; weight: number }>();
    const add = (to: typeof cells, x: number, y: number, weight: number) => {
      const at = to.get(`${x} ${y}`);
      if (at) at.weight += weight;
      else to.set(`${x} ${y}`, { x, y, weight });
    };
    for (const sample of left) add(cells, column(sample), row(sample), sample.weight);
    // A cell is in every window that begins up to `inner` cells before it.
    for (const { x, y, weight } of cells.values()) for (let i = 0; i < inner; i += 1) for (let j = 0; j < inner; j += 1) add(found, x - i, y - j, weight);
    // Of windows that hold as much, the first one down the sheet.
    const best = [...found.values()].reduce((a, b) => (b.weight > a.weight + 1e-6 || (b.weight > a.weight - 1e-6 && (b.y - a.y || b.x - a.x) < 0) ? b : a));
    const inside = (sample: Sample) => column(sample) >= best.x && column(sample) < best.x + inner && row(sample) >= best.y && row(sample) < best.y + inner;
    held.push(left.filter(inside));
    left = left.filter((sample) => !inside(sample));
  }
  return { held, share: 1 - weightOf(left) / (weightOf(samples) || 1) };
}

/** A box around what a place holds, as large as the closest scale needs, kept on the sheet where it can be. */
function around(samples: readonly Sample[], size: { width: number; height: number }): Box {
  const box = emptyBox();
  for (const { x, y } of samples) extendBox(box, x, y);
  const side = (from: number, to: number, panel: number, end: number): [number, number] => {
    const length = Math.max(panel / SCALES[0], (to - from) * CELLS / (CELLS - 1)), start = (from + to - length) / 2;
    const kept = length >= end ? (end - length) / 2 : Math.max(0, Math.min(end - length, start));
    return [kept, kept + length];
  };
  const [x0, x1] = side(box.x0, box.x1, PANEL.width, size.width), [y0, y1] = side(box.y0, box.y1, PANEL.height, size.height);
  return { x0, y0, x1, y1 };
}

/** Two views of a box, one above the other, as large as Claude reads them whole. */
function stacked(box: Box) {
  const width = box.x1 - box.x0, height = box.y1 - box.y0, most = fitClaudeImage({ width, height: 2 * height }, SCALES[0]);
  // Both halves are rounded to a pixel: two of them are kept for it.
  const scale = most.scale * (1 - 2 / most.height);
  return { box, frame: box, scale, width: Math.ceil(width * scale), height: 2 * Math.ceil(height * scale) };
}

/** How near two strokes come: 0 where they cross. */
function gapOf(a: Segment, b: Segment) {
  const side = ({ x, y }: Point, { x0, y0, x1, y1 }: Segment) => Math.sign((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0));
  const from = ({ x0, y0 }: Segment) => ({ x: x0, y: y0 }), to = ({ x1, y1 }: Segment) => ({ x: x1, y: y1 });
  if (side(from(a), b) * side(to(a), b) < 0 && side(from(b), a) * side(to(b), a) < 0) return 0;
  return Math.min(distanceToSegment(from(a), b), distanceToSegment(to(a), b), distanceToSegment(from(b), a), distanceToSegment(to(b), a));
}

/** A colour for each number, not the one of the numbers beside it: in a crowd that needs them all, not the one of the closest. */
function colorsOf(pieces: readonly Piece[]) {
  const strokes = pieces.flatMap((piece, at) => piece.strokes.map(({ segment }) => ({ segment, at })));
  const index = new SegmentIndex(strokes.map(({ segment }) => segment), 0), chosen: number[] = [];
  pieces.forEach((piece, at) => {
    const near = new Map<number, number>();
    for (const { segment } of piece.strokes) for (const id of index.along(segment, 36)) {
      const { at: other, segment: beside } = strokes[id];
      if (other < at) near.set(other, Math.min(near.get(other) ?? Infinity, gapOf(segment, beside)));
    }
    const used = COLORS.map((_, color) => [...near].reduce((sum, [other, gap]) => sum + (chosen[other] === color ? 1 / (1 + gap) ** 2 : 0), 0));
    chosen.push(COLORS.map((_, turn) => (at + turn) % COLORS.length).reduce((best, color) => (used[color] < used[best] ? color : best)));
  });
  return new Map(pieces.map(({ n }, at) => [n, COLORS[chosen[at]]]));
}

/** The numbers written beside their strokes, on none of them where there is room, and never one over another. The shortest pieces choose first. */
function labelsOf({ box, scale, width, height }: ReturnType<typeof stacked>, samples: readonly Sample[], inked: readonly Point[], colors: ReadonlyMap<number, string>) {
  const at = ({ x, y }: Point) => ({ x: (x - box.x0) * scale, y: (y - box.y0) * scale }), grid = 8, ink = new Set<number>();
  for (const point of inked) { const { x, y } = at(point); ink.add(Math.floor(y / grid) * 10_000 + Math.floor(x / grid)); }
  const own = new Map<number, Point[]>();
  for (const sample of samples) {
    const points = own.get(sample.n);
    if (points) points.push(at(sample));
    else own.set(sample.n, [at(sample)]);
  }
  const placed: Box[] = [], labels: CheckView["overlay"]["labels"] = [];
  const free = (n: number, anchors: readonly Point[]) => {
    const w = String(n).length * LABEL.digit + LABEL.padding, h = LABEL.height;
    let best: { cost: number; box: Box; to: Point } | null = null;
    for (const to of anchors) for (const radius of [30, 48, 76, 120]) for (let turn = 0; turn < 8; turn += 1) {
      const x = to.x + Math.cos((turn * Math.PI) / 4) * (radius + w / 4) - w / 2, y = to.y + Math.sin((turn * Math.PI) / 4) * radius - h / 2, label = { x0: x, y0: y, x1: x + w, y1: y + h };
      if (x < 2 || y < 2 || label.x1 > width - 2 || label.y1 > height / 2 - 4) continue;
      if (placed.some((other) => other.x0 < label.x1 + 3 && other.x1 > label.x0 - 3 && other.y0 < label.y1 + 3 && other.y1 > label.y0 - 3)) continue;
      let cost = radius / 20;
      for (let i = Math.floor(x / grid); i <= label.x1 / grid; i += 1) for (let j = Math.floor(y / grid); j <= label.y1 / grid; j += 1) cost += Number(ink.has(j * 10_000 + i));
      if (!best || cost < best.cost) best = { cost, box: label, to };
    }
    return best;
  };
  const back = ({ x, y }: Point) => ({ x: box.x0 + x / scale, y: box.y0 + y / scale });
  for (const [n, points] of [...own].sort((a, b) => a[1].length - b[1].length || a[0] - b[0])) {
    const written: Point[] = [];
    for (let left = [...points]; left.length > 0 && written.length < LABEL.most;) {
      const step = Math.max(1, Math.floor(left.length / 16)), found = free(n, left.filter((_, index) => index % step === 0));
      if (!found) break;
      placed.push(found.box);
      written.push(found.to);
      const from = back({ x: found.box.x0, y: found.box.y0 }), to = back({ x: found.box.x1, y: found.box.y1 });
      labels.push({ text: String(n), color: colors.get(n)!, box: { x0: from.x, y0: from.y, x1: to.x, y1: to.y }, to: back(found.to) });
      left = left.filter((point) => written.every((other) => distance(point, other) > LABEL.repeatPx));
    }
  }
  return labels;
}

/**
 * The sheet, then its places, with the pieces they show. A piece that no place shows is on no picture's list, and is not to be
 * asked about. `numbers` are written in the order of the pieces.
 */
export function checkViews(size: { width: number; height: number }, strokes: readonly CountedStroke[], pieces: readonly Piece[]): [CheckView, ...CheckView[]] {
  const samples = samplesOf(pieces, 4), numbered = new Set(pieces.flatMap((piece) => piece.strokes)), colors = colorsOf(pieces);
  let places = windows(samples, SCALES[0]);
  for (const scale of SCALES.slice(1)) if (places.share < SHOWN) places = windows(samples, scale);
  const others = strokes.filter((stroke) => !numbered.has(stroke));
  const within = (of: readonly CountedStroke[], box: Box) => of.flatMap(({ segment }) => (segmentEntersBox(segment.x0, segment.y0, segment.x1, segment.y1, box) ? [segment] : []));
  // The longest first: a short piece is drawn over them.
  const drawn = (box: Box, widthPx: number) => [{ color: UNASKED, widthPx: WIDTH.place, lines: within(others, box) },
    ...pieces.map((piece) => ({ color: colors.get(piece.n)!, widthPx, lines: within(piece.strokes, box) }))].filter(({ lines }) => lines.length > 0);
  const inked = [...samples, ...samplesOf([{ n: 0, strokes: others }], 4)];
  const sheet = stacked({ x0: 0, y0: 0, x1: size.width, y1: size.height });
  return [{ ...sheet, overlay: { strokes: drawn(sheet.box, WIDTH.sheet), labels: [] }, numbers: [] }, ...places.held.map((held) => {
    const view = stacked(around(held, size)), seen = samples.filter((sample) => boxContains(view.box, sample));
    const labels = labelsOf(view, seen, inked.filter((point) => boxContains(view.box, point)), colors);
    return { ...view, overlay: { strokes: drawn(view.box, WIDTH.place), labels }, numbers: [...new Set(labels.map(({ text }) => Number(text)))].sort((a, b) => a - b) };
  })];
}
