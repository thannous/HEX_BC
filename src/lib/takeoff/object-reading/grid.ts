import { pointsToMetres, type Box, type Point } from "@/lib/takeoff/vectors/geometry";
import { OBJECT_READER } from "./reader";

/**
 * A sheet cut into the zones an image model reads: equal frames, edge to edge, each shown with a margin around it. An
 * object belongs to the zone that holds its centre. Frames and masks are in the displayed page, normalised to 0..1 from
 * its top left. Pure: the screen draws the zones it will send with the same rule.
 */

export type NormalBox = readonly [x0: number, y0: number, x1: number, y1: number];
/** The displayed page, in points. */
export type PageSize = { width: number; height: number };
/** A part of the sheet drawn at one scale: the whole page, or a retained frame. */
export type ReadingArea = { box: NormalBox; denominator: number };
/** `masked`: the masks cover the whole frame, nothing of it is sent. */
export type ReadingTile = { tile: number; frame: NormalBox; denominator: number; masked: boolean };

/** Beyond it the sheet is not cut at all: a scale read wrong would make millions of zones. */
const MAX_CELLS = 5_000;

export const WHOLE_PAGE: NormalBox = [0, 0, 1, 1];

/** What of a frame no mask covers, as boxes that do not overlap. */
function uncovered(frame: NormalBox, masks: readonly NormalBox[]) {
  let left: NormalBox[] = [frame];
  for (const [mx0, my0, mx1, my1] of masks) {
    left = left.flatMap(([x0, y0, x1, y1]) => {
      const [ix0, iy0, ix1, iy1] = [Math.max(x0, mx0), Math.max(y0, my0), Math.min(x1, mx1), Math.min(y1, my1)];
      if (ix0 >= ix1 || iy0 >= iy1) return [[x0, y0, x1, y1] as const];
      return ([[x0, y0, x1, iy0], [x0, iy1, x1, y1], [x0, iy0, ix0, iy1], [ix1, iy0, x1, iy1]] as const)
        .filter((box) => box[2] > box[0] && box[3] > box[1]);
    });
  }
  return left;
}

const cells = (metres: number) => Math.max(1, Math.ceil(metres / OBJECT_READER.frameM - 1e-6));

/** The zones of a sheet, area by area, row by row; or their number when there are too many to read. */
export function readingGrid(page: PageSize, areas: readonly ReadingArea[], masks: readonly NormalBox[] = []):
  { status: "ready"; tiles: ReadingTile[] } | { status: "too_many"; zones: number } {
  const grids = areas.map(({ box: [x0, y0, x1, y1], denominator }) => ({
    columns: cells(pointsToMetres((x1 - x0) * page.width, denominator)), rows: cells(pointsToMetres((y1 - y0) * page.height, denominator)),
  }));
  const total = grids.reduce((sum, { columns, rows }) => sum + columns * rows, 0);
  if (total > MAX_CELLS) return { status: "too_many", zones: total };
  const tiles: ReadingTile[] = [];
  for (const [index, { box: [x0, y0, x1, y1], denominator }] of areas.entries()) {
    const { columns, rows } = grids[index];
    // Neighbours share the very same number: no gap, no overlap. The last edge is the area's own.
    const edges = (from: number, to: number, count: number) => Array.from({ length: count + 1 }, (_, i) => (i === count ? to : from + ((to - from) * i) / count));
    const xs = edges(x0, x1, columns), ys = edges(y0, y1, rows);
    for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
      const frame: NormalBox = [xs[column], ys[row], xs[column + 1], ys[row + 1]];
      tiles.push({ tile: tiles.length, frame, denominator, masked: uncovered(frame, masks).length === 0 });
    }
  }
  const zones = tiles.filter((tile) => !tile.masked).length;
  return zones > OBJECT_READER.maxTiles ? { status: "too_many", zones } : { status: "ready", tiles };
}

/** A picture of the page: its box and its frame in points, its size, and where the frame lies in its pixels. */
export type TilePicture = { box: Box; frame: Box; scale: number; width: number; height: number; framePx: NormalBox };

const pageBox = ([x0, y0, x1, y1]: NormalBox, { width, height }: PageSize): Box => ({ x0: x0 * width, y0: y0 * height, x1: x1 * width, y1: y1 * height });

function pictureOf(frame: Box, scale: number, marginPx: number): TilePicture {
  const margin = marginPx / scale;
  const box = { x0: frame.x0 - margin, y0: frame.y0 - margin, x1: frame.x1 + margin, y1: frame.y1 + margin };
  return { box, frame, scale, width: Math.round((box.x1 - box.x0) * scale), height: Math.round((box.y1 - box.y0) * scale),
    framePx: [marginPx, marginPx, marginPx + (frame.x1 - frame.x0) * scale, marginPx + (frame.y1 - frame.y0) * scale] };
}

/** The picture of a zone: its frame and one real metre around it, a real metre always as large. */
export function tilePicture({ frame, denominator }: Pick<ReadingTile, "frame" | "denominator">, page: PageSize): TilePicture {
  return pictureOf(pageBox(frame, page), OBJECT_READER.pxPerM * pointsToMetres(1, denominator), OBJECT_READER.marginM * OBJECT_READER.pxPerM);
}

/** The picture of an example: at the zones' size, smaller when its box is too large for `exampleEdgePx`. */
export function examplePicture(box: NormalBox, denominator: number, page: PageSize): TilePicture {
  const frame = pageBox(box, page);
  const scale = OBJECT_READER.pxPerM * pointsToMetres(1, denominator), marginPx = OBJECT_READER.exampleMarginM * OBJECT_READER.pxPerM;
  const side = Math.max(frame.x1 - frame.x0, frame.y1 - frame.y0) * scale + 2 * marginPx;
  const ratio = Math.min(1, OBJECT_READER.exampleEdgePx / side);
  return pictureOf(frame, scale * ratio, marginPx * ratio);
}

/** A point of a picture, in the displayed page (0..1). It may lie outside the frame. */
export function pointOnPage({ x, y }: Point, framePx: NormalBox, frame: NormalBox): Point {
  const along = (value: number, from: number, to: number, start: number, end: number) => start + ((value - from) / (to - from)) * (end - start);
  return { x: along(x, framePx[0], framePx[2], frame[0], frame[2]), y: along(y, framePx[1], framePx[3], frame[1], frame[3]) };
}

/** The same point in the picture's pixels. */
export function pointOnPicture(point: Point, framePx: NormalBox, frame: NormalBox): Point {
  return pointOnPage(point, frame, framePx);
}

/** The zone that holds a point: a point on a border belongs to the zone after it, on the area's edge to the last one. */
export function tileAt<T extends { frame: NormalBox }>(point: Point, tiles: readonly T[]): T | null {
  const inside = (closed: boolean) => tiles.find(({ frame: [x0, y0, x1, y1] }) => point.x >= x0 && point.y >= y0
    && (point.x < x1 || (closed && point.x === x1)) && (point.y < y1 || (closed && point.y === y1)));
  return inside(false) ?? inside(true) ?? null;
}
