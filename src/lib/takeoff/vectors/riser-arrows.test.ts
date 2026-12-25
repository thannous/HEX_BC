import { describe, expect, it } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { buildPageModel } from "@/lib/takeoff/vectors/page-model";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { riserArrowStrokes } from "@/lib/takeoff/vectors/riser-arrows";

// The slanted arrows of risers (riser-arrows.ts), on an invented storey. Ways it could fail, written before the change:
// - the arrows of a sheet are counted as pipe, whatever draws their head (an outline, a fill, two barbs, two halves, three strokes apart, a fill not read);
// - the name written along an arrow no longer reaches the pipe the arrow leaves;
// - a slanted pipe that ends in an arrow, or the pipes of a slanted wing, are taken for symbols and lost;
// - a pipe with its network written in its gaps (« — EF — ») is taken for a row of arrows;
// - the slanted branches of a drain, their size written at their end, level or along them, or a flow arrow at their foot, are taken for arrows;
// - the leg of a branch at 45°, whose pipe turns at its end, is taken for an arrow too, or an arrow that leaves a pipe's end for a leg;
// - the arrow of a riser that comes down, its head on the pipe, is taken for a branch and its flow arrow;
// - a branch drawn in two strokes, one straight after the other, loses the first where a flow arrow or its network stands;
// - many strokes that meet at one point make the reading endless.

type Point = [number, number];
type Line = { points: Point[]; layer?: string; closed?: boolean; width?: number };
const DRAIN = "PLB_EU", COLD = "PLB_EF";
/** Sheet points that are 5 m on site at 1/50, and the pipe of every sheet below. */
const FIVE_M = 283.46;
const MAIN: Line = { points: [[100, 600], [100 + FIVE_M, 600]] };

/** Point at `along` on a slanted axis from its foot, `across` it. */
const onAxis = ([x, y]: Point, degrees: number, along: number, across = 0): Point => {
  const c = Math.cos((degrees * Math.PI) / 180), s = -Math.sin((degrees * Math.PI) / 180);
  return [x + along * c - across * s, y + along * s + across * c];
};

const heads = {
  outline: (foot: Point, angle: number): Line[] => [{ closed: true, points: [onAxis(foot, angle, 24, 2), onAxis(foot, angle, 24, -2), onAxis(foot, angle, 32), onAxis(foot, angle, 24, 2)] }],
  fill: (foot: Point, angle: number): Line[] => [{ closed: true, width: 0.1, points: [onAxis(foot, angle, 24, 2), onAxis(foot, angle, 24, -2), onAxis(foot, angle, 32), onAxis(foot, angle, 32), onAxis(foot, angle, 24, 2)] }],
  barbs: (foot: Point, angle: number): Line[] => [2, -2].map((across) => ({ points: [onAxis(foot, angle, 22, across), onAxis(foot, angle, 30)] })),
  // The outline in three strokes apart, one of them drawn the other way round.
  strokes: (foot: Point, angle: number): Line[] => {
    const left = onAxis(foot, angle, 24, 2), right = onAxis(foot, angle, 24, -2), tip = onAxis(foot, angle, 32);
    return [[left, right], [tip, right], [tip, left]].map((points) => ({ points }));
  },
  // Two halves drawn apart, which share the stroke that runs from the base of the head to its tip.
  halves: (foot: Point, angle: number): Line[] => [2, -2].map((across) => ({ points: [onAxis(foot, angle, 30), onAxis(foot, angle, 38), onAxis(foot, angle, 30, across), onAxis(foot, angle, 30)] })),
  none: (): Line[] => [],
};
const arrow = (foot: Point, head: keyof typeof heads, angle = 60, long = 30): Line[] => [{ points: [foot, onAxis(foot, angle, long)] }, ...heads[head](foot, angle)];
const text = (str: string, [x, y]: Point, degrees = 0): VectorText =>
  ({ str, x, y, width: 3.3 * str.length, height: 6, angle: (-degrees * Math.PI) / 180 });

