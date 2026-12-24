import { describe, expect, it, vi } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { SegmentIndex } from "@/lib/takeoff/vectors/geometry";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// What a rule of the reading may not do to a pipe: each drawing below looks like a symbol, a frame, a legend, a gap or the
// second edge of something, and is a pipe a member would miss, or the reverse, a blank he would find counted. Every page,
// colour and label is fictional; lengths are in points of the sheet, read at 1/50 unless said.

const COLORS = { EF: "#0000ff", EU: "#ff8000", EP: "#00a000", HW: "#d01020", ECS: "#ff00ff", BLACK: "#000000", UNKNOWN: "#8000c0" } as const;
type Pen = keyof typeof COLORS;
const NAMES = { EF: "Eau froide", EU: "Eaux usées", EP: "Eaux pluviales", HW: "Chauffage", ECS: "Eau chaude sanitaire" } as const;
type Stroke = { pen: Pen; points: readonly number[]; width?: number; dash?: string; closed?: boolean; filled?: boolean };
const line = (pen: Pen, ...points: number[]): Stroke => ({ pen, points });
const box = (pen: Pen, x0: number, y0: number, x1: number, y1: number, filled = false): Stroke => ({ pen, points: [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0], closed: true, filled });
const text = (str: string, x: number, y: number, height = 6): VectorText => ({ str, x, y, width: 0.55 * height * str.length, height, angle: 0 });

/** One A3 page, or a larger one, with the legend of its networks. */
function page(strokes: readonly Stroke[], texts: readonly VectorText[], width = 1190.55, height = 841.89): VectorPageExtraction {
  const legend = Object.entries(NAMES) as Array<[keyof typeof NAMES, string]>, groups: VectorGroupKey[] = [], known = new Map<string, number>(), paths: VectorPath[] = [], points: number[] = [];
  for (const { pen, points: corners, width: thick = 0.5, dash = null, closed = false, filled } of [...legend.map(([pen], k) => line(pen, 40, 57 + 24 * k, 80, 57 + 24 * k)), ...strokes]) {
    const key: VectorGroupKey = { layer: null, color: COLORS[pen], width: thick, dash }, id = JSON.stringify(key), group = known.get(id) ?? groups.push(key) - 1;
    known.set(id, group);
    paths.push({ group, start: points.length / 2, count: corners.length / 2, closed, ...(filled && { filled: true }) });
    for (const value of corners) points.push(value);
  }
  return { page: 1, pages: 1, width, height, userUnit: 1, rotate: 0, layers: [], groups, paths, points: Float32Array.from(points),
    texts: [text("Légende", 40, 45, 8), ...legend.map(([, name], k) => text(name, 90, 60 + 24 * k, 8)), ...texts],
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 } };
}
const readPage = (extraction: VectorPageExtraction, denominator = 50) => readVectorPage(extraction, { calibration: { page: 1, denominator, source: "test" }, clock: () => 0 }).networks;
/** The lengths of a page, by network and size; « ? » those left to be checked. */
function lengths(strokes: readonly Stroke[], texts: readonly VectorText[] = [], denominator = 50) {
  const found: Record<string, number> = {};
  for (const { network, dn, length_pt, reviewExtent } of readPage(page(strokes, texts), denominator)?.runs ?? []) {
    const key = `${network ?? "?"}${dn === null ? "" : ` ${dn}`}${reviewExtent ? " ?" : ""}`;
    found[key] = (found[key] ?? 0) + length_pt;
  }
  return Object.fromEntries(Object.entries(found).map(([key, length]) => [key, Math.round(length)]));
}

