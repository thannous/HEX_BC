import { afterEach, expect, it, vi } from "vitest";

import * as frames from "./count-mark-geometry-server";
import { packInk } from "./count-marks-symbol-bits";
import * as reader from "./count-marks-symbol-reader-server";
import { countPageGeometry } from "./count-marks-view";
import { fictionalStrokesPage } from "./identical-symbols-dense.test-utils";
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

it("reuses the scan across taps and only returns repeated openings, with the tapped one first", async () => {
  const geometry = countPageGeometry({ viewBox: [0, 0, width, height], rotation: 0, userUnit: 1 });
  vi.spyOn(frames, "countMarkPageFrames").mockResolvedValue([{ page: 1, geometry }]);
  vi.spyOn(extraction, "extractVectorPageForZones").mockResolvedValue({
    ...fictionalStrokesPage([], { width, height }),
    counts: { operators: 1, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 1, imageCoverage: 1 },
  });
  const raster = image((x, y) => [50, 180].some(cx => {
    const dx = Math.abs(x - cx), dy = Math.abs(y - 70);
    return dx <= 9 && dy <= 19 && (dx >= 7 || dy >= 17);
  }) || (x - 70) ** 2 + (y - 160) ** 2 <= 9 ** 2);
  const render = vi.spyOn(reader, "rasterPageRead").mockResolvedValue({ raster, edge: reader.RENDER_EDGE });
  const pages = identicalSymbolPages(), load = vi.fn(async () => Uint8Array.of(1));
  const tap = (x: number, y: number) => pages.find("scan", { jobId: "test", planFileId: "scan", page: 1,
    at: { ...point(x, y), tolerance: 0.01 } }, 1, performance.now() + 15_000, new AbortController().signal, load);
  const result = await tap(185, 68);
  expect(result.status).toBe("raster");
  expect(result.occurrences.map(o => Math.floor(width * (o.box.x0 + o.box.x1) / 2))).toEqual([180, 50]);
  for (const [x, y] of [[70, 160], [100, 100]]) {
    expect(await tap(x, y)).toMatchObject({ status: "raster", example: null, occurrences: [] });
  }
  expect(render).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledOnce();
});
