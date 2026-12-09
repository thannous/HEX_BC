import { expect, it } from "vitest";

import { symbolSeedPaths } from "./legend";
import { indexSymbolPage } from "./symbols";
import type { VectorPageExtraction } from "../../vectors/extraction";

it("pins a rotated, reflected and doubled multipart drawing once, ignoring an isolated shared stroke", () => {
  const strokes = [
    [0, 0, 4, 0, 4, 1],
    [0, 2, 3, 2],
    [10, 10, 10, 18, 12, 18],
    [14, 16, 14, 10],
    [20, 20, 24, 20, 24, 21],
  ];
  let start = 0;
  const page = {
    paths: strokes.map((stroke) => {
      const path = { group: 0, start, count: stroke.length / 2, closed: false };
      start += path.count;
      return path;
    }),
    points: Float32Array.from(strokes.flat()),
    groups: [{ layer: null, color: "#000000" }],
    layers: [],
    texts: [],
  } as unknown as VectorPageExtraction;
  const pins = indexSymbolPage(page).match([0, 1]);
  expect(pins.map(({ x, y }) => [x, y])).toEqual([
    [2, 1],
    [12, 14],
  ]);
});

it("finds a non-orthogonal scaled copy and rejects the same bounding box with a different interior vertex", () => {
  const triangle = [
    [2, 2],
    [7, 2],
    [4, 5],
  ];
  const copy = triangle.map(([x, y]) => [100 + 0.9 * x - 1.2 * y, 80 + 1.2 * x + 0.9 * y]);
  const page = {
    paths: [0, 3, 6].map((start) => ({ start, group: 0, count: 3, closed: false })),
    points: Float32Array.from([...triangle, ...copy, [22, 2], [27, 2], [26, 5]].flat()),
    groups: [{ layer: null, color: "#000000" }],
    layers: [],
    texts: [],
  } as unknown as VectorPageExtraction;
  const pins = indexSymbolPage(page).match([0]);
  expect(pins).toHaveLength(2);
  expect(pins.some((pin) => Math.abs(pin.scale - 1.5) < 0.001)).toBe(true);
});

function drawnPage(drawn: { xy: number[]; closed?: boolean; group?: number }[], groups: object[]) {
  let start = 0;
  return {
    paths: drawn.map(({ xy, closed = false, group = 0 }) => {
      const path = { group, start, count: xy.length / 2, closed };
      start += path.count;
      return path;
    }),
    points: Float32Array.from(drawn.flatMap(({ xy }) => xy)),
    groups,
    layers: [],
    texts: [],
  } as unknown as VectorPageExtraction;
}
const square = (x: number, y: number, side = 10) => [x, y, x + side, y, x + side, y + side, x, y + side];

it("judges each copy against the model: the model itself, another pen asked, an extra mark inside set aside", () => {
  const black = { layer: null, color: "#000000" }, grey = { layer: null, color: "#808080" };
  const symbol = (x: number, group = 0) => [
    { xy: square(x, 0), closed: true, group },
    { xy: [x + 5, 2, x + 5, 8], group },
  ];
  const page = drawnPage([
    ...symbol(0), ...symbol(40), ...symbol(80, 1),
    // The same square and stem, and a bar across: a « 4 » sharing the stem of a « 1 ».
    ...symbol(120), { xy: [123, 5, 127, 5] },
  ], [black, grey]);
  const index = indexSymbolPage(page);
  const found = index.matchPattern(index.pattern([0, 1]), { onePerPathSet: true });
  expect(found.pins.map(({ x, doubts, model }) => [x, doubts, model ?? false])).toEqual([
    [5, [], true], [45, [], false], [85, ["pen"], false],
  ]);
  expect(found.setAside.map(({ x }) => x)).toEqual([125]);
});

it("takes a fill drawn under its own outline for that outline, filled, and asks of a hollow copy", () => {
  const black = { layer: null, color: "#000000" }, fill = { layer: null, color: "#000000", fill: true };
  const page = drawnPage([
    { xy: square(0, 0), closed: true, group: 1 }, { xy: square(0, 0), closed: true },
    { xy: square(40, 0), closed: true, group: 1 },
    { xy: square(80, 0), closed: true },
  ], [black, fill]);
  const index = indexSymbolPage(page);
  const pins = index.match(index.inside({ x0: -1, y0: -1, x1: 11, y1: 11 }), { onePerPathSet: true });
  expect(pins.map(({ x, doubts }) => [x, doubts])).toEqual([[5, []], [45, []], [85, ["fill"]]]);
});

