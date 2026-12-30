import { describe, expect, it } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { vectorItemRuleData } from "@/lib/takeoff/bench/vector-rules";
import { HELD_EXTENTS, vectorItems, VECTOR_INSULATION_CATEGORY, VECTOR_NETWORK_CATEGORY } from "@/lib/takeoff/vectors/items";
import { vectorItemRecords } from "@/lib/takeoff/vectors/persistence";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// The hot water and its return drawn in one layer, in two pens (hot-water-returns.ts), on an invented corridor. Ways it could
// fail, written before the change:
// - the return is counted as hot water;
// - the hot water itself is held, or a layer drawn in one colour, in two shades of it, in three colours, or with its fittings
//   in grey;
// - a second colour that runs beside nothing is held: the branches to the fixtures, the same pipe continued, or its axis;
// - the length that runs between two supplies is counted twice, and a branch held for it;
// - a colour that a label gives to the hot water is held, or one of a sheet that draws the return in a layer of its own;
// - the size printed on the second colour is lost, or replaced by its neighbour's;
// - another network's layer drawn in a colour by size is held;
// - the second colour of a storey is held for the return of another layer, or that return is freed by it;
// - the insulation of the return is lost with the line that carried it.

type Pipe = { color: string; y: number; x0?: number; x1?: number; y1?: number; width?: number; layer?: string; dash?: string };
const RED = "#ff0000", ORANGE = "#ff8000", PINK = "#ff9999", GREY = "#808080", GREEN = "#00aa00", ECS = "PLB_ECS", EF = "PLB_EF", RECS = "PLB_RECS";
const text = (str: string, x: number, y: number): VectorText => ({ str, x, y, width: 0.55 * 6 * str.length, height: 6, angle: 0 });

