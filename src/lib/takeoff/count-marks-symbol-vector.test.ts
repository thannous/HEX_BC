import { afterEach, expect, it, vi } from "vitest";
import { indexSymbolPage } from "./bench/count-pins/symbols";
import { vectorSymbolHits, vectorSymbolHitsInSlices } from "./count-marks-symbol-vector";
import type { VectorPageExtraction } from "./vectors/extraction";

// Five squares with a stem inside: the model, a copy, a grey copy, a « 4 » (a bar added across the stem), another copy.
const drawn = [0, 40, 80, 120, 160].flatMap((x, k) => {
  const group = k === 2 ? 1 : 0;
  return [
    { xy: [x, 0, x + 10, 0, x + 10, 10, x, 10], closed: true, group },
    { xy: [x + 5, 2, x + 5, 8], closed: false, group },
    ...k === 3 ? [{ xy: [x + 3, 5, x + 7, 5], closed: false, group }] : [],
  ];
});
let start = 0;
const page = {
  width: 400, height: 100, page: 1,
  paths: drawn.map(({ xy, closed, group }) => {
    const path = { group, start, count: xy.length / 2, closed };
    start += path.count;
    return path;
  }),
  points: Float32Array.from(drawn.flatMap(({ xy }) => xy)),
  groups: [{ layer: null, color: "#000000" }, { layer: null, color: "#808080" }],
  layers: [],
  texts: [],
} as unknown as VectorPageExtraction;

it("gives the copies without doubt first, then the questions by likelihood, and counts the copies set aside", async () => {
  const index = indexSymbolPage(page);
  const pattern = index.pattern([0, 1]);
  const found = vectorSymbolHits(page, pattern, performance.now() + 5_000, { index });
  expect(found.hits.map(({ x, doubts, confidence }) => [x, doubts, confidence < 1])).toEqual([
    [5, [], false], [45, [], false], [165, [], false], [85, ["pen"], true],
  ]);
  expect(found.setAside).toBe(1);
  const sliced = await vectorSymbolHitsInSlices(page, pattern, performance.now() + 5_000, { index, aborted: () => false });
  expect(sliced.hits).toEqual(found.hits);
  expect(sliced.setAside).toBe(1);
  // A copy the page leaves out (`keep`: the legend) is neither found nor set aside.
  const kept = vectorSymbolHits(page, pattern, performance.now() + 5_000, { index, keep: ({ x }) => x < 100 });
  expect(kept.hits.map(({ x }) => x)).toEqual([5, 45, 85]);
  expect(kept.setAside).toBe(0);
});

afterEach(() => vi.restoreAllMocks());

// Two copies of one symbol, each a fill under its own outline, a stem and lettering on two lines, behind a small decoy:
// mirrored, the lettering reads its lines the other way round (« CD AB »), so each copy is set aside under its mirrored
// poses and kept under the others. A slice may start on a copy's last, mirrored, pose: it is still kept. A third copy,
// lettered otherwise, is set aside under every pose: it is counted once.
it("counts no copy set aside across slices when another pose of it is kept, its fill absorbed in its outline", async () => {
  const black = { layer: null, color: "#000000" }, fill = { layer: null, color: "#000000", fill: true };
  const rectangle = (x: number) => [x, 0, x + 20, 0, x + 20, 12, x, 12];
  const symbol = (x: number) => [
    { xy: rectangle(x), closed: true, group: 1 }, { xy: rectangle(x), closed: true, group: 0 },
    { xy: [x + 6, 6, x + 14, 6], closed: false, group: 0 },
  ];
  const drawn = [{ xy: [300, 0, 301, 0, 301, 1, 300, 1], closed: true, group: 0 }, ...symbol(0), ...symbol(60), ...symbol(120)];
  let at = 0;
  const lettered = {
    width: 400, height: 100, page: 1,
    paths: drawn.map(({ xy, closed, group }) => {
      const path = { group, start: at, count: xy.length / 2, closed };
      at += path.count;
      return path;
    }),
    points: Float32Array.from(drawn.flatMap(({ xy }) => xy)),
    groups: [black, fill],
    layers: [],
    texts: [[0, "AB", "CD"], [60, "AB", "CD"], [120, "XY", "ZW"]].flatMap(([x, first, second]) => [
      { str: first, x: Number(x) + 4, y: 5, width: 8, height: 3, angle: 0 },
      { str: second, x: Number(x) + 4, y: 10, width: 8, height: 3, angle: 0 }]),
  } as unknown as VectorPageExtraction;
  const index = indexSymbolPage(lettered);
  const pattern = index.pattern([2, 3]);
  const whole = vectorSymbolHits(lettered, pattern, performance.now() + 5_000, { index });
  expect(whole.hits.map(({ x, doubts, pathIds }) => [x, doubts, pathIds])).toEqual([[10, [], [1, 2, 3]], [70, [], [4, 5, 6]]]);
  expect(whole.setAside).toBe(1);
  // Every slice pauses at its first check (every 16 attempts): one starts on the first copy's last, mirrored, pose.
  let clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (clock += 100));
  const slices = vi.spyOn(index, "matchPattern");
  const sliced = await vectorSymbolHitsInSlices(lettered, pattern, Number.MAX_SAFE_INTEGER, { index, aborted: () => false });
  expect(sliced.hits).toEqual(whole.hits);
  expect(sliced.setAside).toBe(1);
  // The conflict was exercised: one slice kept the first copy, another set it aside.
  const answers = slices.mock.results.map(({ value }) => value as ReturnType<typeof index.matchPattern>);
  const keptIn = answers.flatMap(({ pins }, k) => pins.some(({ pathIds }) => pathIds?.join(",") === "1,2,3") ? [k] : []);
  const setAsideIn = answers.flatMap(({ setAside }, k) => setAside.some(({ key }) => key === "1,2,3") ? [k] : []);
  expect(keptIn.length && setAsideIn.length && setAsideIn.some((k) => !keptIn.includes(k))).toBeTruthy();
});
