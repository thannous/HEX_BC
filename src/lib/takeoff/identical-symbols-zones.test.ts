import { PDFDocument, PDFName } from "pdf-lib";
import { afterEach, expect, it, vi } from "vitest";

import { type IdenticalSymbolsRequest } from "./identical-symbols-contracts";
import { identicalSymbolPages } from "./identical-symbols-pages";
import { symbolZones } from "./identical-symbols-zones";
import * as extraction from "./vectors/extraction";
import { cpuNow } from "@/test/cpu-time.test-utils";

const side = 2048;
const model = [512, 512] as const;
const middle = [1024, 1024] as const;
const edge = [2036, 12] as const;
const crossing = [1022, 1536] as const;
const grey = [1536, 256] as const;
const large = [1792, 1024] as const;

/** Reuse one row of hatch to exceed the 600,000-path cap with a small PDF and few paint operators. */
async function sheet() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage([side, side]);
  const row = Array.from({ length: 1024 }, (_, i) => `${2 * i} 1 m ${2 * i + 1} 1 l`).join(" ");
  const hatch = pdf.context.flateStream(`${row} S`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, side, 2] });
  page.node.set(PDFName.of("Resources"), pdf.context.obj({ XObject: { Hatch: pdf.context.register(hatch) } }));
  const lines = ["0.25 w"];
  for (let band = 0; band < 8; band++) {
    for (let i = 0; i < 75; i++) lines.push(`q 1 0 0 1 0 ${band * 256 + 32 + i * 2.5} cm /Hatch Do Q`);
  }
  // The crossing's outline centre and its inset stroke lie on opposite sides of the centre line.
  for (const point of [model, middle, edge, crossing, grey, large]) {
    const [x, y] = point;
    const scale = point === large ? 1.5 : 1;
    lines.push(`q ${scale} 0 0 ${scale} ${x} ${side - y} cm ${point === grey ? 0.5 : 0} G 1 w -10 -10 20 20 re S 4 -5 m 4 5 l S Q`);
  }
  page.node.set(PDFName.of("Contents"), pdf.context.register(pdf.context.flateStream(lines.join("\n"))));
  return pdf.save();
}

function box([x, y]: readonly [number, number], radius = 10) {
  return { x0: (x - radius) / side, y0: (y - radius) / side, x1: (x + radius) / side, y1: (y + radius) / side };
}

afterEach(() => vi.restoreAllMocks());

it("keeps global coordinates, reading order and doubts across zones on a 614,400-stroke PDF", async () => {
  // The match stops after 4 s, on purpose: counted in this thread's own work, not in its waits for a busy core.
  vi.spyOn(performance, "now").mockImplementation(cpuNow);
  const bytes = await sheet();
  // Nor is the page's reading cut at its 8 s: past them, the scan's search answers instead.
  const read = extraction.extractVectorPageForZones;
  const extract = vi.spyOn(extraction, "extractVectorPageForZones").mockImplementation((bytes, page, options, limits) =>
    read(bytes, page, { ...options, timeoutMs: 60_000 }, limits));
  const load = vi.fn(async () => bytes);
  const pages = identicalSymbolPages();
  const find = (input: Pick<IdenticalSymbolsRequest, "box" | "at">) => pages.find("dense", {
    jobId: "f0000000-0000-4000-8000-000000000001", planFileId: "c0000000-0000-4000-8000-000000000001", page: 1, ...input,
  }, 1, performance.now() + 60_000, new AbortController().signal, load);

  const framed = await find({ box: box(model, 12) });
  expect(framed.status).toBe("vector");
  expect(framed.example).toEqual(box(model));
  // Even an enlarged copy alone in its zone is judged against the other copies on the sheet.
  const questions = [[box(grey), ["pen"]], [box(large, 15), ["size"]]];
  expect(framed.occurrences.map(({ box, doubts }) => [box, doubts])).toEqual([
    [box(model), undefined], [box(edge), undefined], [box(middle), undefined], [box(crossing), undefined], ...questions,
  ]);
  const tapped = await find({ at: { x: middle[0] / side, y: middle[1] / side, tolerance: 2 / side } });
  expect(tapped.status).toBe("vector");
  expect(tapped.example).toEqual(box(middle));
  expect(tapped.occurrences.map(({ box, doubts }) => [box, doubts])).toEqual([
    [box(middle), undefined], [box(edge), undefined], [box(model), undefined], [box(crossing), undefined], ...questions,
  ]);
  expect(load).toHaveBeenCalledOnce();
  expect(extract).toHaveBeenCalledOnce();
  await expect(extract.mock.results[0].value).resolves.toMatchObject({ pathCount: 614_412 });
});