function read(pipes: readonly Pipe[], texts: readonly VectorText[] = []) {
  const groups: VectorGroupKey[] = [], paths: VectorPath[] = [], points: number[] = [];
  for (const { color, y, x0 = 200, x1 = 900, y1 = y, width = 0.7, layer = ECS, dash = null } of pipes) {
    let group = groups.findIndex((key) => key.color === color && key.layer === layer && key.dash === dash && key.width === width);
    if (group < 0) group = groups.push({ layer, color, width, dash }) - 1;
    paths.push({ group, start: points.length / 2, count: 2, closed: false });
    points.push(x0, y, x1, y1);
  }
  const page: VectorPageExtraction = {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: [ECS, EF, RECS, "ECS_ETAGE"].map((name) => ({ id: name, name, visible: true })),
    groups, texts: [...texts], paths, points: Float32Array.from(points),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
  return readVectorPage(page, { calibration: { page: 1, denominator: 50, source: "test" }, clock: () => 0 });
}
function lengths(pipes: readonly Pipe[], texts: readonly VectorText[] = []) {
  const found: Record<string, number> = {};
  for (const { network, length_pt, reviewExtent } of read(pipes, texts).networks?.runs ?? []) {
    const key = `${network ?? "?"}${reviewExtent ? " ?" : ""}`;
    found[key] = Math.round((found[key] ?? 0) + length_pt);
  }
  return found;
}

describe("a hot-water layer drawn in two colours", () => {
  it("counts its main colour and leaves the other, which runs beside it, to be checked", () => {
    expect(lengths([{ color: RED, y: 300 }, { color: ORANGE, y: 306, x1: 700 }])).toEqual({ ECS: 700, "ECS ?": 500 });
    // Along a supply whose size changes three times.
    const sizes = ["ECS Ø32", "ECS Ø28", "ECS Ø22", "ECS Ø16"].map((size, k) => text(size, 240 + 170 * k, 298));
    expect(lengths([{ color: RED, y: 300 }, { color: ORANGE, y: 306, x1: 800 }], sizes)).toEqual({ ECS: 700, "ECS ?": 600 });
    // With its own branches to the taps.
    const taps = [250, 400, 550].map((x): Pipe => ({ color: ORANGE, y: 306, x0: x, x1: x, y1: 346 }));
    expect(lengths([{ color: RED, y: 300 }, { color: ORANGE, y: 306, x1: 700 }, ...taps])).toEqual({ ECS: 700, "ECS ?": 620 });
  });

  it("holds no second colour that runs beside nothing: the branches to the fixtures, the pipe continued, its axis", () => {
    const branches = [250, 350, 450, 550, 650].map((x): Pipe => ({ color: ORANGE, y: 300, x0: x, x1: x, y1: 380 }));
    expect(lengths([{ color: RED, y: 300 }, ...branches])).toEqual({ ECS: 1100 });
    expect(lengths([{ color: RED, y: 300, x1: 600 }, { color: ORANGE, y: 300, x0: 600 }])).toEqual({ ECS: 700 });
    expect(lengths([{ color: RED, y: 300 }, { color: ORANGE, y: 300, x1: 700, width: 3 }])).toEqual({ ECS: 700 });
  });

  it("counts once the length that runs between two supplies", () => {
    const supplies: Pipe[] = [{ color: RED, y: 300, x1: 400 }, { color: RED, y: 312, x0: 250, x1: 450 }, { color: RED, y: 600, x1: 600 }];
    // 250 pt of 600 run beside them, not 400: a branch of the hot water.
    expect(lengths([...supplies, { color: ORANGE, y: 306, x1: 800 }])).toEqual({ ECS: 1400 });
    expect(lengths([...supplies, { color: ORANGE, y: 306, x1: 550 }])).toEqual({ ECS: 800, "ECS ?": 350 });
  });

  it("holds in each layer only what runs beside its own first colour: a return says nothing of the branches of another storey", () => {
    const branches = [250, 350, 450].map((x): Pipe => ({ color: ORANGE, y: 600, x0: x, x1: x, y1: 680, layer: "ECS_ETAGE" }));
    const storey: Pipe[] = [{ color: RED, y: 600, layer: "ECS_ETAGE" }, ...branches];
    expect(lengths([{ color: RED, y: 300 }, { color: ORANGE, y: 306, x1: 700 }, ...storey])).toEqual({ ECS: 1640, "ECS ?": 500 });
    // Nor do the branches of a storey free the return.
    expect(lengths([{ color: RED, y: 300 }, { color: ORANGE, y: 306, x1: 380 }, ...storey])).toEqual({ ECS: 1640, "ECS ?": 180 });
    // Nor is a second colour held beside the pipe of another layer.
    expect(lengths([{ color: RED, y: 300 }, storey[0], { ...storey[0], color: ORANGE, y: 306, x1: 600 }])).toEqual({ ECS: 1800 });
  });

  it("keeps the insulation of the return, on a line that waits as its pipe does", () => {
    const reading = read([{ color: RED, y: 300 }, { color: ORANGE, y: 306, x1: 450 }, { color: ORANGE, y: 306, x0: 500, x1: 700 }],
      [text("ECS Ø28 calorifugé", 400, 298), text("Ø16 calorifugé", 300, 313), text("Ø12 calorifugé", 600, 313)]);
    const records = vectorItemRecords(reading, { zone: null, level: null, source: null });
    expect(records.map(({ item, reviewExtent }) => [item.designation, item.quantity, item.category, reviewExtent])).toEqual([
      ["ECS Ø 28", 12.35, VECTOR_NETWORK_CATEGORY, undefined], ["ECS calorifuge Ø 28", 12.35, VECTOR_INSULATION_CATEGORY, undefined],
      [`ECS · ${HELD_EXTENTS.return}`, 7.94, VECTOR_NETWORK_CATEGORY, true], [`ECS calorifuge · ${HELD_EXTENTS.return}`, 7.94, VECTOR_INSULATION_CATEGORY, true],
    ]);
    // Its sizes stay in the evidence: a line that printed one would be offered to the poste of that size.
    expect(records[3].item.evidence).toMatch(/Tailles lues : Ø 16 .*, Ø 12 /u);
    expect(vectorItems(reading, "plan-fictif.pdf").map(({ designation, evidence }) => [designation, evidence])).toEqual(records.map(({ item }) => [item.designation, item.evidence]));
    expect(vectorItemRuleData(reading)).toHaveLength(4);
  });

  it("holds no colour a label gives to the hot water, nor one of a sheet that draws the return in its own layer", () => {
    const pipes = [{ color: RED, y: 300 }, { color: ORANGE, y: 306, x1: 450 }, { color: ORANGE, y: 306, x0: 500, x1: 700 }];
    expect(lengths(pipes, [text("ECS Ø16", 300, 313)])).toEqual({ ECS: 1150 });
    expect(lengths([...pipes, { color: GREEN, y: 500, layer: RECS }])).toEqual({ ECS: 1150, RECS: 700 });
  });

  it("keeps the size printed on each colour", () => {
    const sizes = [text("Ø28", 400, 298), text("Ø16", 400, 313)];
    const items = vectorItems(read([{ color: RED, y: 300 }, { color: ORANGE, y: 306, x1: 700 }], sizes), "plan-fictif.pdf");
    expect(items.map(({ designation }) => designation)).toEqual(["ECS Ø 28", `ECS · ${HELD_EXTENTS.return}`]);
    expect(items[1].evidence).toContain("Tailles lues : Ø 16 (8,82 m).");
    expect(vectorItems(read([{ color: RED, y: 300, x1: 600 }, { color: ORANGE, y: 300, x0: 600 }], [text("ECS Ø28", 300, 298), text("Ø22", 700, 298)]), "plan-fictif.pdf")
      .map(({ designation, quantity }) => [designation, quantity])).toEqual([["ECS Ø 28", expect.closeTo(7.06, 1)], ["ECS Ø 22", expect.closeTo(5.29, 1)]]);
  });

  it("holds nothing in one colour, in two shades of it or beside grey fittings", () => {
    expect(lengths([{ color: RED, y: 300 }, { color: RED, y: 306, dash: "4 2" }])).toEqual({ ECS: 1400 });
    expect(lengths([{ color: RED, y: 300 }, { color: PINK, y: 306 }])).toEqual({ ECS: 1400 });
    expect(lengths([{ color: RED, y: 300 }, { color: GREY, y: 306 }]).ECS).toBeGreaterThanOrEqual(700);
  });

  it("holds nothing in three colours, which tell sizes", () => {
    expect(lengths([{ color: RED, y: 300 }, { color: ORANGE, y: 306, x1: 700 }, { color: GREEN, y: 312, x1: 500 }])).toEqual({ ECS: 1500 });
  });

  it("leaves alone the layer of another network drawn in several colours", () => {
    expect(lengths([{ color: "#0000ff", y: 300, layer: EF }, { color: ORANGE, y: 306, layer: EF }])).toEqual({ EF: 1400 });
  });
});