// A star drawn as one self-intersecting subpath: filled even-odd it is hollow at its heart, filled nonzero it is full.
it("keeps the rule of a fill under its outline: a star outlined and filled even-odd only asks of one filled nonzero", () => {
  const black = { layer: null, color: "#000000" }, evenOdd = { layer: null, color: "#000000", fill: true, fillRule: "even_odd" },
    nonzero = { layer: null, color: "#000000", fill: true, fillRule: "nonzero" };
  const star = (x: number) => [0, 1, 2, 3, 4].flatMap((k) => {
    const angle = -Math.PI / 2 + (k * 4 * Math.PI) / 5;
    return [Math.round((x + 10 + 10 * Math.cos(angle)) * 100) / 100, Math.round((10 + 10 * Math.sin(angle)) * 100) / 100];
  });
  const page = drawnPage([
    { xy: star(0), closed: true, group: 1 }, { xy: star(0), closed: true },
    { xy: star(40), closed: true, group: 2 }, { xy: star(40), closed: true },
    { xy: star(80), closed: true, group: 1 }, { xy: star(80), closed: true },
    // Filled nonzero without its outline: a fill against the model's outline, its rule still compared.
    { xy: star(120), closed: true, group: 2 },
  ], [black, evenOdd, nonzero]);
  const index = indexSymbolPage(page);
  const pins = index.match(index.inside({ x0: -1, y0: -1, x1: 21, y1: 21 }), { onePerPathSet: true });
  expect(pins.map(({ x, doubts }) => [Math.round(x), doubts])).toEqual([[10, []], [50, ["fill"]], [90, []], [130, ["fill"]]]);
});

// A bow tie drawn as one self-intersecting subpath: both rules fill its two triangles alike. Another rule is never a copy
// lost without a word: it is asked, as an anchor, as another part of a symbol, and between two fills without outline.
it("asks of a copy filled by another rule, never drops it, its outline the anchor or another part", () => {
  const black = { layer: null, color: "#000000" }, evenOdd = { layer: null, color: "#000000", fill: true, fillRule: "even_odd" },
    nonzero = { layer: null, color: "#000000", fill: true, fillRule: "nonzero" };
  const bowTie = (x: number) => [x, 0, x + 12, 12, x, 12, x + 12, 0];
  const anchor = drawnPage([
    { xy: bowTie(0), closed: true, group: 1 }, { xy: bowTie(0), closed: true },
    { xy: bowTie(40), closed: true, group: 2 }, { xy: bowTie(40), closed: true },
  ], [black, evenOdd, nonzero]);
  const anchors = indexSymbolPage(anchor);
  expect(anchors.match(anchors.inside({ x0: -1, y0: -1, x1: 13, y1: 13 }), { onePerPathSet: true })
    .map(({ x, doubts }) => [x, doubts])).toEqual([[6, []], [46, ["fill"]]]);
  // In a frame drawn round it, the frame the anchor: the bow tie is another part of the symbol.
  const frame = (x: number) => [x - 9, -1, x + 21, -1, x + 21, 13, x - 9, 13];
  const part = drawnPage([
    { xy: frame(0), closed: true }, { xy: bowTie(0), closed: true, group: 1 }, { xy: bowTie(0), closed: true },
    { xy: frame(60), closed: true }, { xy: bowTie(60), closed: true, group: 2 }, { xy: bowTie(60), closed: true },
  ], [black, evenOdd, nonzero]);
  const parts = indexSymbolPage(part);
  expect(parts.match(parts.inside({ x0: -10, y0: -2, x1: 22, y1: 14 }), { onePerPathSet: true })
    .map(({ x, doubts }) => [x, doubts])).toEqual([[6, []], [66, ["fill"]]]);
  const fills = drawnPage([{ xy: bowTie(0), closed: true, group: 1 }, { xy: bowTie(40), closed: true, group: 2 }],
    [black, evenOdd, nonzero]);
  expect(indexSymbolPage(fills).match([0], { onePerPathSet: true }).map(({ x, doubts }) => [x, doubts]))
    .toEqual([[6, []], [46, ["fill"]]]);
});

