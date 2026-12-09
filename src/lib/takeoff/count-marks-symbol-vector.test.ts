import { expect, it } from "vitest";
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
