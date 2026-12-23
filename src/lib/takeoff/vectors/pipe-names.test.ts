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
// - the blank between two windows of the page is measured as pipe because a name is printed there.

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
});
