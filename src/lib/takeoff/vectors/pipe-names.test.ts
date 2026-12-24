import { describe, expect, it } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// The names a line writes in its own gaps (« — EF — EF — », a CAD linetype with text), on an invented sheet without
// layers. Ways it could fail, written before the change:
// - the line stays « à revoir » although it names itself, or only a pale red or blue line is read;
// - a colour held because it is a tint of a legend colour stays held although its line writes another network;
// - a single name, or names of two networks, class the line;
// - a line a name merely lies across, or stands beside, takes its network;
// - the names are left out of the pipe's length, or its size stops at each of them;
// - two pieces out of line, a gap with a name printed beside it, or one that names another network, are joined;
// - the blank between two windows of the page is measured as pipe because a name is printed there;
// - a line whose word is no name we know loses each of its gaps, on a curve too, or a note printed once between two pipes,
//   in another colour or beside them joins them.

type Line = { color: string; points: number[]; clipped?: number };
const HEIGHT = 6;
/** Sheet points that are 1 m on site at 1/50. */
const METRE = 56.692;

const text = (str: string, x: number, y: number, degrees = 0): VectorText =>
  ({ str, x, y, width: 0.6 * HEIGHT * str.length, height: HEIGHT, angle: (-degrees * Math.PI) / 180 });

/** A horizontal line of dashes of 40 pt, each gap holding its name. */
function named(color: string, y: number, names: readonly string[]) {
  const lines: Line[] = [], texts: VectorText[] = [];
  let x = 200;
  for (const name of names) {
    lines.push({ color, points: [x, y, x + 40, y] });
    const label = text(name, x + 42, y + HEIGHT / 2);
    texts.push(label);
    x += 44 + label.width;
  }
  lines.push({ color, points: [x, y, x + 40, y] });
  return { lines, texts, length: Math.round(((x + 40 - 200) / METRE) * 10) / 10 };
}

