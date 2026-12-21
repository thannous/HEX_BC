import { expect, it, vi } from "vitest";

import { indexSymbolPage } from "./bench/count-pins/symbols";
import { fictionalStrokesPage } from "./identical-symbols-dense.test-utils";
import { identicalSymbolsAtPoint, symbolNeighbourhood } from "./identical-symbols-match";
import { symbolZones } from "./identical-symbols-zones";
import type { VectorPageExtraction } from "./vectors/extraction";

type Stroke = Parameters<typeof fictionalStrokesPage>[0][number];
const at = (x = 100) => ({ x: x / 600, y: 1 / 6, tolerance: 1 / 600 });
const reading = (page: VectorPageExtraction) => ({ page, index: indexSymbolPage(page), area: symbolNeighbourhood(page), onInstallation: null });
const pen = (color: string) => ({ color, layer: null, width: 0.4, dash: null });
const ring = (x: number, radius = 29): Stroke => ({
  points: Array.from({ length: 17 }, (_, i) => [x + radius * Math.cos(i * Math.PI / 8), 100 + radius * Math.sin(i * Math.PI / 8)]),
});

async function zones({ paths, ...page }: VectorPageExtraction) {
  const pathRuns = Uint32Array.from(paths.flatMap(p => [p.group, 1, p.count, Number(p.closed)]));
  const index = await symbolZones({ ...page, pathRuns, pathCount: paths.length });
  return (x: number, tolerance = at(x).tolerance) => index.find(
    { jobId: "test", planFileId: "test", page: 1, at: { ...at(x), tolerance } }, Infinity, () => false);
}

it("checks first vertices beyond the local cells on both a full page and a compact page", async () => {
  const page = fictionalStrokesPage([ring(100), ring(500)]);
  page.groups = [pen("#cccccc")];
  const result = await identicalSymbolsAtPoint(reading(page), at(96), Infinity);
  expect(result.status).toBe("vector");
  expect(result.occurrences.map(o => o.doubts)).toEqual([undefined, ["stroke"]]);
  expect(await (await zones(page))(96)).toEqual(result);
});

it("keeps a fit-to-page tap local even with a distant dense cell inside the screen tolerance margin", async () => {
  const atWideZoom = { ...at(), tolerance: 0.05 };
  const page = fictionalStrokesPage([{ points: [[115, 95], [125, 95], [125, 105], [115, 105]], closed: true }]);
  expect((await identicalSymbolsAtPoint(reading(page), atWideZoom, Infinity)).status).toBe("no_symbol");
  const paths = 120001;
  const points = new Float32Array(paths * 4);
  for (let i = 0; i < paths; i++) points.set([320, 100, 321, 101], 4 * i);
  const index = await symbolZones({ ...page, points, pathCount: paths, pathRuns: Uint32Array.of(0, paths, 2, 0) });
  const request = { jobId: "test", planFileId: "test", page: 1, at: atWideZoom };
  expect((await index.find(request, Infinity, () => false))?.status).toBe("no_symbol");
});

it("does not follow a discarded leader to a distant symbol on a full or compact page", async () => {
  const page = fictionalStrokesPage([100, 300].flatMap((x): Stroke[] => [
    { closed: true, points: [[x - 5, 100], [x, 95], [x + 5, 100], [x, 105]] },
    { points: [[x + 5, 100], [x + 85, 100]] },
  ]));
  const direct = reading(page), compact = await zones(page);
  for (const [x, expected] of [[100, "vector"], [185, "no_symbol"]] as const) {
    expect((await identicalSymbolsAtPoint(direct, at(x), Infinity)).status).toBe(expected);
    expect((await compact(x))?.status).toBe(expected);
  }
});

it("keeps a repeated foreground symbol even inside a pale architectural outline", async () => {
  const diamond = (x: number): Stroke => ({ closed: true, points: [[x - 5, 100], [x, 95], [x + 5, 100], [x, 105]] });
  const page = fictionalStrokesPage([diamond(100), diamond(300), ring(100, 20), ring(500, 20)]);
  page.groups = [pen("#000000"), pen("#cccccc")];
  for (const p of page.paths.slice(2)) p.group = 1;
  const result = await identicalSymbolsAtPoint(reading(page), at(), Infinity);
  expect(result.occurrences.map(o => Math.round(o.box.x0 * 600))).toEqual([95, 295]);
  // Just outside the small symbol, still within its tap tolerance, the ring itself is targeted.
  const beside = await identicalSymbolsAtPoint(reading(page), { ...at(106), tolerance: 2 / 600 }, Infinity);
  expect(beside.occurrences.map(o => Math.round(o.box.x0 * 600))).toEqual([80, 480]);
});

