import { expect, it } from "vitest";
import { countLegendSymbols, DOUBTFUL_COPY } from "./legend";
import type { VectorPageExtraction } from "../../vectors/extraction";

const square = (x: number, y: number) => [x, y, x + 10, y, x + 10, y + 10, x, y + 10];
// A valve is a square with a stem inside, a manhole a bare square: each one sample in the legend, then the plan.
const drawn = [
  { xy: square(0, 0), closed: true }, { xy: [5, 2, 5, 8] },
  { xy: square(0, 20), closed: true },
  { xy: square(100, 0), closed: true }, { xy: [105, 2, 105, 8] },
  { xy: square(140, 0), closed: true },
  { xy: square(180, 0), closed: true, group: 1 },
];
let start = 0;
const page = {
  width: 400, height: 100, page: 1,
  paths: drawn.map(({ xy, closed = false, group = 0 }) => {
    const path = { group, start, count: xy.length / 2, closed };
    start += path.count;
    return path;
  }),
  points: Float32Array.from(drawn.flatMap(({ xy }) => xy)),
  groups: [{ layer: null, color: "#000000" }, { layer: null, color: "#808080" }],
  layers: [],
  texts: [],
} as unknown as VectorPageExtraction;

it("counts the sure copies, asks of a doubtful one, and lets a doubtful copy yield to another family's sure copy", () => {
  const result = countLegendSymbols(page, { page: 1, legend_boxes: { vanne: [-1, -1, 11, 11], regard: [-1, 19, 11, 31] } });
  // The valve's square is a bare square with a mark inside: a manhole asked, yielding to the valve counted there.
  expect(result.counts).toEqual({ vanne: 1, regard: 1 });
  expect(result.proposals.map(({ organ, x }) => [organ, x])).toEqual([["vanne", 105], ["regard", 145]]);
  expect(result.ambiguities).toEqual([{ x: 185, y: 5, candidates: ["regard"], reason: DOUBTFUL_COPY, doubts: ["pen"] }]);
});