function read(parts: readonly { lines?: readonly Line[]; texts?: readonly VectorText[] }[]) {
  const lines = parts.flatMap((part) => part.lines ?? []), points: number[] = [], paths: VectorPath[] = [];
  const colors = [...new Set(lines.map(({ color }) => color))];
  const groups: VectorGroupKey[] = colors.map((color) => ({ layer: null, color, width: 0.7, dash: null }));
  for (const line of lines) {
    paths.push({ group: colors.indexOf(line.color), start: points.length / 2, count: line.points.length / 2, closed: false,
      ...(line.clipped && { clipped: line.clipped }) });
    points.push(...line.points);
  }
  const extraction: VectorPageExtraction = {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: [], groups, texts: parts.flatMap((part) => [...part.texts ?? []]),
    paths, points: Float32Array.from(points),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
  const reading = readVectorPage(extraction, { calibration: { page: 1, denominator: 50, source: "test" }, clock: () => 0 });
  return { totals: (reading.networks?.totals ?? []).map(({ network, dn, length_m }) => [network, dn, Math.round((length_m ?? 0) * 10) / 10]),
    classOf: (color: string) => reading.groups.find((group) => group.colors.includes(color))?.class ?? null };
}

const BLUE = "#0060e0", RED = "#fa0000", ORANGE = "#ff8030";
/** A legend naming two networks by their colour, its samples left of the names. */
const legend = (rows: readonly [string, string][]) => ({
  lines: rows.map(([color], index): Line => ({ color, points: [40, 57 + 20 * index, 90, 57 + 20 * index] })),
  texts: rows.map(([, name], index) => text(name, 100, 60 + 20 * index)),
});

describe("the names a line writes in its gaps", () => {
  it("names a line that writes its network twice, whatever its colour", () => {
    const { classOf } = read([named(BLUE, 300, ["EF", "EF"]), named(RED, 500, ["CHf-R4", "CHf-R4"])]);
    expect([BLUE, RED].map(classOf)).toEqual(["EF", "HW"]);
  });

  it("names a line whose colour is only a tint of the legend's", () => {
    const rows = legend([["#003fff", "Eau froide"], ["#b95b00", "Eaux vannes"]]);
    expect(read([rows, named("#006edd", 300, ["CHf-R5", "CHf-R5", "CHf-R5"])]).classOf("#006edd")).toBe("HW");
  });

  it("leaves a line « à revoir » with a single name, or two networks", () => {
    expect(read([named(BLUE, 300, ["EF"])]).classOf(BLUE)).toBeNull();
    expect(read([named(BLUE, 300, ["EF", "ECS", "EF", "ECS"])]).classOf(BLUE)).toBeNull();
  });

  it("gives no network to a line that names cross or run beside", () => {
    const beside = [220, 320, 420].map((x) => text("EF", x, 292)), across = [220, 320, 420].map((x) => text("EF", x, 300, 90));
    for (const texts of [beside, across]) expect(read([{ lines: [{ color: ORANGE, points: [200, 303, 600, 303] }], texts }]).classOf(ORANGE)).toBeNull();
  });
});

describe("the length of a line that writes its name in its gaps", () => {
  const water = legend([[BLUE, "Eau froide"], [RED, "Eaux usées"]]);
  const pieces = (color: string, second = 300): Line[] => [{ color, points: [200, 300, 300, 300] }, { color, points: [320, second, 420, second] }];
  const metres = (parts: Parameters<typeof read>[0]) => read([water, ...parts]).totals;

  it("measures the names with the line, and gives the whole line the size written in one of them", () => {
    const line = named(BLUE, 300, ["EF", "EF", "EF"]);
    expect(metres([line])).toEqual([["EF", null, line.length]]);
    const sized = named(BLUE, 300, ["EF", "EF Ø20", "EF"]);
    expect(metres([sized])).toEqual([["EF", 20, sized.length]]);
  });

  it("joins neither two pieces out of line, nor a gap whose name is beside it or of another network", () => {
    const apart = [["EF", null, 3.5]], inside = text("EF", 304, 303);
    expect(metres([{ lines: pieces(BLUE), texts: [inside] }])).toEqual([["EF", null, 3.9]]);
    expect(metres([{ lines: pieces(BLUE, 303), texts: [inside] }])).toEqual(apart);
    expect(metres([{ lines: pieces(BLUE), texts: [text("EF", 304, 294)] }])).toEqual(apart);
    expect(metres([{ lines: pieces(RED), texts: [inside] }])).toEqual([["EU", null, 3.5]]);
  });

  it("does not join two pieces the page's clip cut beside the name, on either side", () => {
    const inside = text("EF", 304, 303), cut = (...ends: number[]) => pieces(BLUE).map((line, index) => ({ ...line, clipped: ends[index] }));
    for (const lines of [cut(2, 1), cut(2, 0), cut(0, 1)]) expect(metres([{ lines, texts: [inside] }])).toEqual([["EF", null, 3.5]]);
    // Cut at its far ends only, the line still writes its name in its gap.
    expect(metres([{ lines: cut(1, 2), texts: [inside] }])).toEqual([["EF", null, 3.9]]);
  });

  it("joins the pieces whose gap a mark of their pen fills (« — ++ — »), and no mark of another pen", () => {
    const mark = (str: string, color?: string, y = 303): VectorText => ({ ...text(str, 304, y), ...(color && { color }) });
    expect(metres([{ lines: pieces(BLUE), texts: [mark("++", BLUE)] }])).toEqual([["EF", null, 3.9]]);
    for (const other of [mark("++", RED), mark("++"), mark("++", BLUE, 294), mark("-", BLUE), mark("A2", BLUE)]) {
      expect(metres([{ lines: pieces(BLUE), texts: [other] }])).toEqual([["EF", null, 3.5]]);
    }
  });
});

describe("the word of a line that names no network we know (« — XK — XK — »)", () => {
  const water = legend([[BLUE, "Eau froide"], [RED, "Eaux usées"]]);
  const inPen = ({ lines, texts, length }: ReturnType<typeof named>, color = BLUE) => ({ lines, length, texts: texts.map((one) => ({ ...one, color })) });
  const metres = (parts: Parameters<typeof read>[0]) => read([water, ...parts]).totals.map(([, , length]) => length);

  it("is part of its length, where the line writes it twice at least", () => {
    const line = inPen(named(BLUE, 300, ["XK", "XK", "XK"]));
    expect(metres([line])).toEqual([line.length]);
    // Once, it may be a note between two pipes: two dashes of 40 pt.
    expect(metres([inPen(named(BLUE, 300, ["XK"]))])).toEqual([1.4]);
  });

  it("bridges a curve under its word", () => {
    // Arcs of 12° on a circle of 300 pt, 8° of dash and 4° of blank.
    const at = (degrees: number) => [500 + 300 * Math.cos((degrees * Math.PI) / 180), 420 + 300 * Math.sin((degrees * Math.PI) / 180)];
    const lines = [0, 1, 2, 3, 4].map((k): Line => ({ color: BLUE, points: [...at(12 * k), ...at(12 * k + 8)] }));
    const texts = [0, 1, 2, 3].map((k): VectorText => {
      const middle = 12 * k + 10, [x, y] = at(middle), up = ((middle + 90) * Math.PI) / 180, width = 7.2;
      return { str: "XK", x: x - (width / 2) * Math.cos(up) - (HEIGHT / 3) * Math.sin(up), y: y - (width / 2) * Math.sin(up) + (HEIGHT / 3) * Math.cos(up), width, height: HEIGHT, angle: up, color: BLUE };
    });
    expect(metres([{ lines, texts }])[0]).toBeCloseTo((56 * (Math.PI / 180) * 300) / METRE, 0);
  });

  it("is neither a word of another colour nor one written beside the gap", () => {
    const names = named(BLUE, 300, ["XK", "XK", "XK"]), apart = [Math.round((160 / METRE) * 10) / 10];
    expect(metres([inPen(names, RED)])).toEqual(apart);
    expect(metres([names])).toEqual(apart);
    expect(metres([inPen({ ...names, texts: names.texts.map((one) => ({ ...one, y: one.y - 9 })) })])).toEqual(apart);
  });
});

describe("a name in a line, and what stands round it (relecture 1699)", () => {
  const water = legend([[BLUE, "Eau froide"], [RED, "Eaux usées"]]);
  const pipe = (...xs: number[]): Line => ({ color: BLUE, points: [xs[0], 300, xs[1], 300] });
  it("joins no pipe through an appliance that holds the name", () => {
    const frame: Line = { color: "#000000", points: [300, 288, 324, 288, 324, 312, 300, 312, 300, 288] };
    const { totals } = read([water, { lines: [pipe(200, 300), pipe(324, 700), frame], texts: [text("EF", 308.4, 303), text("EF Ø32", 210, 294)] }]);
    expect(totals.filter(([network]) => network === "EF")).toEqual([["EF", null, 6.6], ["EF", 32, 1.8]]);
  });
  it("gives its one size and its whole length to a dashed line that writes its name", () => {
    const lines: Line[] = [], texts: VectorText[] = [];
    let x = 200;
    const dashes = () => { for (let k = 0; k < 6; k++, x += 16) lines.push(pipe(x, x + 12)); x -= 4; };
    dashes();
    for (const name of ["EF", "EF Ø20", "EF"]) { const label = text(name, x + 2, 303); texts.push(label); x += 4 + label.width; dashes(); }
    expect(read([water, { lines, texts }]).totals.filter(([, dn]) => dn !== null)).toEqual([["EF", 20, Math.round(((x - 200) / METRE) * 10) / 10]]);
  });
  it.each([2, 9, 12])("carries a size past a name (room %d) and then a crossing", (room) => {
    const end = 300 + 2 * room + 7.2, riser: Line = { color: RED, points: [422, 200, 422, 400] };
    const { totals } = read([water, { lines: [pipe(200, 300), pipe(end, 420), pipe(424, 800), riser], texts: [text("EF", 300 + room, 303), text("EF Ø20", 350, 294)] }]);
    expect(totals.filter(([, dn]) => dn !== null)).toEqual([["EF", 20, 10.6]]);
  });
  it("reads no name printed across a dashed line as that line's", () => {
    const orange = Array.from({ length: 40 }, (_, k): Line => ({ color: ORANGE, points: [100 + 16 * k, 399, 110 + 16 * k, 399] }));
    const walls = [[60, 200, 1100, 200], [60, 780, 1100, 780], [60, 200, 60, 780]].map((points): Line => ({ color: "#888888", points }));
    const names = [150, 420], leaders = names.map((x): Line => ({ color: "#000000", points: [x, 406, x + 28, 406, x + 50, 500] }));
    const { classOf } = read([{ lines: [...walls, ...orange, { color: BLUE, points: [100, 500, 100 + 10 * METRE, 500] }, ...leaders], texts: names.map((x) => ({ ...text("EF Ø20", x, 403), width: 26.4, height: 8 })) }]);
    expect(classOf(ORANGE)).toBeNull();
  });
});
