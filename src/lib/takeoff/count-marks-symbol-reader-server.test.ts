import { PDFDocument, rgb } from "pdf-lib";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// The real renderer and extraction, which a case makes fail or read as too dense for the vector matcher.
vi.mock("@/lib/pdf/page-render-server", async (original) => {
  const actual = await original<typeof import("@/lib/pdf/page-render-server")>();
  // The limits asked are read from the calls; the drawing itself has the time a busy machine needs.
  return { ...actual, renderPdfPages: vi.fn<typeof actual.renderPdfPages>((bytes, options) =>
    actual.renderPdfPages(bytes, { ...options, limits: { ...options.limits, timeoutMs: 60_000 } })) };
});
vi.mock("@/lib/takeoff/vectors/extraction", async (original) => {
  const actual = await original<typeof import("@/lib/takeoff/vectors/extraction")>();
  return { ...actual, extractVectorPage: vi.fn(actual.extractVectorPage) };
});

import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { fictionalSheets } from "@/lib/takeoff/bench/count-pins/fiction";
import { symbolDoubtsOf } from "@/lib/takeoff/bench/count-pins/symbol-doubts";
import { countMarkPageFrames } from "@/lib/takeoff/count-mark-geometry-server";
import { drawFixture } from "@/lib/takeoff/count-marks-symbol-fixture.test-utils";
import { makeSymbolReader } from "@/lib/takeoff/count-marks-symbol-reader-server";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";

// The search across sheets from an example framed on a drawn page too dense for the vector matcher: its pictures are
// rendered finer for a small example, and at the usual size when the finer one cannot be made. Fictional sheets.

type Sheet = Awaited<ReturnType<typeof fictionalSheets>>[number];
let sheet: Sheet;

beforeAll(async () => {
  [sheet] = await fictionalSheets();
});

const pictureEdges = () => vi.mocked(renderPdfPages).mock.calls.flatMap(([, options]) => options.image ? [options.image.maxEdgePx] : []);

beforeEach(async () => {
  vi.clearAllMocks();
  // Read as drawn, past the search's caps: the vector matcher is not used, the pictures are.
  const actual = await vi.importActual<typeof import("@/lib/takeoff/vectors/extraction")>("@/lib/takeoff/vectors/extraction");
  vi.mocked(extractVectorPage).mockImplementation(async (...args) => {
    const page = await actual.extractVectorPage(...args);
    return { ...page, paths: Object.assign([...page.paths], { length: 700_000 }) };
  });
});