function sheet(lines: readonly Line[], texts: readonly VectorText[] = []): VectorPageExtraction {
  const groups: VectorGroupKey[] = [], paths: VectorPath[] = [], points: number[] = [];
  for (const { points: line, layer = DRAIN, closed = false, width = 0.5 } of lines) {
    let group = groups.findIndex((key) => key.layer === layer && key.width === width);
    if (group < 0) group = groups.push({ layer, color: layer === DRAIN ? "#8b4513" : "#0070c0", width, dash: null }) - 1;
    paths.push({ group, start: points.length / 2, count: line.length, closed });
    points.push(...line.flat());
  }
  return {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0,
    layers: [DRAIN, COLD].map((name) => ({ id: name, name, visible: true })), groups, texts: [...texts], paths, points: Float32Array.from(points),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

const read = (lines: readonly Line[], texts?: readonly VectorText[]) =>
  (readVectorPage(sheet(lines, texts), { calibration: { page: 1, denominator: 50, source: "test" }, clock: () => 0 }).networks?.totals ?? [])
    .map(({ network, dn, length_m }) => [network, dn, Math.round((length_m ?? 0) * 10) / 10]);

const FEET: Point[] = [[130, 600], [220, 600], [340, 600], [600, 300]];

describe("the slanted arrows of risers", () => {
  it.each(["outline", "fill", "barbs", "strokes", "halves"] as const)("counts no arrow with a head (%s) as pipe", (head) => {
    expect(read([MAIN, ...FEET.flatMap((foot) => arrow(foot, head))])).toEqual([["EU", null, 5]]);
  });

  it("counts no arrow whose head is not read but whose network is written past its end", () => {
    const names = FEET.map((foot) => text("EU", onAxis(foot, 60, 33, 3), 60));
    expect(read([MAIN, ...FEET.flatMap((foot) => arrow(foot, "none"))], names)).toEqual([["EU", null, 5]]);
  });

  it("keeps the slanted branches whose network is written level past their end", () => {
    const branches = FEET.slice(0, 3).map((foot): Line => ({ points: [foot, onAxis(foot, 45, 30)] }));
    const names = FEET.slice(0, 3).map((foot) => text("EU Ø40", onAxis(foot, 45, 32, 2)));
    // 5 m of main and three branches of 30 pt, 0.53 m each.
    expect(read([MAIN, ...branches], names).reduce((sum, [, , length]) => sum + Number(length), 0)).toBeCloseTo(6.6, 1);
  });

  it("gives the pipe the size written along the arrow that leaves it", () => {
    expect(read([MAIN, ...FEET.flatMap((foot) => arrow(foot, "outline"))], [text("EU Ø100", onAxis([220, 600], 60, 4, 6), 60)]))
      .toEqual([["EU", 100, 5]]);
  });

  it("keeps a slanted pipe that ends in an arrow, and the pipes of a slanted wing", () => {
    for (const head of ["outline", "strokes"] as const) expect(read([MAIN, ...arrow([130, 600], head)])[0][2]).toBeGreaterThan(5.4);
    const wing: Line[] = [0, 60, 120].map((x) => ({ points: [[500 + x, 500], onAxis([500 + x, 500], 60, FIVE_M)] }));
    expect(read([MAIN, ...wing, ...FEET.flatMap((foot) => arrow(foot, "outline"))])[0][2]).toBeGreaterThan(21.5);
  });

  it("counts no arrow of a sheet that draws two lengths of them", () => {
    const lines = [30, 45].flatMap((long, row) => [150, 220, 290].map((x): Point => [x + 25 * row, 600]).flatMap((foot) => arrow(foot, "none", 60, long)));
    const names = lines.map(({ points: [foot, end] }) => text("EU", onAxis(foot, 60, Math.hypot(end[0] - foot[0], end[1] - foot[1]) + 3, 3), 60));
    expect(read([MAIN, ...lines], names)).toEqual([["EU", null, 5]]);
  });

  it("keeps a slanted pipe with an arrow longer than the sheet's own arrows", () => {
    const lines = [...FEET.flatMap((foot) => arrow(foot, "none")), ...arrow([500, 300], "none", 60, 60)];
    const names = [...FEET.map((foot) => text("EU", onAxis(foot, 60, 33, 3), 60)), text("EU", onAxis([500, 300], 60, 63, 3), 60)];
    expect(read([MAIN, ...lines], names)).toEqual([["EU", null, 6.1]]);
  });

  // A fifth arrow, its tip on a pipe of another network: both its ends touch something.
  it.each(["outline", "fill", "strokes"] as const)("counts no arrow drawn as the others of the sheet, whatever its ends touch (%s)", (head) => {
    const across = ([x, y]: Point): Line => ({ layer: COLD, points: [[x - 20, y], [x + 20, y]] }), foot: Point = [290, 600];
    const drains = (...lines: Line[]) => read([MAIN, ...FEET.flatMap((one) => arrow(one, head)), ...lines]).find(([network]) => network === "EU")?.[2];
    expect(drains(...arrow(foot, head), across(onAxis(foot, 60, 32)), across(onAxis(foot, 60, 30)))).toBe(5);
    // Longer than the arrows, or slanted otherwise, it is a pipe: 0.7 m and 0.5 m.
    expect(drains(...arrow(foot, head, 60, 40), across(onAxis(foot, 60, 40)))).toBeGreaterThan(5.6);
    expect(drains(...arrow(foot, head, 50), across(onAxis(foot, 50, 32)), across(onAxis(foot, 50, 30)))).toBeGreaterThan(5.4);
  });

  it("keeps the slanted leg of a drain with its flow arrow, as long and as slanted as the arrows of the sheet", () => {
    const foot: Point = [600, 500], [x, y] = onAxis(foot, 60, 30);
    const drain: Line[] = [{ points: [[500, 500], [500 + FIVE_M, 500]] }, ...arrow(foot, "outline"), { points: [[x, y], [x, y - FIVE_M]] }];
    // Two pipes of 5 m more, and the leg of 0.5 m between them.
    expect(read([MAIN, ...FEET.flatMap((one) => arrow(one, "outline")), ...drain])[0][2]).toBeGreaterThan(15.4);
  });

  // The branches of a drain, slanted, as on site at 1/50: 0,9 m to 2,1 m, or all of one length but longer than any arrow.
  it.each([["of several lengths", [51, 74, 96, 119, 85]], ["of close lengths", [51, 60, 57, 74, 84]], ["half of them alike", [51, 52, 53, 64, 74, 84]], ["of one length", [113, 113, 113, 113, 113]]])("keeps the slanted branches of a drain, %s", (_, lengths) => {
    const feet = lengths.map((_long, k): Point => [130 + 55 * k, 600]), all = 5 + lengths.reduce((sum, long) => sum + long, 0) * (5 / FIVE_M);
    for (const angle of [45, 60]) {
      const branches = lengths.map((long, k): Line => ({ points: [feet[k], onAxis(feet[k], angle, long)] }));
      const sizes = lengths.map((long, k) => text("EU Ø40", onAxis(feet[k], angle, long + 3, 3), angle));
      const flow = feet.map((foot): Line => ({ closed: true, points: [foot, onAxis(foot, angle, 6, 1.6), onAxis(foot, angle, 6, -1.6), foot] }));
      expect(read([MAIN, ...branches], sizes).reduce((sum, [, , metres]) => sum + Number(metres), 0)).toBeCloseTo(all, 0);
      expect(read([MAIN, ...branches, ...flow])[0][2]).toBeGreaterThan(all - 0.3);
    }
  });

  // A collector and four branches: a leg of 0.4 m, then 0.6 m of pipe that turns at its end, drawn in one line or two.
  const LEG = 22.7, UP = 34, branchesAt = (angle: number, cut = false) => [130, 200, 270, 340].map((x) => {
    const foot: Point = [x, 600], bend = onAxis(foot, angle, LEG), up: Point = [bend[0], bend[1] - UP];
    return { foot, bend, lines: (cut ? [[foot, bend], [bend, up]] : [[foot, bend, up]]).map((points): Line => ({ points })) };
  });
  it.each([["its size written by the elbow", false, false], ["a flow arrow at its foot", true, false], ["a flow arrow at its foot, on the collector of another layer", true, true]])(
    "keeps the slanted leg of a branch whose pipe turns at its end, %s", (_, flow, apart) => {
      for (const angle of [45, 60]) for (const cut of [false, true]) {
        const branches = branchesAt(angle, cut), collector = apart ? { ...MAIN, layer: COLD } : MAIN;
        const arrows = branches.map(({ foot }): Line => ({ closed: true, points: [foot, onAxis(foot, angle, 6, 1.6), onAxis(foot, angle, 6, -1.6), foot] }));
        const sizes = branches.map(({ bend: [x, y] }) => text("EU Ø40", [x + 3, y - 4]));
        const totals = read([collector, ...branches.flatMap(({ lines }) => lines), ...(flow ? arrows : [])], flow ? [] : sizes);
        expect(totals.reduce((sum, [, , metres]) => sum + Number(metres), 0)).toBeGreaterThan(8.9);
      }
    });

  it.each(["outline", "barbs", "strokes", "none"] as const)("keeps a slanted branch drawn in two strokes, one after the other, with a flow arrow (%s) or its network where they meet", (head) => {
    for (const more of [6, 40]) {
      const branches = FEET.flatMap((foot) => [...arrow(foot, head), { points: [onAxis(foot, 60, 30), onAxis(foot, 60, 30 + more)] }]);
      const names = head === "none" ? FEET.map((foot) => text("EU", onAxis(foot, 60, 33, 5), 60)) : [];
      const total = read([MAIN, ...branches], names).reduce((sum, [, , metres]) => sum + Number(metres), 0);
      expect(total, `${more} pt`).toBeGreaterThan(5 + (FEET.length * (30 + more) * 5) / FIVE_M - 0.2);
    }
  });

  it("counts no arrow that leaves the end of a pipe: its own end is free", () => {
    for (const head of ["outline", "none"] as const) {
      const branches = branchesAt(90), lines = branches.flatMap(({ foot, bend }) => [{ points: [foot, bend] }, ...arrow(bend, head)]);
      const names = branches.map(({ bend }) => text("EU", onAxis(bend, 60, 33, 3), 60));
      expect(read([MAIN, ...lines], head === "none" ? names : [])).toEqual([["EU", null, 6.6]]);
    }
  });

  // Four arrows, their network written at their tip, and what else is drawn there: 40 pt of pipe, or one barb of 8 pt.
  it.each([["the pipe of another network crosses it", ([x, y]: Point): Line => ({ layer: COLD, points: [[x - 20, y], [x + 20, y]] }), 5],
    ["a pipe of their own passes by it", ([x, y]: Point): Line => ({ points: [[x - 20, y - 2], [x + 20, y - 2]] }), 7.8],
    ["half a head comes back from it", (tip: Point): Line => ({ points: [tip, onAxis(tip, 210, 8)] }), 5.6],
  ])("counts no arrow whose tip is free: %s", (_, drawn, most) => {
    const tips = FEET.map((foot) => onAxis(foot, 60, 30)), names = FEET.map((foot) => text("EU", onAxis(foot, 60, 33, 3), 60));
    expect(read([MAIN, ...FEET.flatMap((foot) => arrow(foot, "none")), ...tips.map(drawn)], names).find(([network]) => network === "EU")?.[2]).toBeLessThanOrEqual(most);
  });

  it("counts no arrow whose shaft stops at the base of its head, an axis drawn in it", () => {
    const axes = FEET.map((foot): Line => ({ points: [onAxis(foot, 60, 24), onAxis(foot, 60, 30)] }));
    expect(read([MAIN, ...axes, ...FEET.flatMap((foot) => arrow(foot, "strokes", 60, 24))])).toEqual([["EU", null, 5]]);
  });

  // Counted in distances measured, not in seconds: twice the strokes cost four times as many at most, never eight.
  it.each([["a fan of strokes", (count: number) => Array.from({ length: count }, (_, k): Line => ({ points: [[600, 300], onAxis([600, 300], (360 * k) / count, 15)] }))],
    ["fans of triangles", (count: number) => Array.from({ length: count }, (_, k): Line => ({ closed: true, points: [[600, 300], onAxis([600, 300], (360 * k) / count, 15), onAxis([600, 300], (360 * k) / count + 9, 15), [600, 300]] }))],
  ])("reads %s that meet at one point without comparing them all by pairs", (_, fan) => {
    const measures = (count: number) => {
      const { hypot } = Math;
      let calls = 0;
      Math.hypot = (...sides) => { calls += 1; return hypot(...sides); };
      try { read([MAIN, ...fan(count)]); } finally { Math.hypot = hypot; }
      return calls;
    };
    expect(measures(320)).toBeLessThan(4.5 * measures(160));
  });

  it("looks for the triangles of a fan from the corner where the fewest strokes meet", () => {
    const model = buildPageModel(sheet(Array.from({ length: 1000 }, (_, k): Line => ({ points: [[100, 100], onAxis([100, 100], 0.36 * k, 15)] }))));
    const { has } = Map.prototype;
    let calls = 0;
    Map.prototype.has = function (key: unknown) { calls += 1; return has.call(this, key); };
    try { riserArrowStrokes(model, model.segments.map((_, id) => id), []); } finally { Map.prototype.has = has; }
    expect(calls).toBeLessThan(1000);
  });

  it("keeps a slanted pipe that writes its network in its gaps", () => {
    const dashes = [0, 1, 2, 3, 4].map((k): Line => ({ layer: COLD, points: [onAxis([500, 500], 60, 40 * k), onAxis([500, 500], 60, 40 * k + 28)] }));
    const names = [0, 1, 2, 3].map((k) => text("EF", onAxis([500, 500], 60, 40 * k + 31, 2), 60));
    expect(read([MAIN, ...dashes], names).find(([network]) => network === "EF")?.[2]).toBeGreaterThan(2.4);
  });
});

describe("the slanted branches a drawing draws like arrows (relecture 1699)", () => {
  const FOUR: Point[] = [[130, 600], [220, 600], [310, 600], [370, 600]];
  const triangle = (foot: Point, degrees: number, base: number, tip: number): Line =>
    ({ closed: true, points: [onAxis(foot, degrees, base, 1.8), onAxis(foot, degrees, base, -1.8), onAxis(foot, degrees, tip), onAxis(foot, degrees, base, 1.8)] });
  it.each([45, 60])("counts four equal branches at %d° with a flow arrow at their foot", (degrees) => {
    const branches = FOUR.flatMap((foot): Line[] => [{ points: [foot, onAxis(foot, degrees, 45)] }, triangle(foot, degrees, 6, 0)]);
    const [[network, , length]] = read([MAIN, ...branches]);
    expect([network, Number(length) >= 8.2]).toEqual(["EU", true]);
  });
  it("sets aside the arrows of risers whose head points at the pipe: their shaft is a few heads long", () => {
    // The head is drawn 9 pt long, on the pipe; the free end of the shaft is 35 pt away.
    const falls = FOUR.flatMap((foot): Line[] => [{ points: [onAxis(foot, 60, 9), onAxis(foot, 60, 44)] }, triangle(foot, 60, 9, 0)]);
    expect(read([MAIN, ...falls])).toEqual(read([MAIN]));
  });
  it("counts both strokes of equal branches cut by their flow arrow", () => {
    const branches = FOUR.flatMap((foot): Line[] => [{ points: [foot, onAxis(foot, 45, 27)] }, { points: [onAxis(foot, 45, 33), onAxis(foot, 45, 60)] }, triangle(foot, 45, 33, 27)]);
    const [[network, , length]] = read([MAIN, ...branches]);
    expect([network, Number(length) >= 8.7]).toEqual(["EU", true]);
  });
  it("counts equal branches whose size is written on their axis, at their end", () => {
    const names = FOUR.map((foot) => text("EU Ø40", onAxis(foot, 45, 63, 3), 45));
    const totals = read([MAIN, ...FOUR.map((foot): Line => ({ points: [foot, onAxis(foot, 45, 60)] }))], names);
    expect(Math.round(totals.reduce((sum, [, , length]) => sum + Number(length), 0) * 10) / 10).toBe(9.2);
  });
});
