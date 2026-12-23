import { describe, expect, it } from "vitest";

import { examplePicture, pointOnPage, pointOnPicture, readingGrid, tileAt, tilePicture, WHOLE_PAGE, type PageSize, type ReadingTile } from "./grid";
import { OBJECT_READER } from "./reader";
import { MM_PER_POINT, pointsToMetres } from "@/lib/takeoff/vectors/geometry";

// How a sheet is cut. Ways it could lose or double an object, or send too much:
// - two zones leave a strip between them, or share one; a frame larger than what a model reads well;
// - a turned page is cut on its stored size and not on the displayed one;
// - two parts of a sheet at two scales are shown at two sizes, or one covers the other;
// - a point goes to another place on its way to the picture and back;
// - a zone the masks cover entirely is sent, or one they cover in part is not;
// - a scale read wrong makes thousands of zones, or a large site plan does, masked but for its building.

const page = (widthMm: number, heightMm: number): PageSize => ({ width: widthMm / MM_PER_POINT, height: heightMm / MM_PER_POINT });
const A0 = page(1189, 841), A1 = page(841, 594);
const ready = (...args: Parameters<typeof readingGrid>): ReadingTile[] => {
  const grid = readingGrid(...args);
  if (grid.status !== "ready") throw new Error(`${grid.zones} zones`);
  return grid.tiles;
};
const metres = ({ frame: [x0, y0, x1, y1], denominator }: ReadingTile, { width, height }: PageSize) =>
  [pointsToMetres((x1 - x0) * width, denominator), pointsToMetres((y1 - y0) * height, denominator)];

describe("the zones of a sheet", () => {
  it.each([["A0 lying", A0, 48], ["A0 turned", { width: A0.height, height: A0.width }, 48], ["A1 lying", A1, 24]])(
    "cuts an %s at 1:50 in equal frames that cover it exactly", (_, size, count) => {
      const tiles = ready(size, [{ box: WHOLE_PAGE, denominator: 50 }]);
      expect(tiles).toHaveLength(count);
      expect(tiles.map(({ tile }) => tile)).toEqual(tiles.map((_tile, index) => index));
      for (const tile of tiles) for (const side of metres(tile, size)) {
        expect(side).toBeLessThanOrEqual(OBJECT_READER.frameM + 1e-6);
        expect(side).toBeGreaterThan(OBJECT_READER.frameM / 2);
      }
      expect(tiles.reduce((sum, { frame: [x0, y0, x1, y1] }) => sum + (x1 - x0) * (y1 - y0), 0)).toBeCloseTo(1, 9);
      // Every place of the page, its very edges and the borders included, belongs to one zone.
      const places = [0, 0.125, 0.25, 1 / 3, 0.5, 0.777, 1];
      for (const x of places) for (const y of places) expect(tileAt({ x, y }, tiles)).not.toBeNull();
      const borders = new Set(tiles.flatMap(({ frame: [x0, , x1] }) => [x0, x1]));
      expect(borders.size).toBe(new Set(tiles.map(({ frame }) => frame[0])).size + 1);
    });

  it("gives a point on a border to the zone after it, and one on the last edge to the last zone", () => {
    const tiles = ready(A1, [{ box: WHOLE_PAGE, denominator: 50 }]);
    const [, second] = tiles;
    expect(tileAt({ x: second.frame[0], y: 0.1 }, tiles)).toBe(second);
    expect(tileAt({ x: 1, y: 1 }, tiles)).toBe(tiles.at(-1));
    expect(tileAt({ x: 1.01, y: 0.5 }, tiles)).toBeNull();
  });

  it("cuts each part of a sheet at its own scale and shows a real metre at one size", () => {
    const tiles = ready(A0, [{ box: [0, 0, 0.6, 1], denominator: 50 }, { box: [0.65, 0.1, 0.95, 0.4], denominator: 20 }]);
    const fifty = tiles.filter(({ denominator }) => denominator === 50), twenty = tiles.filter(({ denominator }) => denominator === 20);
    expect([fifty.length, twenty.length]).toEqual([5 * 6, 1]);
    expect(tileAt({ x: 0.62, y: 0.5 }, tiles)).toBeNull();
    for (const tile of [fifty[0], twenty[0]]) {
      const picture = tilePicture(tile, A0), [width] = metres(tile, A0);
      expect((picture.framePx[2] - picture.framePx[0]) / width).toBeCloseTo(OBJECT_READER.pxPerM, 6);
      expect(picture.framePx[0]).toBe(OBJECT_READER.pxPerM * OBJECT_READER.marginM);
    }
  });

  it("leaves out a zone the masks cover, together or alone, and keeps one they cover in part", () => {
    const all = ready(A1, [{ box: WHOLE_PAGE, denominator: 50 }]), [first, second] = all;
    const [x0, y0, x1, y1] = first.frame, middle = (x0 + x1) / 2;
    const frames = (masks: Parameters<typeof readingGrid>[2]) => ready(A1, [{ box: WHOLE_PAGE, denominator: 50 }], masks).map(({ frame }) => frame);
    expect(frames([[x0, y0, middle, y1], [middle - 0.01, y0, x1, y1]])).toEqual(all.slice(1).map(({ frame }) => frame));
    expect(frames([[x0, y0, middle, y1], [middle + 0.001, y0, x1, y1]])).toHaveLength(all.length);
    expect(frames([[0, 0, 1, second.frame[3]]])).toEqual(all.slice(6).map(({ frame }) => frame));
  });

  it("holds the zones to read and no other of a site plan masked but for its building", () => {
    const [x0, y0, x1, y1] = [0.4, 0.4, 0.5, 0.5];
    const tiles = ready(A0, [{ box: WHOLE_PAGE, denominator: 500 }], [[0, 0, 1, y0], [0, y1, 1, 1], [0, y0, x0, y1], [x1, y0, 1, y1]]);
    // Of 79 x 56: more than what is read back at once from the database, and than one drawing can be asked about.
    expect(tiles).toHaveLength(9 * 6);
    expect(tiles.map(({ tile }) => tile)).toEqual(tiles.map((_, index) => index));
    expect(tileAt({ x: 0.45, y: 0.45 }, tiles)).not.toBeNull();
  });

  it("refuses a sheet of too many zones, unless its masks bring it back under the limit", () => {
    const area = { box: WHOLE_PAGE, denominator: 100 };
    expect(readingGrid(A0, [area])).toEqual({ status: "too_many", zones: 16 * 12 });
    expect(readingGrid(A0, [area], [[0.5, 0, 1, 1]])).toMatchObject({ status: "ready" });
    // A scale read wrong: counted, never laid out.
    expect(readingGrid(A0, [{ ...area, denominator: 1_000_000 }])).toMatchObject({ status: "too_many" });
  });
});