describe("a dense sheet", () => {
  it("is read along each pipe, not whole for each of them: a heated floor over an architect's plan", () => {
    // 20 rooms of 5 m by 5 m, their loop at a pitch of 15 cm, over 60,000 short strokes on an A0 sheet.
    let seed = 1;
    const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const plan = Array.from({ length: 60_000 }, () => { const x = 200 + 3100 * next(), y = 20 + 2300 * next(); return { pen: "BLACK", width: 0.2, points: [x, y, x + 12 * next(), y + 12 * next()] } as const; });
    const loops = Array.from({ length: 20 }, (_, room) => ({ pen: "HW", points: Array.from({ length: 33 }, (_row, k) => {
      const x = 230 + 310 * (room % 5), y = 60 + 310 * Math.floor(room / 5) + 8.504 * k;
      return k % 2 ? [x + 283, y, x, y] : [x, y, x + 283, y];
    }).flat() }) as const);
    const near = vi.spyOn(SegmentIndex.prototype, "near");
    const networks = readPage(page([...plan, ...loops], [], 3370, 2384));
    const read = near.mock.results.reduce((sum, { value }) => sum + (value as number[]).length, 0);
    near.mockRestore();
    // Their loops, and none of the 27 pt from one room to the next.
    expect(Math.abs((networks?.totals ?? []).reduce((sum, { length_pt }) => sum + length_pt, 0) / (20 * (33 * 283 + 32 * 8.504)) - 1)).toBeLessThan(0.01);
    // Forty times the strokes of the sheet for all the rules together; one rule alone read it more than a hundred times.
    expect(read / 60_000).toBeLessThan(40);
  });
});

describe("a blank a sheet repeats", () => {
  it("is the pitch of a heated floor, whose loops both turn there", () => {
    const loop = Array.from({ length: 33 }, (_, k) => (k % 2 ? [583, 200 + 8.504 * k, 300, 200 + 8.504 * k] : [300, 200 + 8.504 * k, 583, 200 + 8.504 * k])).flat();
    expect(lengths([line("HW", ...loop)])).toEqual({ HW: Math.round(33 * 283 + 32 * 8.504) });
  });

  it("is the room between several loops, whatever their pitch and the scale of the sheet", () => {
    // Pitch, length of a loop and room between two, in points: 15 cm, 3 m and 40 cm at 1/100, then 10 cm, 3 m and 30 cm at 1/50.
    for (const [denominator, pitch, long, apart, rows] of [[100, 4.252, 85.04, 11.339, 21], [50, 5.669, 170.08, 17.008, 31]]) {
      const loops = [0, 1, 2, 3].flatMap((column) => [0, 1].map((band) => ({ x: 200 + column * (long + apart), y: 200 + band * (rows * pitch + 30) }))).map(({ x, y }) =>
        line("HW", ...Array.from({ length: rows }, (_, k) => (k % 2 ? [x + long, y + pitch * k, x, y + pitch * k] : [x, y + pitch * k, x + long, y + pitch * k])).flat()));
      expect(Object.values(lengths(loops, [], denominator)).reduce((sum, length) => sum + length, 0)).toBeCloseTo(8 * (rows * long + (rows - 1) * pitch), -1);
    }
  });

  it("is no chord of a curve, a ring or a soft pipe in waves", () => {
    const along = (corners: readonly number[]) => corners.reduce((sum, value, k) => (k < 2 || k % 2 ? sum : sum + Math.hypot(value - corners[k - 2], corners[k + 1] - corners[k - 1])), 0);
    const rings = [30, 45, 60].map((radius) => Array.from({ length: 33 }, (_, k) => [600 + radius * Math.cos((k * Math.PI) / 16), 400 + radius * Math.sin((k * Math.PI) / 16)]).flat());
    const waves = Array.from({ length: 126 }, (_, k) => [200 + 4 * k, 400 + 25 * Math.sin(k / 10)]).flat();
    for (const curve of [...rings, waves]) expect(lengths([line("EF", ...curve)]).EF).toBeCloseTo(along(curve), -1);
  });

  it("is the wall between the rooms of a hotel, each with its own pipe", () => {
    const rooms = [300, 500].flatMap((y) => Array.from({ length: 10 }, (_, k) => 170 + 100 * k).flatMap((x) =>
      [line("EF", x, y, x + 80, y), line("BLACK", x + 86, y - 60, x + 86, y + 60), line("BLACK", x + 94, y - 60, x + 94, y + 60)]));
    expect(lengths(rooms)).toEqual({ EF: 1600 });
  });
});

describe("three pipes side by side", () => {
  it.each([8, 12, 20])("between two manifolds are three, %s pt apart", (pitch) => {
    const pipes = [0, 1, 2].map((k) => line("EF", 300, 400 + pitch * k, 700, 400 + pitch * k)), manifolds = [300, 700].map((x) => line("EF", x, 400, x, 400 + 2 * pitch));
    expect(lengths([...pipes, ...manifolds])).toEqual({ EF: 1200 + 4 * pitch });
  });

  it.each([4, 6, 10])("are a supply, its return and a pipe nobody has named yet between them, %s pt apart", (pitch) => {
    expect(lengths([line("EF", 200, 400, 900, 400), line("UNKNOWN", 200, 400 + pitch, 900, 400 + pitch), line("EF", 200, 400 + 2 * pitch, 900, 400 + 2 * pitch)]).EF).toBe(1400);
  });
});