it("keeps the colour of a fill under its outline: a red square outlined in black is asked of a blue one", () => {
  const black = { layer: null, color: "#000000" }, blue = { layer: null, color: "#1f4fd1", fill: true },
    red = { layer: null, color: "#d11f1f", fill: true };
  const page = drawnPage([
    { xy: square(0, 0), closed: true, group: 1 }, { xy: square(0, 0), closed: true },
    { xy: square(40, 0), closed: true, group: 2 }, { xy: square(40, 0), closed: true },
    { xy: square(80, 0), closed: true, group: 1 }, { xy: square(80, 0), closed: true },
  ], [black, blue, red]);
  const index = indexSymbolPage(page);
  const pins = index.match(index.inside({ x0: -1, y0: -1, x1: 11, y1: 11 }), { onePerPathSet: true });
  expect(pins.map(({ x, doubts }) => [x, doubts])).toEqual([[5, []], [45, ["pen"]], [85, []]]);
});

it("reads lettering written upright in a tall outline, and sets aside a copy lettered otherwise", () => {
  const black = { layer: null, color: "#000000" };
  const rectangle = (x: number) => [x, 0, x + 10, 0, x + 10, 40, x, 40];
  // Read upwards (−90°): 20 points along its baseline, 6 across, inside a 10 × 40 outline.
  const upright = (str: string, x: number) => ({ str, x: x + 7, y: 30, width: 20, height: 6, angle: -Math.PI / 2 });
  const page = { ...drawnPage([{ xy: rectangle(0), closed: true }, { xy: rectangle(40), closed: true },
    { xy: rectangle(80), closed: true }], [black]),
  texts: [upright("ABC", 0), upright("XYZ", 40), upright("ABC", 80)] } as unknown as VectorPageExtraction;
  const index = indexSymbolPage(page);
  const found = index.matchPattern(index.pattern([0]), { onePerPathSet: true });
  expect(found.pins.map(({ x, doubts }) => [x, doubts])).toEqual([[5, []], [85, []]]);
  expect(found.setAside.map(({ x }) => x)).toEqual([45]);
});

it("reads lettering split into several items along its baseline, as the same lettering in one item", () => {
  const black = { layer: null, color: "#000000" };
  // A corner cut: one pose only, so the copy's lettering is read in the model's direction, not turned round.
  const rectangle = (x: number) => [x, 0, x + 10, 0, x + 10, 40, x + 2, 40, x, 38];
  // Read upwards (−90°): « ABC » in one item on the model, « A », « B », « C » one after the other upwards on the copy.
  const upright = (str: string, x: number, y: number, width: number) => ({ str, x: x + 7, y, width, height: 6, angle: -Math.PI / 2 });
  const page = { ...drawnPage([{ xy: rectangle(0), closed: true }, { xy: rectangle(40), closed: true }], [black]),
    texts: [upright("ABC", 0, 30, 18), upright("A", 40, 30, 6), upright("B", 40, 24, 6), upright("C", 40, 18, 6)] } as unknown as VectorPageExtraction;
  const index = indexSymbolPage(page);
  const found = index.matchPattern(index.pattern([0]), { onePerPathSet: true });
  expect(found.pins.map(({ x, doubts }) => [x, doubts])).toEqual([[5, []], [45, []]]);
  expect(found.setAside).toEqual([]);
});

it("keeps an ambiguous fill drawn under its outline in the copy's subpaths, and refuses it as a seed", () => {
  const black = { layer: null, color: "#000000" }, fill = { layer: null, color: "#000000", fill: true },
    ambiguous = { layer: null, color: "#000000", fill: true, ambiguousFill: true };
  const page = drawnPage([
    { xy: square(0, 0), closed: true, group: 1 }, { xy: square(0, 0), closed: true },
    { xy: square(40, 0), closed: true, group: 2 }, { xy: square(40, 0), closed: true },
  ], [black, fill, ambiguous]);
  const index = indexSymbolPage(page);
  const pins = index.match(index.inside({ x0: -1, y0: -1, x1: 11, y1: 11 }), { onePerPathSet: true });
  // Each copy is its outline and the fill it stands for: the ambiguous fill (subpath 2) reaches who reads its group.
  expect(pins.map(({ x, pathIds }) => [x, pathIds])).toEqual([[5, [0, 1]], [45, [2, 3]]]);
  expect(symbolSeedPaths(page, index.inside({ x0: 39, y0: -1, x1: 51, y1: 11 }), index.paintedWith)).toBeNull();
  expect(symbolSeedPaths(page, index.inside({ x0: -1, y0: -1, x1: 11, y1: 11 }), index.paintedWith)).toEqual([1]);
});

