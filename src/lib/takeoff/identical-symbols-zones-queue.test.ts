import { afterEach, expect, it, vi } from "vitest";

import * as frames from "./count-mark-geometry-server";
import * as reader from "./count-marks-symbol-reader-server";
import { countPageGeometry } from "./count-marks-view";
import type { IdenticalSymbolsRequest } from "./identical-symbols-contracts";
import { identicalSymbolPages } from "./identical-symbols-pages";
import * as zones from "./identical-symbols-zones";
import * as extraction from "./vectors/extraction";
import type { Point } from "./vectors/geometry";

afterEach(() => vi.restoreAllMocks());

const turn = () => new Promise<void>(resolve => setImmediate(resolve));

function mixedSheet(limited = false) {
  const geometry = countPageGeometry({ viewBox: [0, 0, 1600, 900], rotation: 0, userUnit: 1 });
  vi.spyOn(frames, "countMarkPageFrames").mockResolvedValue([{ page: 1, geometry }]);
  // Force the compact branch without allocating hundreds of thousands of paths.
  vi.spyOn(extraction, "extractVectorPageForZones").mockResolvedValue({
    page: 1, pages: 1, width: geometry.width, height: geometry.height, userUnit: 1, rotate: 0,
    layers: [], groups: [{ layer: null, color: "#000000", width: 1, dash: null }], texts: [],
    pathRuns: Uint32Array.of(0, 1, 2, 0), pathCount: 1, points: Float32Array.of(400, 400, 700, 400),
    counts: { operators: 2, strokePaths: 1, fillPaths: 0, clipPaths: 0, images: 1, imageCoverage: 0.2 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  });
  const find = vi.fn<Awaited<ReturnType<typeof zones.symbolZones>>["find"]>().mockResolvedValue(null);
  const onInstallation = ({ x, y }: Point) => !(x > 950 && x < 1050 && y > 490 && y < 590);
  const index = { weight: 100, find, onInstallation, limited };
  vi.spyOn(zones, "symbolZones").mockResolvedValue(index);
  const load = vi.fn(async () => Uint8Array.of(1));
  const pages = identicalSymbolPages();
  const search = (selection: Pick<IdenticalSymbolsRequest, "box" | "at">, signal = new AbortController().signal) =>
    pages.find("mixed", {
      jobId: "f0000000-0000-4000-8000-000000000001", planFileId: "c0000000-0000-4000-8000-000000000001",
      page: 1, ...selection,
    }, 1, performance.now() + 15_000, signal, load);
  return { find, search, load };
}

it.each([false, true])("keeps the zone legend in sheet points when a mixed page falls back to pixels (limited: %s)", async limited => {
  const { search, find } = mixedSheet(limited);
  const width = 160, height = 90, ink = new Uint8Array(width * height);
  // The framed symbol is on the installation. Its twin, centred at (1000, 540) pt, is in the legend.
  for (const [left, top] of [[0, 0], [80, 42]]) {
    for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) {
      if (!x || x === 39 || !y || y === 23) ink[(top + y) * width + left + x] = 1;
    }
  }
  vi.spyOn(reader, "rasterPageRead").mockResolvedValue({ raster: { width, height, ink }, edge: reader.RENDER_EDGE });
  const answer = await search({ box: { x0: 0, y0: 0, x1: 41 / width, y1: 25 / height } });
  expect(find).toHaveBeenCalledOnce();
  expect(answer.status).toBe(limited ? "limited" : "raster");
  expect(answer.occurrences.map(hit => [hit.box.x0, hit.legend])).toEqual([[0, false], [0.5, true]]);
});

it("releases a cancelled tap while the same page is still matching and skips its queued search", async () => {
  const { search, find, load } = mixedSheet();
  const held = Promise.withResolvers<void>();
  const hit = { status: "vector" as const, example: null, occurrences: [] };
  find.mockResolvedValue(hit).mockImplementationOnce(async () => { await held.promise; return hit; });
  const tap = (x: number, signal?: AbortSignal) => search({ at: { x, y: 0.4, tolerance: 0.01 } }, signal);
  const first = tap(0.1);
  try {
    await turn();
    expect(find).toHaveBeenCalledOnce();
    const controller = new AbortController();
    const second = tap(0.2, controller.signal);
    await turn();
    expect(find).toHaveBeenCalledOnce();
    controller.abort();
    expect(await Promise.race([second, turn()])).toMatchObject({ status: "limited", occurrences: [] });
  } finally {
    held.resolve();
  }
  expect(await first).toEqual(hit);
  expect(await tap(0.3)).toEqual(hit);
  expect(find.mock.calls.map(([request]) => request.at?.x)).toEqual([0.1, 0.3]);
  expect(load).toHaveBeenCalledOnce();
});