it("follows a faint curved rim past straight extensions at both tangencies", async () => {
  const bowl = (x: number): Stroke[] => [
    { points: [[x - 8, 114], [x - 9, 108], [x - 10, 102], [x - 10, 96]] },
    { points: [[x - 10, 96], [x - 9, 92], [x - 7, 89], [x - 4, 87], [x, 86]] },
    { points: [[x, 86], [x + 4, 87], [x + 7, 89], [x + 9, 92], [x + 10, 96]] },
    { points: [[x + 10, 96], [x + 10, 102], [x + 9, 108], [x + 8, 114]] },
    { points: [[x + 8, 114], [x - 8, 114]] },
    { points: [[x - 10, 96], [x - 10, 128]] },
    { points: [[x + 10, 96], [x + 10, 128]] },
  ];
  const page = fictionalStrokesPage([...bowl(100), ...bowl(300).reverse()]);
  page.groups = [pen("#cccccc")];
  const direct = await identicalSymbolsAtPoint(reading(page), at(103), Infinity);
  expect(direct.occurrences.map(o => [o.box.x0 * 600, o.box.y1 * 600, o.doubts]))
    .toEqual([[90, 114, undefined], [290, 114, ["stroke"]]]);
  expect(await (await zones(page))(103)).toEqual(direct);
});

it("keeps a valid single-stroke symbol when the optional outline search reaches its cap", async () => {
  const hatch = Array.from({ length: 33000 }, (_, i): Stroke => {
    const x = 112 + i % 120 / 10, y = 110 + Math.floor(i / 120) / 20;
    return { points: [[x, y], [x + 0.3, y + 0.3]] };
  });
  const diamond = (x: number): Stroke => ({ closed: true, points: [[x - 5, 100], [x, 95], [x + 5, 100], [x, 105]] });
  const page = fictionalStrokesPage([diamond(100), diamond(300), ...hatch]);
  const result = await identicalSymbolsAtPoint(reading(page), at(), Infinity);
  expect(result.occurrences.map(o => Math.round(o.box.x0 * 600))).toEqual([95, 295]);
});

it("rejects a caption box and a thin partition but keeps short equipment codes", async () => {
  const page = fictionalStrokesPage([
    { closed: true, points: [[80, 95], [120, 95], [120, 105], [80, 105]] },
    { closed: true, points: [[200, 90], [200.8, 90], [200.8, 110], [200, 110]] },
  ]);
  page.texts = [{ str: "Local technique", x: 82, y: 102, width: 36, height: 5, angle: 0 }];
  for (const x of [100, 200]) expect((await identicalSymbolsAtPoint(reading(page), at(x), Infinity)).status).toBe("no_symbol");
  page.texts[0] = { ...page.texts[0], str: "P1", width: 6, x: 97 };
  expect((await identicalSymbolsAtPoint(reading(page), at(), Infinity)).status).toBe("vector");
});

function diffusers() {
  const strokes: Stroke[] = [];
  const styles: number[] = [];
  function add(group: number, points: [number, number][], closed = false) {
    styles.push(group);
    strokes.push({ points, closed });
  }
  for (const x of [100, 200, 300, 400, 500]) {
    const corners: [number, number][] = [[x - 10, 90], [x + 10, 90], [x + 10, 110], [x - 10, 110]];
    add(0, corners, true);
    // Bare paper, a hidden layer and a different pen must not become suggestions.
    if (x === 300) continue;
    for (let i = 0; i < 4; i++) {
      const [a, b] = corners[i], [c, d] = corners[(i + 1) % 4];
      for (let k = 0; k < 4; k++) {
        // The print sits just outside the white mask. None of the strokes share its vertices.
        const point = (n: number): [number, number] => [
          a + (c - a) * n / 4 + (d - b) * 0.02, b + (d - b) * n / 4 - (c - a) * 0.02,
        ];
        add(x === 400 ? 3 : x === 500 ? 4 : 1 + (k % 2), [point(k), point(k + 1)]);
      }
    }
  }
  const page = fictionalStrokesPage(strokes);
  page.layers = [{ id: "off", name: "Masqué", visible: false }];
  page.groups = [{ ...pen("#ffffff"), fill: true }, pen("#0000ff"), pen("#3333ff"),
    { ...pen("#0000ff"), layer: "off" }, pen("#ff0000")];
  page.paths.forEach((p, i) => { p.group = styles[i]; });
  return page;
}

