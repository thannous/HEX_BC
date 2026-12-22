import { afterEach, expect, it, vi } from "vitest";

import * as frames from "./count-mark-geometry-server";
import { packInk } from "./count-marks-symbol-bits";
import * as reader from "./count-marks-symbol-reader-server";
import { countPageGeometry } from "./count-marks-view";
import { fictionalStrokesPage } from "./identical-symbols-dense.test-utils";
import { wallOpenings } from "./identical-symbols-openings";
import { identicalSymbolPages } from "./identical-symbols-pages";
import { scanFrame } from "./identical-symbols-scan";
import * as extraction from "./vectors/extraction";

afterEach(() => vi.restoreAllMocks());

const width = 280, height = 230;
const point = (x: number, y: number) => ({ x: (x + 0.5) / width, y: (y + 0.5) / height });
const image = (pixel: (x: number, y: number) => boolean) => ({
  width, height, ink: Uint8Array.from({ length: width * height }, (_, i) => Number(pixel(i % width, Math.floor(i / width)))),
});

it.each([[20, 0], [24, 0], [24, 2], [24, -2]])("rejects a %d px grid scanned at %d degrees", (step, degrees) => {
  const c = Math.cos(degrees * Math.PI / 180), s = Math.sin(degrees * Math.PI / 180);
  const line = (d: number) => Math.round(d + step / 2) % step === 0;
  const page = image((x, y) => x >= 16 && x < width - 16 && y >= 16 && y < height - 16 &&
    (line((x - 76) * c + (y - 76) * s) || line((y - 76) * c - (x - 76) * s)));
  expect(scanFrame(page, point(76, 76))).toBeNull();
});

it("isolates compact ink in a packed raster and leaves specks, walls and page edges alone", () => {
  const page = image((x, y) => (x - 50) ** 2 + (y - 100) ** 2 <= 9 ** 2 || x === 100 || (x === 75 && y === 100));
  const packed = { ...page, ink: packInk(page.ink) };
  expect(scanFrame(packed, point(53, 98))).toEqual({ x0: 39 / width, x1: 62 / width, y0: 89 / height, y1: 112 / height });
  for (const x of [0, 75, 100, width - 1]) expect(scanFrame(packed, point(x, 100))).toBeNull();
});

function scan(raster: ReturnType<typeof image>) {
  const geometry = countPageGeometry({ viewBox: [0, 0, width, height], rotation: 0, userUnit: 1 });
  vi.spyOn(frames, "countMarkPageFrames").mockResolvedValue([{ page: 1, geometry }]);
  vi.spyOn(extraction, "extractVectorPageForZones").mockResolvedValue({
    ...fictionalStrokesPage([], { width, height }),
    counts: { operators: 1, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 1, imageCoverage: 1 },
  });
  const render = vi.spyOn(reader, "rasterPageRead").mockResolvedValue({ raster, edge: reader.RENDER_EDGE });
  const pages = identicalSymbolPages(), load = vi.fn(async () => Uint8Array.of(1));
  const tap = (x: number, y: number) => pages.find("scan", { jobId: "test", planFileId: "scan", page: 1,
    at: { ...point(x, y), tolerance: 0.01 } }, 1, performance.now() + 60_000, new AbortController().signal, load);
  return { tap, render, load };
}

it("reuses the scan across taps and only returns repeated openings, with the tapped one first", async () => {
  const { tap, render, load } = scan(image((x, y) => [50, 180].some(cx => {
    const dx = Math.abs(x - cx), dy = Math.abs(y - 70);
    return dx <= 9 && dy <= 19 && (dx >= 7 || dy >= 17);
  }) || (x - 70) ** 2 + (y - 160) ** 2 <= 9 ** 2));
  const result = await tap(185, 68);
  expect(result.status).toBe("raster");
  expect(result.occurrences.map(o => Math.floor(width * (o.box.x0 + o.box.x1) / 2))).toEqual([180, 50]);
  for (const [x, y] of [[70, 160], [100, 100]]) {
    expect(await tap(x, y)).toMatchObject({ status: "raster", example: null, occurrences: [] });
  }
  expect(render).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledOnce();
});

// Two narrow strips in a continuous wall. The centre stroke belongs to the wall's
// connected component. A tap can land on either the stroke or the faded paper.
function windowInWall(x: number, y: number, halfSpan = 21) {
  const depth = Math.abs(y);
  return depth <= 7 && (Math.abs(x) > halfSpan || depth <= 1 || depth >= 5);
}

it("finds the two orientations of a wall opening on the same scan without counting uncertain repeats", async () => {
  const raster = image((x, y) => windowInWall(x - 60, y - 52) || windowInWall(y - 154, x - 203, 22)
    || windowInWall(x - 65, y - 204, 32) || (x === 69 && y === 49));
  const { tap, render, load } = scan(raster);
  for (const [x, y, expected] of [[60, 52, 60], [50, 49, 60], [203, 154, 203]]) {
    const result = await tap(x, y);
    expect(result.status).toBe("raster");
    expect(result.occurrences.map(o => o.doubts)).toEqual([undefined, ["stroke"]]);
    expect(result.example).toEqual(result.occurrences[0].box);
    const box = result.occurrences[0].box;
    expect(Math.floor((box.x0 + box.x1) * width / 2)).toBe(expected);
  }
  expect((await tap(98, 52)).occurrences).toEqual([]);
  expect(render).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledOnce();
});

it("compares the two spans symmetrically regardless of which opening was tapped", async () => {
  const { tap } = scan(image((x, y) => windowInWall(x - 60, y - 52, 19) || windowInWall(x - 60, y - 158, 22)));
  const small = await tap(60, 52), large = await tap(60, 158);
  expect(small.occurrences).toHaveLength(2);
  expect(large.occurrences.map(o => o.box)).toEqual([small.occurrences[1].box, small.example]);
});

it("rejects a lone opening, thin ruled lines, a single slot and an interrupted jamb", async () => {
  const page = image((x, y) => {
    if (y < 64) return windowInWall(x - 110, y - 36);
    if (y < 120) return x >= 132 ? y === 87 || y === 93 : windowInWall(x - 110, y - 90);
    if (y < 170) return [138, 145, 152].includes(y) || x === 88 || x === 132;
    return Math.abs(y - 201) <= 7 && (Math.abs(x - 110) > 21 || Math.abs(y - 201) >= 5);
  });
  for (const y of [36, 90, 145, 201]) expect(await wallOpenings(page, point(110, y), () => false)).toBeNull();
});

it.each([[36, 6], [40, 8]])("never turns a heavy %d × %d schedule grid into wall openings", async (w, h) => {
  const { tap } = scan(image((x, y) => x >= 16 && x < width - 16 && y >= 16 && y < height - 16 &&
    ((x - 16) % w < 4 || (y - 16) % h < 2)));
  expect(await tap(108, 65)).toEqual({ status: "raster", example: null, occurrences: [] });
});

it("stops a packed scan between slices without returning unverified results", async () => {
  const raster = image((x, y) => windowInWall(x - 60, y - 52) || windowInWall(x - 80, y - 180));
  let aborted = false;
  const pending = wallOpenings({ ...raster, ink: packInk(raster.ink) }, point(60, 52), () => aborted);
  aborted = true;
  expect(await pending).toBe("limited");
});