describe("a circle", () => {
  it("is a pipe laid in a ring when it is wider than a symbol", () => {
    const ring = (radius: number): Stroke => ({ pen: "EF", closed: true, points: Array.from({ length: 65 }, (_, k) => [600 + radius * Math.cos((k * Math.PI) / 32), 400 + radius * Math.sin((k * Math.PI) / 32)]).flat() });
    expect(lengths([ring(100), line("EF", 200, 400, 500, 400)]).EF).toBeCloseTo(300 + 2 * Math.PI * 100, -1);
    expect(lengths([ring(12), line("EF", 200, 400, 588, 400)])).toEqual({ EF: 388 });
  });

  it("is that pipe too when a printer fills its line in triangles, not the disc of a tank", () => {
    const corner = (radius: number, k: number) => [600 + radius * Math.cos((k * Math.PI) / 24), 400 + radius * Math.sin((k * Math.PI) / 24)];
    const fill = (...points: number[][]): Stroke => ({ pen: "EF", width: 0, closed: true, filled: true, points: [...points, points[0]].flat() });
    const band = (inner: number, outer: number) => Array.from({ length: 48 }, (_, k) => [fill(corner(inner, k), corner(outer, k), corner(outer, k + 1)), fill(corner(inner, k), corner(outer, k + 1), corner(inner, k + 1))]).flat();
    expect(lengths(band(100, 102)).EF).toBeGreaterThan(600);
    expect(lengths(band(11, 12))).toEqual({});
    expect(lengths(Array.from({ length: 48 }, (_, k) => fill([600, 400], corner(100, k), corner(100, k + 1))))).toEqual({});
  });
});

describe("a pipe that prints its size", () => {
  it("is no surface, filled at its width piece by piece, straight or with elbows", () => {
    const pieces = [300, 500, 700].map((x) => box("EP", x, 300, x + 200, 324, true));
    expect(lengths(pieces)).toEqual({});
    // Counted by both its edges, as before the rule: too much, which the sheet shows, rather than nothing.
    expect(lengths(pieces, [text("EP Ø400", 580, 296)])["EP 400"]).toBeGreaterThanOrEqual(600);
    // No wider than a pipe on paper, it is one, whatever is printed.
    expect(lengths([300, 500, 700].map((x) => box("EP", x, 300, x + 200, 305, true)))).toEqual({ EP: 600 });
    const mitred = [[300, 300, 600, 300, 611, 311, 300, 311], [600, 300, 611, 311, 611, 600, 600, 611], [611, 600, 900, 600, 900, 611, 600, 611]]
      .map((corners): Stroke => ({ pen: "EU", points: [...corners, corners[0], corners[1]], closed: true, filled: true }));
    expect(lengths(mitred, [text("EU Ø200", 400, 296)])["EU 200"]).toBeGreaterThanOrEqual(900);
  });

  it("is no radiator, drawn in closed boxes all alike", () => {
    const drains = [300, 450, 600].map((x) => box("EU", x, 400, x + 50, 406.2, true));
    expect(lengths(drains)).toEqual({});
    expect(lengths(drains, [300, 450, 600].map((x) => text("EU Ø100", x + 10, 396)))).toEqual({ "EU 100": 150 });
  });

  it("is no sample of a legend, three networks one under the other and named at their ends", () => {
    const drawn = (from: number) => (["EF", "ECS", "HW"] as const).map((pen, k) => line(pen, from, 400 + 14 * k, 580, 400 + 14 * k)), names = (...texts: string[]) => texts.map((name, k) => text(name, 590, 402 + 14 * k));
    expect(Object.values(lengths(drawn(500), names("EF Ø32", "ECS Ø25", "Chauffage DN 20")))).toEqual([80, 80, 80]);
    // The same sizes in another writing.
    expect(Object.values(lengths(drawn(500), names("EF 14/16", "ECS 20x2,0", "Chauffage 16x2")))).toEqual([80, 80, 80]);
    expect(lengths(drawn(500), names("Alimentation", "Production", "Radiateurs"))).toEqual({});
    expect(lengths(drawn(500), names("Tubulação pluvial Ø100mm", "Tubulação esgoto Ø100mm", "Tubulação esgoto Ø50mm"))).toEqual({});
    // Longer than any sample, they are pipes without their sizes too.
    expect(Object.values(lengths(drawn(400), names("Alimentation", "Production", "Radiateurs")))).toEqual([180, 180, 180]);
  });
});