it("requires visible ink around a mask and offers the other fragmented outline for review", async () => {
  const page = diffusers();
  const result = await identicalSymbolsAtPoint(reading(page), at(103), Infinity);
  expect(result.occurrences.map(o => [o.box.x0 * 600, o.doubts])).toEqual([[90, undefined], [190, ["stroke"]]]);
  expect(await (await zones(page))(103)).toEqual(result);
  const legend = await identicalSymbolsAtPoint({ ...reading(page), onInstallation: p => p.x < 150 }, at(), Infinity);
  expect(legend.occurrences.map(o => [o.legend, o.doubts])).toEqual([[false, undefined], [true, undefined]]);
  for (const x of [300, 400, 500]) {
    expect((await identicalSymbolsAtPoint(reading(page), at(x), Infinity)).occurrences).toEqual([]);
  }
});

it("allows a rounded screen tap near the inside edge of a verified mask without reaching outside", async () => {
  const page = diffusers(), compact = await zones(page);
  for (const [x, tolerance, count] of [[108.5, 0.05, 2], [112, 0.05, 0], [108.5, 1 / 600, 0]]) {
    const result = await identicalSymbolsAtPoint(reading(page), { ...at(x), tolerance }, Infinity);
    expect(result.occurrences).toHaveLength(count);
    expect(await compact(x, tolerance)).toEqual(result);
  }
});

function cover(page: VectorPageExtraction, x: number, radius: number, group = 0) {
  const start = page.points.length / 2;
  const l = x - radius, r = x + radius, t = 100 - radius, b = 100 + radius;
  page.points = Float32Array.of(...page.points, l, t, r, t, r, b, l, b);
  page.paths.push({ group, start, count: 4, closed: true });
}

it.each([100, 200])("excludes an outlined mask painted over at %i on full and compact pages", async x => {
  const page = diffusers();
  // Keep another visible copy so a covered model cannot be silently replaced.
  page.paths.forEach(p => { if (p.group === 4) p.group = 1; });
  cover(page, x, 12);
  const expected = x === 100 ? [] : [90, 490];
  const result = await identicalSymbolsAtPoint(reading(page), at(), Infinity);
  expect(result.occurrences.map(o => Math.round(o.box.x0 * 600))).toEqual(expected);
  expect(await (await zones(page))(100)).toEqual(result);
});

it("checks distant fill vertices and honours hidden layers and ink redrawn over the paint", async () => {
  const page = diffusers();
  page.groups.push({ ...pen("#999999"), fill: true });
  cover(page, 200, 80, 5);
  expect((await (await zones(page))(100))?.occurrences).toEqual([]);
  page.groups[5].layer = "off";
  expect((await (await zones(page))(100))?.occurrences).toHaveLength(2);
  page.groups[5].layer = null;
  const repaint = page.paths.slice(18, 34);
  for (const p of repaint) {
    const start = page.points.length / 2;
    page.points = Float32Array.of(...page.points, ...page.points.slice(2 * p.start, 2 * (p.start + p.count)));
    page.paths.push({ ...p, start });
  }
  expect((await (await zones(page))(100))?.occurrences).toHaveLength(2);
});

it("does not offer faint curves under an opaque area", async () => {
  const page = fictionalStrokesPage([ring(100), ring(500)]);
  page.groups = [pen("#cccccc"), { ...pen("#ffffff"), fill: true }];
  cover(page, 500, 48, 1);
  expect((await (await zones(page))(100))?.occurrences).toEqual([]);
});