/** In-memory page for stressing the limits independently of parsing or PDF painting heuristics. */
function drawing() {
  const values: number[] = [], runs: number[] = [];
  let pathCount = 0;
  function add(points: number[], closed = false, copies = 1) {
    for (let i = 0; i < copies; i++) values.push(...points);
    pathCount += copies;
    runs.push(0, copies, points.length / 2, Number(closed));
  }
  function contour(x: number, y: number) {
    add([x, y, x + 20, y, x + 20, y + 20, x, y + 20], true);
  }
  function square(x: number, y: number, hatch = false) {
    contour(x, y);
    add([x + 10, y + 4, x + 10, y + 16]);
    if (hatch) for (const d of [3, 7, 11, 15]) add([x + 2, y + d, x + 18, y + d]);
  }
  async function prepare(right = 31, fill = false, size = 4000, bottom = 31) {
    const zones = await symbolZones({
      page: 1, pages: 1, width: size, height: size, userUnit: 1, rotate: 0,
      layers: [], groups: [{ layer: null, color: "#000000", width: 1, dash: null, ...(fill ? { fill: true } : {}) }], texts: [],
      pathRuns: Uint32Array.from(runs), pathCount, points: Float32Array.from(values),
      counts: { operators: 0, strokePaths: pathCount, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
      timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
      memory: { max_rss_kb: 0, heap_used_mb: 0 },
    });
    const request = {
      jobId: "f0000000-0000-4000-8000-000000000001", planFileId: "c0000000-0000-4000-8000-000000000001", page: 1,
      box: { x0: 9 / size, y0: 9 / size, x1: right / size, y1: bottom / size },
    };
    return (cancel = false, deadline = performance.now() + 60_000) => zones.find(request, deadline, () => cancel);
  }
  return { add, square, contour, prepare };
}

it("reserves slots for exact copies in distant zones before reviewing failed outlines", async () => {
  const { add, square, prepare } = drawing();
  square(10, 10);
  for (let i = 1; i < 1200; i++) square(10 + i % 40 * 40, 10 + Math.floor(i / 40) * 40, true);
  add([3040, 3040, 3041, 3041], false, 43_000);
  square(3060, 3060);
  const search = await prepare();
  const answer = await search();
  expect(answer?.status).toBe("limited");
  expect(answer?.occurrences.filter(({ doubts }) => !doubts).map(({ box }) => box.x0)).toEqual([10 / 4000, 3060 / 4000]);
});

it("uses the first matching anchor to resolve overlaps even when a different stroke was painted first", async () => {
  const { add, contour, prepare } = drawing();
  const stem = (x: number) => add([x + 40, 14, x + 40, 26]);
  contour(10, 10); stem(10);
  stem(106); contour(100, 10); stem(100);
  contour(106, 10); contour(112, 10); stem(112);
  const search = await prepare(51);
  const result = await search();
  expect(result?.occurrences.map(({ box }) => box.x0)).toEqual([10 / 4000, 100 / 4000, 112 / 4000]);
  result!.occurrences.length = 0;
  expect((await search())?.occurrences).toHaveLength(3);
  expect((await search(true))?.status).toBe("limited");
  expect((await search(false, 0))?.status).toBe("limited");
});

it("flushes batches on vertex count even with few paths", async () => {
  const { add, square, prepare } = drawing();
  for (const x of [10, 1000, 2000, 3000]) square(x, x);
  for (const x of [982, 1982]) add(Array.from({ length: 200 }, (_, i) => x + i / 1000), false, 10_000);
  const search = await prepare();
  const answer = await search();
  expect(answer?.status).toBe("vector");
  expect(answer?.occurrences).toHaveLength(4);
});

it("bounds the fill association work of a stack of superimposed shapes", async () => {
  const { add, prepare } = drawing();
  add([10, 10, 20, 10, 20, 20, 10, 20], true, 18_000);
  const search = await prepare(31, true);
  expect((await search())?.status).toBe("limited");
});

it("visits occupied cells on a physically oversized sheet", async () => {
  const { add, prepare } = drawing();
  for (const x of [10, 28_000]) add([x, 10, x + 13_490, 10, x + 13_490, 13_500, x, 13_500], true);
  const search = await prepare(14_400, false, 45_000, 14_400);
  const answer = await search(false, performance.now() + 10_000);
  expect(answer?.status).toBe("vector");
  expect(answer?.occurrences).toHaveLength(2);
});