it("asks of a copy drawn at another size than the model and the copies sharing its size", () => {
  const page = drawnPage([0, 30, 60, 100].map((x, k) => ({ xy: square(x, 0, k === 3 ? 20 : 10).flatMap((v, i) =>
    i % 2 ? v : v) })).map((path, k) => k < 3 ? { ...path, xy: [...path.xy.slice(0, 6), path.xy[6] + 2, path.xy[7]] } : {
    ...path, xy: [...path.xy.slice(0, 6), path.xy[6] + 4, path.xy[7]] }), [{ layer: null, color: "#000000" }]);
  const index = indexSymbolPage(page);
  const pins = index.match([0], { onePerPathSet: true });
  expect(pins.map(({ scale, doubts }) => [Math.round(scale * 100) / 100, doubts])).toEqual([[1, []], [1, []], [1, []], [2, ["size"]]]);
});

// A fill and a closed outline sharing their vertex count, centroid and box but not their contour (a filled diamond inscribed
// in a stroked square) are two parts of the symbol: the fill is kept, and a filled square is no copy of it.
it("keeps a fill whose contour differs from the outline around it, and counts no filled square for that symbol", () => {
  const black = { layer: null, color: "#000000" }, fill = { layer: null, color: "#000000", fill: true };
  const diamond = (x: number) => [x + 5, 0, x + 10, 5, x + 5, 10, x, 5];
  const page = drawnPage([
    { xy: square(0, 0), closed: true }, { xy: diamond(0), closed: true, group: 1 },
    { xy: square(40, 0), closed: true }, { xy: diamond(40), closed: true, group: 1 },
    { xy: square(80, 0), closed: true, group: 1 },
  ], [black, fill]);
  const index = indexSymbolPage(page);
  const pins = index.match(index.inside({ x0: -1, y0: -1, x1: 11, y1: 11 }), { onePerPathSet: true });
  expect(pins.filter(({ doubts }) => doubts.length === 0).map(({ x }) => x)).toEqual([5, 45]);
  // The same contour from another starting vertex and the other way round is still one subpath painted twice.
  const twice = drawnPage([
    { xy: [10, 0, 0, 0, 0, 10, 10, 10], closed: true, group: 1 }, { xy: square(0, 0), closed: true },
    { xy: square(40, 0), closed: true, group: 1 },
  ], [black, fill]);
  const both = indexSymbolPage(twice);
  expect(both.match(both.inside({ x0: -1, y0: -1, x1: 11, y1: 11 }), { onePerPathSet: true })
    .map(({ x, doubts }) => [x, doubts])).toEqual([[5, []], [45, []]]);
});

// Subpath ids are a page's own: on another page, the copy made of the pattern's ids is not the model, and its size is judged.
it("finds the model only on the page its pattern was taken on", () => {
  const black = { layer: null, color: "#000000" };
  const source = indexSymbolPage(drawnPage([{ xy: square(0, 0), closed: true }], [black]));
  const target = indexSymbolPage(drawnPage([
    { xy: square(0, 0, 20), closed: true }, { xy: square(40, 0), closed: true }, { xy: square(80, 0), closed: true },
  ], [black]));
  const pattern = source.pattern([0]);
  const elsewhere = target.matchPattern(pattern, { onePerPathSet: true, modelPage: false }).pins;
  expect(elsewhere.some(({ model }) => model)).toBe(false);
  expect(target.matchPattern(pattern, { onePerPathSet: true }).pins.find(({ x }) => x === 10)?.model).toBe(true);
});

// A symmetric symbol with differently coloured parts: a pose may swap the colours, another match them. The copy is judged
// by its least doubtful pose, whatever order its strokes were painted in.
it("judges a symmetric copy by its least doubtful pose, whatever the order of its strokes", () => {
  const black = { layer: null, color: "#000000" }, blue = { layer: null, color: "#0059e6" };
  const page = drawnPage([
    { xy: [0, 5, 10, 5] }, { xy: [5, 0, 5, 10], group: 1 },
    { xy: [45, 0, 45, 10], group: 1 }, { xy: [40, 5, 50, 5] },
  ], [black, blue]);
  const index = indexSymbolPage(page);
  const pins = index.matchPattern(index.pattern([0, 1]), { onePerPathSet: true }).pins;
  expect(pins.map(({ x, doubts }) => [x, doubts])).toEqual([[5, []], [45, []]]);
});