it("keeps a partly labelled diffuser for review but rejects a sliver", async () => {
  const page = diffusers();
  cover(page, 212, 12);
  expect((await (await zones(page))(100))?.occurrences[1]?.doubts).toEqual(["stroke"]);
  cover(page, 203, 12);
  expect((await (await zones(page))(100))?.occurrences).toEqual([]);
});

it("preserves the visible hole in a compound fill", async () => {
  const page = diffusers();
  page.groups.push({ ...page.groups[0], compoundFill: 1 }, { ...page.groups[0], compoundFill: 1, knockout: true });
  cover(page, 200, 80, 5);
  cover(page, 200, 12, 6);
  expect((await (await zones(page))(100))?.occurrences).toHaveLength(2);
});

it("checks paint at the actual inset stroke even when the white background is wider", async () => {
  const page = fictionalStrokesPage([]);
  page.groups = [{ ...pen("#ffffff"), fill: true }, { ...pen("#0000ff"), width: 0.2 }];
  for (const x of [100, 200]) {
    cover(page, x, 10);
    cover(page, x, 9.55, 1);
    const stroke = page.paths[page.paths.length - 1];
    page.points = Float32Array.of(...page.points, ...page.points.slice(2 * stroke.start, 2 * stroke.start + 2));
    stroke.count++;
    cover(page, x, 9.8);
  }
  expect(await saturated(page)).toEqual({ status: "limited", example: null, occurrences: [] });
});

async function saturated({ paths, ...page }: VectorPageExtraction) {
  const n = 120001;
  const points = new Float32Array(page.points.length + 4 * n);
  points.set(page.points);
  for (let i = 0; i < n; i++) points.set([260, 100, 261, 101], page.points.length + 4 * i);
  const pathRuns = Uint32Array.of(...paths.flatMap(p => [p.group, 1, p.count, Number(p.closed)]), 1, n, 2, 0);
  const compact = await symbolZones({ ...page, points, pathRuns, pathCount: paths.length + n });
  return compact.find({ jobId: "test", planFileId: "test", page: 1, at: at() }, Infinity, () => false);
}

function insetFixtures(segments: number) {
  const strokes: Stroke[] = [];
  const backgrounds = new Set<number>();
  for (const [x, w, radius, h = 11] of [[100, 20, 10], [200, 17, 10], [320, 17, 7], [410, 17, 10], [500, 20, 10, 14]]) {
    backgrounds.add(strokes.length);
    const top = 100 - h, bottom = 100 + h;
    strokes.push({ closed: true, points: [[x - w, top], [x + w, top], [x + w, bottom], [x - w, bottom]] });
    // The backing is shortened at the service duct. Only part of its perimeter is printed.
    strokes.push({ points: [[x - w, top], [x + w, top]] }, { points: [[x + w, top], [x + w, bottom]] },
      { points: [[x + w, bottom], [x - w + 9, bottom]] });
    const vertex = (i: number): [number, number] => [x + radius * Math.cos(i * 2 * Math.PI / segments),
      100 + (segments === 512 ? 6 : 8) * Math.sin(i * 2 * Math.PI / segments)];
    for (let i = 0; i < segments; i++) {
      if (x === 410 && i === 17) continue;
      strokes.push({ points: [vertex(i), vertex(i + 1)] });
    }
  }
  const page = fictionalStrokesPage(strokes);
  page.groups = [pen("#000000")];
  for (const id of backgrounds) page.paths[id].group = page.groups.push({ ...pen("#ffffff"), fill: true, compoundFill: id }) - 1;
  return page;
}

it.each([288, 512])("pairs interrupted housings with %i segments, rejecting different or open rims", async segments => {
  const page = insetFixtures(segments);
  const result = await identicalSymbolsAtPoint(reading(page), at(), Infinity);
  expect(result.occurrences.map(o => [Math.round(o.box.x0 * 600), o.doubts])).toEqual([[80, undefined], [183, ["stroke"]]]);
  expect(await (await zones(page))(100)).toEqual(result);
  expect((await saturated(page))?.occurrences).toEqual(result.occurrences);
  cover(page, 200, 10.5, page.groups.push({ ...pen("#ffffff"), fill: true }) - 1);
  expect((await saturated(page))?.occurrences).toEqual([]);
});