describe("what a road plan draws in the pen of its drains", () => {
  const PIPE = line("EP", 200, 300, 800, 300);

  it("is the frame of its title block, not the loop of a heated room", () => {
    const [x0, y0, x1, y1] = [900, 560, 1180, 830], sides = [line("EP", x0, y0, x1, y0), line("EP", x1, y0, x1, y1), line("EP", x1, y1, x0, y1), line("EP", x0, y1, x0, y0)];
    const cells = [text("Échelle : 1/50", 910, 800), text("Date : 01/02/2026", 1000, 800), text("Dessiné par", 1090, 800), text("Indice A", 910, 820)];
    expect(lengths([PIPE, ...sides, box("EP", 920, 580, 1160, 640)], cells)).toEqual({ EP: 600 });
    // A box in the middle of the sheet, or one a drain leaves, is not the sheet's.
    expect(lengths([PIPE, ...sides, line("EP", 700, 700, 1000, 700)], cells).EP).toBeGreaterThan(1900);
    expect(lengths([PIPE, box("HW", 900, 560, 1180, 830)], [text("Bureau 1", 1000, 700), text("12,40 m²", 1000, 710)])).toEqual({ EP: 600, HW: 1100 });
  });

  it("is the leaders of its levels, not the short branches that print a slope or a size", () => {
    const leaders = (count: number) => Array.from({ length: count }, (_, k) => line("EP", 210 + 80 * k, 400, 238 + 80 * k, 400, 250 + 80 * k, 440));
    const over = (count: number, str: string) => Array.from({ length: count }, (_, k) => text(str, 212 + 80 * k, 398, 8)), branch = 28 + Math.hypot(12, 40);
    expect(lengths([PIPE, ...leaders(6)], over(6, "51,50"))).toEqual({ EP: 600 });
    expect(lengths([PIPE, ...leaders(6)], over(6, "-115"))).toEqual({ EP: 600 });
    for (const written of ["1,5 %", "DN 40", "EP 1"]) expect(Object.values(lengths([PIPE, ...leaders(6)], over(6, written))).reduce((sum, length) => sum + length, 0)).toBeCloseTo(600 + 6 * branch, -1);
    // Two of them may be two pipes under a figure.
    expect(lengths([PIPE, ...leaders(2)], over(2, "51,50")).EP).toBeCloseTo(600 + 2 * branch, -1);
  });

  it("is not the branches of a row of flats, whatever figure is printed on their first step", () => {
    const main = line("EF", 200, 260, 1000, 260), risers = Array.from({ length: 6 }, (_, k) => line("EF", 230 + 120 * k, 260, 230 + 120 * k, 300));
    const branches = (down: number) => Array.from({ length: 6 }, (_, k) => line("EF", 230 + 120 * k, 300, 244 + 120 * k, 300, 244 + 120 * k, 300 + down));
    for (const down of [24, 160]) for (const written of [(k: number) => `${101 + k}`, () => "0,20", () => "2,50 m", (k: number) => `P ${k + 1}`, () => "51,50", () => ""]) {
      const over = Array.from({ length: 6 }, (_, k) => text(written(k), 232 + 120 * k, 299)).filter(({ str }) => str);
      expect(lengths([main, ...risers, ...branches(down)], over)).toEqual({ EF: 800 + 6 * (40 + 14 + down) });
    }
    // Nor are long pipes that start from an appliance under its number.
    const starts = Array.from({ length: 6 }, (_, k) => line("EF", 230 + 120 * k, 400, 252 + 120 * k, 400, 252 + 120 * k, 260)), rooms = Array.from({ length: 6 }, (_, k) => text(`${11 + k},50`, 232 + 120 * k, 399));
    expect(lengths([main, ...starts], rooms)).toEqual({ EF: 800 + 6 * (22 + 140) });
  });
});