describe("a point between the page and its picture", () => {
  it("comes back within a pixel, and may lie outside the frame", () => {
    for (const tile of ready(A0, [{ box: WHOLE_PAGE, denominator: 50 }])) {
      const { framePx, width, height } = tilePicture(tile, A0);
      expect(Math.max(width, height)).toBeLessThanOrEqual(3_200);
      for (const pixel of [{ x: 0, y: 0 }, { x: framePx[0], y: framePx[1] }, { x: 1_234, y: 987 }, { x: width, y: height }]) {
        const point = pointOnPage(pixel, framePx, tile.frame), back = pointOnPicture(point, framePx, tile.frame);
        expect(Math.hypot(back.x - pixel.x, back.y - pixel.y)).toBeLessThan(0.01);
        // The scale of the picture says the same place: one point of the page is `scale` pixels.
        const { box, scale } = tilePicture(tile, A0);
        expect(Math.abs((point.x * A0.width - box.x0) * scale - pixel.x)).toBeLessThan(1);
        expect(Math.abs((point.y * A0.height - box.y0) * scale - pixel.y)).toBeLessThan(1);
      }
    }
  });
});

it("shows an example at the zones' size, smaller when its box is too large for one picture", () => {
  const metre = 1 / pointsToMetres(1, 50);
  const box = (side: number) => [100 / A0.width, 100 / A0.height, (100 + side * metre) / A0.width, (100 + side * metre) / A0.height] as const;
  const small = examplePicture(box(0.5), 50, A0), large = examplePicture(box(4), 50, A0);
  expect([small.width, small.height, Math.round(small.framePx[2] - small.framePx[0])]).toEqual([471, 471, 157]);
  expect([large.width, large.height]).toEqual([OBJECT_READER.exampleEdgePx, OBJECT_READER.exampleEdgePx]);
  expect(large.scale).toBeLessThan(small.scale);
});