it("still checks printed contours directly when a dense neighbour prevents building the zone index", async () => {
  const result = await saturated(diffusers());
  expect(result?.status).toBe("limited");
  expect(result?.occurrences.map(o => [o.box.x0 * 600, o.doubts])).toEqual([[90, undefined], [190, ["stroke"]]]);
});

it.each([false, true])("ignores ink hidden behind a later white mask without a local index (ambiguous %s)", async ambiguous => {
  const page = fictionalStrokesPage([]);
  page.groups = [{ ...pen("#ffffff"), fill: true, ...(ambiguous ? { ambiguousFill: true } : {}) },
    { ...pen("#0000ff"), width: 0.2 }];
  const n = 120001;
  const points = new Float32Array(40 + n * 4);
  const runs: number[] = [];
  let start = 0;
  for (const x of [100, 420]) {
    points.set([x - 9.7, 90.3, x + 9.7, 90.3, x + 9.7, 109.7, x - 9.7, 109.7, x - 9.7, 90.3,
      x - 10, 90, x + 10, 90, x + 10, 110, x - 10, 110, x - 10, 90], start);
    start += 20;
    runs.push(1, 1, 5, 1, 0, 1, 5, 1);
  }
  for (let i = 0; i < n; i++) points.set([230, 130, 231, 131], start + 4 * i);
  const compact = await symbolZones({ ...page, points, pathRuns: Uint32Array.of(...runs, 1, n, 2, 0), pathCount: n + 4 });
  const result = await compact.find({ jobId: "test", planFileId: "test", page: 1, at: at() }, Infinity, () => false);
  expect(result).toEqual({ status: "limited", example: null, occurrences: [] });
});

it("uses the bounds of an ambiguous white fill only with independent ink on all four sides", async () => {
  const page = diffusers();
  page.groups[0].ambiguousFill = true;
  expect((await identicalSymbolsAtPoint(reading(page), at(), Infinity)).occurrences).toHaveLength(2);
  // Two missing fragments on the top edge of the first frame.
  page.paths[1].clipped = 1;
  page.paths[2].clipped = 1;
  expect((await identicalSymbolsAtPoint(reading(page), at(), Infinity)).occurrences).toEqual([]);
});

it("excludes repeated labels, clipped strokes and hidden outlines", async () => {
  const page = diffusers();
  page.texts = [100, 200].map(x => ({ str: "A", width: 5, height: 6, angle: 0, x: x - 2, y: 102 }));
  expect((await identicalSymbolsAtPoint(reading(page), at(), Infinity)).occurrences).toEqual([]);
  page.texts = [];
  page.paths.forEach(p => { if (p.group === 2) p.clipped = 1; });
  expect((await identicalSymbolsAtPoint(reading(page), at(), Infinity)).occurrences).toEqual([]);
  expect((await identicalSymbolsAtPoint(reading(page), at(), Infinity, { aborted: () => true })).status).toBe("limited");
});

it("only suggests rendering an ambiguous fill when crossed by a separate printed stroke", async () => {
  const page = fictionalStrokesPage([
    { points: [[94, 92], [106, 92], [105, 93], [94, 92]], closed: true },
    { points: [[94, 92], [105, 93], [106, 108], [94, 92]], closed: true },
    { points: [[106, 108], [94, 108], [95, 107], [106, 108]], closed: true },
    { points: [[95, 107], [105, 93]] },
  ]);
  page.groups = [{ ...pen("#111111"), fill: true, ambiguousFill: true }, pen("#111111")];
  page.paths[3].group = 1;
  const hint = vi.fn();
  const result = await identicalSymbolsAtPoint(reading(page), at(), Infinity, {}, hint);
  expect(result.occurrences).toEqual([]);
  expect(hint).toHaveBeenCalledOnce();
  page.paths.pop();
  page.points = Float32Array.of(...page.points.slice(0, -4), 95, 95, 105, 95, 105, 105, 95, 105);
  page.paths.push({ group: 1, start: 12, count: 4, closed: true });
  await identicalSymbolsAtPoint(reading(page), at(), Infinity, {}, hint);
  page.paths.pop();
  await identicalSymbolsAtPoint(reading(page), at(), Infinity, {}, hint);
  expect(hint).toHaveBeenCalledOnce();
});
