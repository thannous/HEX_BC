import { describe, expect, it } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// The legend's frame on a page with layers (findLegendFrames), on an invented storey. Ways it could fail, written before
// the change:
// - the samples of a framed legend, drawn on the layers of the networks, are counted as pipe;
// - the pipes of a frame without that title, of a frame that only holds the word lower down, or of a plan's own large
//   frame headed by its legend, are lost;
// - the pipes of a room are lost because « Légende : voir plan 2 » is written in it or just above it;
// - a pipe beside the legend is lost;
// - a legend that a black line or a white mask crosses, no pipe, is taken for a room and its samples are counted.

type Line = { layer: string; points: number[]; closed?: boolean; white?: boolean };
const COLD = "PLB_EF", DRAIN = "PLB_EU", FRAME = "CARTOUCHE";
/** Sheet points that are 5 m on site at 1/50. */
const FIVE_M = 283.46;
const COLORS: Record<string, string> = { [COLD]: "#0070c0", [DRAIN]: "#8b4513", [FRAME]: "#000000" };
const box = (x0: number, y0: number, x1: number, y1: number): Line => ({ layer: FRAME, closed: true, points: [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0] });
const text = (str: string, x: number, y: number): VectorText => ({ str, x, y, width: 3.3 * str.length, height: 6, angle: 0 });

function metres(lines: readonly Line[], texts: readonly VectorText[]) {
  const groups: VectorGroupKey[] = Object.entries(COLORS).flatMap(([layer, ink]) => [ink, "#ffffff"].map((color) => ({ layer, color, width: 0.5, dash: null })));
  const paths: VectorPath[] = [], points: number[] = [];
  for (const { layer, points: line, closed = false, white = false } of lines) {
    paths.push({ group: groups.findIndex((key) => key.layer === layer) + Number(white), start: points.length / 2, count: line.length / 2, closed });
    points.push(...line);
  }
  const sheet: VectorPageExtraction = {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0,
    layers: Object.keys(COLORS).map((layer) => ({ id: layer, name: layer, visible: true })), groups, texts: [...texts], paths, points: Float32Array.from(points),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
  const { networks } = readVectorPage(sheet, { calibration: { page: 1, denominator: 50, source: "test" }, clock: () => 0 });
  return Object.fromEntries((networks?.totals ?? []).map(({ network, length_m }) => [network, Math.round((length_m ?? 0) * 10) / 10]));
}

/**
 * A cold water pipe of 5 m on the plan, and in a box of 200 by 150 pt the samples of two networks (0,7 m each) and a black
 * symbol, whose strokes keep the box from being a diagram of networks alone (left out for another reason).
 */
const PIPE: Line = { layer: COLD, points: [100, 600, 100 + FIVE_M, 600] };
const SAMPLES: Line[] = [{ layer: COLD, points: [920, 160, 960, 160] }, { layer: DRAIN, points: [920, 180, 960, 180] },
  { layer: FRAME, points: [920, 230, 960, 230] }];
const ROWS = [text("Réseau froid", 970, 163), text("Réseau usé", 970, 183)];
const SMALL = box(900, 100, 1100, 250);

describe("the frame of a legend", () => {
  it.each(["LEGENDE :", "Légende plomberie"])("counts no sample of a frame headed « %s »", (title) => {
    expect(metres([PIPE, SMALL, ...SAMPLES], [text(title, 910, 112), ...ROWS])).toEqual({ EF: 5 });
  });

  it("counts no sample of a frame whose title stands just above it", () => {
    expect(metres([PIPE, SMALL, ...SAMPLES], [text("LEGENDE", 910, 92), ...ROWS])).toEqual({ EF: 5 });
  });

  it("counts no sample of a legend that a black line, or a white mask on a network's layer, crosses", () => {
    for (const across of [{ layer: FRAME }, { layer: COLD, white: true }]) {
      expect(metres([PIPE, SMALL, ...SAMPLES, { ...across, points: [850, 205, 1150, 205] }], [text("LEGENDE :", 910, 112), ...ROWS])).toEqual({ EF: 5 });
    }
  });

  it("keeps the pipes of a frame with no such title, or with the word lower down, further above or beside it", () => {
    for (const title of [text("Détail A", 910, 112), text("Légende : voir plan 2", 910, 200), text("LEGENDE", 910, 70), text("LEGENDE", 700, 92)]) {
      expect(metres([PIPE, SMALL, ...SAMPLES], [title, ...ROWS])).toEqual({ EF: 5.7, EU: 0.7 });
    }
  });

  it("keeps the pipes that cross or enter a room with the word « Légende » in it or just above it", () => {
    // A furnished room of 200 by 150 pt, a pipe right through it, one that ends in it and one that stays inside.
    const room = [SMALL, ...[0, 1, 2].map((k): Line => box(920 + 50 * k, 200, 950 + 50 * k, 230))];
    const inside: Line = { layer: COLD, points: [950, 180, 1050, 180] };
    const through: Line = { layer: COLD, points: [900, 150, 1100, 150] }, entering: Line = { layer: COLD, points: [700, 170, 1000, 170] };
    for (const title of [text("Légende : voir plan 2", 910, 92), text("Légende : voir plan 2", 910, 112)]) {
      expect(metres([PIPE, ...room, through, inside], [title]).EF).toBeCloseTo(5 + 300 * 5 / FIVE_M, 1);
      expect(metres([PIPE, ...room, entering, inside], [title]).EF).toBeCloseTo(5 + 400 * 5 / FIVE_M, 1);
    }
  });

  it("keeps the pipes of the plan's own frame when its legend heads it", () => {
    const walls: Line = { layer: FRAME, points: [60, 700, 700, 700] };
    expect(metres([box(50, 400, 750, 750), walls, PIPE], [text("Légende", 60, 412)])).toEqual({ EF: 5 });
  });
});

describe("a frame headed by its legend that holds a drawing (relecture 1699)", () => {
  it.each(["Légende", "Légende : voir plan 01"])("counts the pipes of a small frame headed « %s »", (title) => {
    const walls = [130, 220, 240].map((y): Line => ({ layer: FRAME, points: [905, y, 1095, y] }));
    expect(metres([PIPE, SMALL, ...walls, { layer: COLD, points: [910, 200, 1080, 200] }], [text(title, 910, 112)])).toEqual({ EF: 8 });
  });
});