describe("makeSymbolReader on a drawn page", () => {
  async function pumpExample() {
    const [{ geometry }] = await countMarkPageFrames(sheet.bytes, [1]);
    const source = { bytes: sheet.bytes, page: 1, geometry };
    const pump = sheet.truth.find((pin) => pin.organ === "pompe")!;
    // A small frame on the pump: its finer picture is asked at the largest size.
    const half = 2 / sheet.size.width;
    const x = pump.x / sheet.size.width, y = pump.y / sheet.size.height;
    const example = { x0: x - half, y0: y - half, x1: x + half, y1: y + half };
    return { source, example };
  }
  const timeout: Awaited<ReturnType<typeof renderPdfPages>> = { status: "partial", timedOut: true, pageCount: 1,
    pages: [], missingPages: [1], canvasAvailable: true, durationMs: 0 };
  it.each(["too_large", "timeout"])("renders at the usual size when the finer sample reports %s", async (reason) => {
    vi.mocked(renderPdfPages).mockResolvedValueOnce(reason === "timeout" ? timeout : { status: "complete", timedOut: false, pageCount: 1,
      pages: [{ page: 1, text: "", textTruncated: false, image: null, imageIssue: "too_large", droppedImages: 0, renderMs: 1, failed: false }] } as never);
    const { source, example } = await pumpExample();
    const search = await makeSymbolReader(source, example, performance.now() + 60_000);
    expect(search).not.toBeNull();
    const found = await search!({ ...source, answerId: "answer-1", itemId: "item-1", fileId: "file-1", revision: "A" }, []);
    expect(["raster", "limited"]).toContain(found.status);
    expect(found.marks.length).toBeGreaterThan(0);
    // The example already rendered at the usual size is also the first sheet searched.
    expect(pictureEdges()).toEqual([4800, 1600]);
    const again = await search!({ ...source, answerId: "answer-1", itemId: "item-1", fileId: "file-1", revision: "A" }, []);
    expect(again).toEqual(found);
    expect(pictureEdges()).toEqual([4800, 1600, 1600]);
  });

  it("uses the last page's sample when its turn arrives, exactly once", async () => {
    const { example } = await pumpExample();
    const doc = await PDFDocument.load(sheet.bytes);
    const [copy] = await doc.copyPages(doc, [0]);
    doc.addPage(copy);
    const bytes = await doc.save();
    const last = doc.getPageCount();
    const [first, source] = await countMarkPageFrames(bytes, [1, last]);
    vi.mocked(renderPdfPages).mockResolvedValueOnce(timeout);
    const search = await makeSymbolReader({ bytes, ...source }, example, performance.now() + 60_000);
    const target = { bytes, answerId: "answer-1", itemId: "item-1", fileId: "file-1", revision: "A" };
    await search!({ ...target, ...first }, []);
    const found = await search!({ ...target, ...source }, []);
    expect(found.marks.length).toBeGreaterThan(0);
    expect(vi.mocked(renderPdfPages).mock.calls.map(([, options]) => options.pages)).toEqual([[last], [last], [1]]);
    expect(await search!({ ...target, ...source }, [])).toEqual(found);
    expect(pictureEdges()).toEqual([4800, 1600, 1600, 1600]);
  });

  it.each(["bytes", "rotation", "crop", "abort"] as const)("releases the first picture on a different target or stop (%s)", async (change) => {
    vi.mocked(renderPdfPages).mockResolvedValueOnce(timeout);
    const { source, example } = await pumpExample();
    const search = await makeSymbolReader(source, example, performance.now() + 60_000);
    const target = { ...source, answerId: "answer-1", itemId: "item-1", fileId: "file-1", revision: "A" };
    const controller = new AbortController();
    const { signal } = controller;
    if (change === "abort") controller.abort();
    const result = await search!({ ...target, bytes: change === "bytes" ? Uint8Array.from(source.bytes) : source.bytes,
      geometry: { ...source.geometry, rotation: change === "rotation" ? 180 : source.geometry.rotation,
        view_box: change === "crop" ? [1, 0, 1 + source.geometry.width, source.geometry.height] : source.geometry.view_box } },
      [], { signal, aborted: () => signal.aborted });
    if (change === "abort") expect(result).toEqual({ status: "limit", marks: [] });
    else expect(result.marks.length).toBeGreaterThan(0);
    expect(pictureEdges()).toEqual(change === "abort" ? [4800, 1600] : [4800, 1600, 1600]);
    await search!(target, []);
    expect(pictureEdges().filter(edge => edge === 1600)).toHaveLength(change === "abort" ? 2 : 3);
  });

  it.each(["time left", "page expired", "cancelled"])("bounds the target fallback after timeout: %s", async (state) => {
    const { source, example } = await pumpExample();
    const search = await makeSymbolReader(source, example, performance.now() + 60_000);
    expect(search).not.toBeNull();
    // Keep the symbols at the same paper size on a larger target sheet: the requested target edge exceeds 1600.
    const document = await PDFDocument.load(sheet.bytes);
    const [page] = document.getPages();
    page.setSize(page.getWidth() * 2, page.getHeight() * 2);
    const bytes = await document.save();
    const [{ geometry }] = await countMarkPageFrames(bytes, [1]);
    const controller = new AbortController();
    const started = performance.now();
    let now = started;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      vi.mocked(renderPdfPages).mockImplementationOnce(async (_bytes, options) => {
        const budget = options.limits!.timeoutMs!;
        expect(budget).toBeLessThan(4_000);
        now += state === "page expired" ? 4_001 : budget;
        if (state === "cancelled") controller.abort();
        return timeout;
      });
      const found = await search!({ bytes, page: 1, geometry, answerId: "a", itemId: "i", fileId: "f", revision: "A" }, [],
        { signal: controller.signal, aborted: () => controller.signal.aborted });
      const edges = pictureEdges();
      expect(edges[1]).toBeGreaterThan(1600);
      if (state === "time left") {
        expect(edges.slice(2)).toEqual([1600, 1600]);
        for (const [, options] of vi.mocked(renderPdfPages).mock.calls.slice(2)) {
          expect(options.limits!.timeoutMs).toBeLessThanOrEqual(started + 4_000 - now);
        }
        expect(found.marks.length).toBeGreaterThan(0);
      } else {
        expect(edges).toHaveLength(2);
        expect(found.status).toBe("limit");
      }
    } finally {
      clock.mockRestore();
    }
  });
});

describe("makeSymbolReader on a fixture exported as hundreds of strokes", () => {
  it("counts its copies on both sheets, turned ones included, and asks about the one a part of which is missing", async () => {
    const actual = await vi.importActual<typeof import("@/lib/takeoff/vectors/extraction")>("@/lib/takeoff/vectors/extraction");
    vi.mocked(extractVectorPage).mockImplementation(actual.extractVectorPage);
    const pdf = await PDFDocument.create();
    const first = pdf.addPage([500, 300]), second = pdf.addPage([500, 300]);
    drawFixture(first, { x: 60, y: 60 });
    drawFixture(first, { x: 200, y: 60, angle: 90 });
    drawFixture(second, { x: 100, y: 200, angle: 25, chords: 77 });
    drawFixture(second, { x: 300, y: 200, without: "seat" });
    const bytes = await pdf.save();
    const [one, two] = await countMarkPageFrames(bytes, [1, 2]);
    const example = { x0: 43 / 500, y0: 43 / 300, x1: 77 / 500, y1: 77 / 300 };
    const search = await makeSymbolReader({ bytes, ...one }, example, performance.now() + 60_000);
    const target = { bytes, answerId: "answer-1", itemId: "item-1", fileId: "file-1", revision: "A" };
    const places = (found: Awaited<ReturnType<NonNullable<typeof search>>>) => found.marks.map(({ x, y }) => [Math.round(x * 500), Math.round(y * 300)]);

    const here = await search!({ ...target, ...one }, []);
    expect(here).toMatchObject({ status: "vector", doubtful: 0 });
    expect(places(here)).toEqual(expect.arrayContaining([[60, 60], [200, 60]]));
    const there = await search!({ ...target, ...two }, []);
    expect(there).toMatchObject({ status: "vector", doubtful: 1 });
    expect(places(there)).toEqual([[100, 200], [300, 200]]);
    expect(there.marks.map(({ proposals }) => symbolDoubtsOf(proposals[0].method_version))).toEqual([[], ["hidden"]]);
    // Read from the drawings: no picture is made.
    expect(renderPdfPages).not.toHaveBeenCalled();
  });

  it("searches the picture of a sheet too dense for the only matcher that reads the example", async () => {
    const actual = await vi.importActual<typeof import("@/lib/takeoff/vectors/extraction")>("@/lib/takeoff/vectors/extraction");
    const pdf = await PDFDocument.create();
    // A shallow V of three vertices: a symbol for the vertex matcher, too little ink for the other.
    for (const x of [60, 200]) {
      const page = pdf.addPage([500, 300]);
      page.drawSvgPath(`M ${x - 9} 50 L ${x} 57 L ${x + 9} 50`, { x: 0, y: 300, borderColor: rgb(0, 0, 0), borderWidth: 1 });
    }
    const bytes = await pdf.save();
    vi.mocked(extractVectorPage).mockImplementation(async (...args) => {
      const page = await actual.extractVectorPage(...args);
      return args[1] === 1 ? page : { ...page, paths: Array.from({ length: 100_000 }, () => page.paths[0]) };
    });
    const [one, two] = await countMarkPageFrames(bytes, [1, 2]);
    const example = { x0: 46 / 500, y0: 44 / 300, x1: 74 / 500, y1: 63 / 300 };
    const search = await makeSymbolReader({ bytes, ...one }, example, performance.now() + 60_000);
    const target = { bytes, answerId: "answer-1", itemId: "item-1", fileId: "file-1", revision: "A" };
    expect((await search!({ ...target, ...one }, [])).status).toBe("vector");
    expect((await search!({ ...target, ...two }, [])).status).not.toBe("vector");
    expect(vi.mocked(renderPdfPages).mock.calls.map(([, options]) => options.pages)).toEqual(expect.arrayContaining([[2]]));
  });
});
