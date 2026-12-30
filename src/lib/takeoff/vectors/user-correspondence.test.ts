import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";

import { extractVectorPage, type VectorGroupKey, type VectorPageExtraction, type VectorPath } from "@/lib/takeoff/vectors/extraction";
import { groupId } from "@/lib/takeoff/vectors/page-model";
import * as pageModel from "@/lib/takeoff/vectors/page-model";
import * as scale from "@/lib/takeoff/vectors/scale";
import * as surfaces from "@/lib/takeoff/vectors/surfaces";
import { prepareVectorPage, readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { AIR_NETWORK_CODES } from "@/lib/takeoff/trade-keys";
import {
  correspondenceMetres, penAtPoint, previewUserCorrespondence, USER_CORRESPONDENCE_NETWORKS, USER_CORRESPONDENCE_SENTENCES,
} from "@/lib/takeoff/vectors/user-correspondence";
import { userCorrespondenceCommandSchema } from "@/lib/takeoff/vectors/user-correspondence-contracts";
import { sheet, written, type Drawn, type Line } from "@/lib/takeoff/vectors/review-questions.test-utils";

// A fictional A3 page without legend nor labels: two pipes in blue, one in red, walls in black. Lengths read at 1/50,
// where 283.46 pt of sheet are 5 m on site. Nothing here comes from a real plan.

const BLUE = "#0000ff";
const RED = "#e00000";
const BLACK = "#000000";

type Stroke = { color: string; width?: number; points: readonly number[]; filled?: true };

function page(strokes: readonly Stroke[], imageCoverage = 0): VectorPageExtraction {
  const groups: VectorGroupKey[] = [];
  const paths: VectorPath[] = [];
  const coordinates: number[] = [];
  for (const { color, points, width = 0.7, filled } of strokes) {
    let group = groups.findIndex((key) => key.color === color && key.width === width);
    if (group < 0) group = groups.push({ layer: null, color, width, dash: null }) - 1;
    paths.push({ group, start: coordinates.length / 2, count: points.length / 2, closed: false, ...(filled && { closed: true, filled }) });
    coordinates.push(...points);
  }
  return {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: [],
    groups, texts: [], paths, points: Float32Array.from(coordinates),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

const SHEET: Stroke[] = [
  // Walls of a room.
  { color: BLACK, width: 1.5, points: [100, 100, 900, 100, 900, 700, 100, 700, 100, 100] },
  // Two blue pipes: 283.46 pt and 141.73 pt (5 m and 2,5 m at 1/50).
  { color: BLUE, points: [200, 300, 483.46, 300] },
  { color: BLUE, points: [600, 200, 600, 341.73] },
  // One red pipe: 283.46 pt.
  { color: RED, points: [200, 500, 483.46, 500] },
];

const BLUE_ID = groupId({ layer: null, color: BLUE, width: 0.7, dash: null });
const RED_ID = groupId({ layer: null, color: RED, width: 0.7, dash: null });

describe("previewUserCorrespondence", () => {
  it("uses one drawing and one scale for the tap and both readings, without calculating room surfaces", () => {
    const models = vi.spyOn(pageModel, "buildPageModel");
    const scales = vi.spyOn(scale, "readPageScale");
    const rooms = vi.spyOn(surfaces, "readRoomSurfaces");
    try {
      const result = previewUserCorrespondence(page(SHEET), {
        kept: new Map([[RED_ID, "ECS"]]), network: "EF", target: { point: { x: 300, y: 301.5 }, tolerancePt: 4 },
      });
      expect(result.kind).toBe("preview");
      expect(models).toHaveBeenCalledTimes(1);
      expect(scales).toHaveBeenCalledTimes(1);
      expect(rooms).not.toHaveBeenCalled();
    } finally {
      models.mockRestore();
      scales.mockRestore();
      rooms.mockRestore();
    }
  });

  it("retains path order, hidden layers and stable stroke references when drawing on demand", () => {
    const drawing = page([...SHEET, { color: BLUE, points: [30, 50, 80, 90, 110, 75] }]);
    drawing.groups[2].layer = "off";
    drawing.layers = [{ id: "off", name: "Masqué", visible: false }];
    const regular = pageModel.buildPageModel(drawing);
    const delayed = pageModel.buildPageModel(drawing, { deferSegments: true });
    const at = pageModel.readStrokes(delayed);
    expect(regular.segments.map((_, i) => at(i))).toEqual(regular.segments);
    expect(delayed.pathSegment).toEqual(regular.pathSegment);
    const point = { x: 80, y: 90 };
    expect(pageModel.pageScaleIndex(delayed).near(point, 100)).toEqual(pageModel.pageScaleIndex(regular).near(point, 100));
    const drawn = delayed.segments;
    expect(drawn).toEqual(regular.segments);
    expect(delayed.segments).toBe(drawn);
    expect(pageModel.readStrokes(delayed)(0)).toBe(drawn[0]);
  });

  it("reads a chosen network on a large plan without building the complete array of stroke objects", () => {
    const marks = Array.from({ length: 10_000 }, (_, i) => {
      const x = 950 + (i % 100), y = 50 + Math.floor(i / 100);
      return { color: BLACK, points: [x, y, x + 0.2, y] };
    });
    const build = pageModel.buildPageModel;
    let fullReads = 0;
    const models = vi.spyOn(pageModel, "buildPageModel").mockImplementation((...args) => {
      const model = build(...args);
      const descriptor = Object.getOwnPropertyDescriptor(model, "segments")!;
      const getter = descriptor.get;
      if (!getter) fullReads++;
      else Object.defineProperty(model, "segments", { ...descriptor, get() {
        fullReads++;
        return getter.call(model);
      } });
      return model;
    });
    try {
      const prepared = prepareVectorPage(page([...SHEET, ...marks]), { clock: () => 0 });
      const result = prepared.withDecisions(new Map([[BLUE_ID, { class: "EF" as const, confidence: 0.9 }]]));
      const pipes = result.networks?.runs.filter((run) => run.network === "EF") ?? [];
      expect(correspondenceMetres(pipes.reduce((n, run) => n + run.length_pt, 0), 50)).toBeCloseTo(7.5, 1);
      expect(fullReads).toBe(0);
    } finally {
      models.mockRestore();
    }
  });

  it("counts the two local passes without the wait for an answer or earlier replays", () => {
    const times = [10, 23.4, 1000, 1007.4, 2000, 2004];
    const prepared = prepareVectorPage(page(SHEET), { clock: () => times.shift()! });
    const decisions = new Map([[BLUE_ID, { class: "EF" as const, confidence: 0.9 }]]);
    expect(prepared.reading.timings.reading_ms).toBe(13);
    expect(prepared.withDecisions(decisions).timings.reading_ms).toBe(21);
    expect(prepared.withDecisions(decisions).timings.reading_ms).toBe(17);
  });

  it("keeps the first cell's pen on a tie exactly at the tolerance, even across a cell boundary", () => {
    const drawing = page([
      { color: RED, points: [28, 100, 28, 500] },
      { color: BLUE, points: [20, 100, 20, 500] },
    ]);
    expect(penAtPoint(drawing, { x: 24, y: 250 }, 4)?.id).toBe(BLUE_ID);
    expect(penAtPoint(drawing, { x: 24, y: 250 }, 3.99)).toBeNull();
  });

  it("reads the page again with the pen tapped as the network and gives the length the reading measures", () => {
    const extraction = page(SHEET);
    const result = previewUserCorrespondence(extraction, {
      kept: new Map(), network: "EF", target: { point: { x: 300, y: 301.5 }, tolerancePt: 4 },
    });
    expect(result.kind).toBe("preview");
    if (result.kind !== "preview") return;
    expect(result.pen).toMatchObject({ group_id: BLUE_ID, colors: [BLUE] });
    expect(result.previous).toBeNull();
    // The reading with the same correspondence measures the same length.
    const reading = readVectorPage(extraction, { correspondences: new Map([[BLUE_ID, "EF"]]), correspondenceSource: "user" });
    const measured = (reading.networks?.runs ?? []).filter((run) => run.network === "EF").reduce((sum, run) => sum + run.length_pt, 0);
    expect(result.network_pt).toBeCloseTo(measured, 1);
    expect(result.added_pt).toBe(result.network_pt);
    expect(correspondenceMetres(result.network_pt, 50)).toBeCloseTo(7.5, 1);
    // The runs are drawn back in [0, 1] of the page, red never among them.
    expect(result.segments.length).toBeGreaterThan(0);
    // The scale's checks read every run the length counts (PR review), and the band share the page's size.
    expect(result.runs_pt.reduce((sum, [x0, y0, x1, y1]) => sum + Math.hypot(x1 - x0, y1 - y0), 0)).toBeCloseTo(result.network_pt, 1);
    expect(result.page_size_pt).toEqual([1190.55, 841.89]);
    for (const segment of result.segments) for (const value of segment) expect(value).toBeGreaterThanOrEqual(0);
    expect(result.segments.some(([, y0, , y1]) => Math.abs(y0 - 500 / 841.89) < 1e-3 && Math.abs(y1 - 500 / 841.89) < 1e-3)).toBe(false);
  });

  it("only touches the pen said: the red pipe stays out of the blue network, and a kept pen of another network stays its own", () => {
    const extraction = page(SHEET);
    const result = previewUserCorrespondence(extraction, {
      kept: new Map([[BLUE_ID, "EF"]]), network: "ECS", target: { groupId: RED_ID },
    });
    expect(result.kind).toBe("preview");
    if (result.kind !== "preview") return;
    expect(correspondenceMetres(result.network_pt, 50)).toBeCloseTo(5, 1);
    expect(result.added_pt).toBe(result.network_pt);
  });

  it("reads what is not a pipe as the next reading will: its length is not added to the network's", () => {
    // Red is ECS by a kept answer, or no pipe: blue said ECS adds the same length, over another base.
    const extraction = page(SHEET), of = (kept: "ECS" | "autre") => previewUserCorrespondence(extraction, { kept: new Map([[RED_ID, kept]]), network: "ECS", target: { groupId: BLUE_ID } });
    const [counted, dismissed] = [of("ECS"), of("autre")];
    if (counted.kind !== "preview" || dismissed.kind !== "preview") throw new Error("refused");
    expect([counted.network_pt, dismissed.network_pt].map((length) => correspondenceMetres(length, 50))).toEqual([expect.closeTo(12.5, 1), expect.closeTo(7.5, 1)]);
    expect(dismissed.added_pt).toBeCloseTo(counted.added_pt, 1);
  });

  it("adds only the strokes no label names of a colour the legend gives to two networks", () => {
    const text = (str: string, x: number, y: number, height = 6) => ({ str, x, y, width: 0.55 * height * str.length, height, angle: 0 });
    const leader = (x: number, y: number, tip: number): Stroke[] => [{ color: BLACK, width: 0.25, points: [x - 2, y + 1, x + 50, y + 1] }, { color: BLACK, width: 0.25, points: [x - 2, y + 1, x - 2, tip] }];
    const extraction = { ...page([{ color: RED, points: [80, 56, 120, 56] }, { color: RED, points: [80, 80, 120, 80] }, { color: RED, points: [100, 300, 600, 300] },
      { color: RED, points: [100, 420, 400, 420] }, { color: RED, points: [100, 560, 300, 560] }, ...leader(150, 262, 300), ...leader(150, 382, 420)]),
      texts: [text("ECS", 40, 60, 8), text("CS", 40, 84, 8), text("ECS - PER DN 16", 150, 262), text("CS - PVC DN 40", 150, 382)] };
    expect(previewUserCorrespondence(extraction, { kept: new Map(), network: "ECS", target: { groupId: RED_ID } })).toMatchObject({ kind: "preview", network_pt: 700, added_pt: 200, previous: null });
  });

  it("gives the same length to a kept pen shown again by its id", () => {
    const extraction = page(SHEET);
    const tapped = previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { groupId: BLUE_ID } });
    const again = previewUserCorrespondence(extraction, { kept: new Map([[BLUE_ID, "EF"]]), network: "EF", target: { groupId: BLUE_ID } });
    expect(again).toEqual(tapped);
  });

  it("says when no stroke lies under the tap", () => {
    const extraction = page(SHEET);
    const nothing = previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { point: { x: 1000, y: 800 }, tolerancePt: 4 } });
    expect(nothing).toEqual({ kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.nothing });
  });

  it("refuses the background, a lost pen and a raster page", () => {
    const extraction = page(SHEET);
    expect(previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { point: { x: 100, y: 400 }, tolerancePt: 4 } }))
      .toEqual({ kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.background });
    expect(previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { groupId: "c:#123456|w:1|d:" } }))
      .toEqual({ kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.unknownPen });
    expect(previewUserCorrespondence(page(SHEET, 0.95), { kept: new Map(), network: "EF", target: { groupId: BLUE_ID } }))
      .toEqual({ kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.raster });
  });

  it("reads the pen tapped on a drawing stroked over a full-page picture, and still refuses its grey strokes", () => {
    // Hatches and labels spread over the sheet: a drawing, not a scan (page-images.ts isScannedPage).
    const hatches = Array.from({ length: 1_600 }, (_, index): Stroke => {
      const x = 185 + (index % 40) * 20, y = 135 + Math.floor(index / 40) * 14;
      return { color: "#808080", width: 0.3, points: [x, y, x + 3, y + 3] };
    });
    const texts = Array.from({ length: 60 }, (_, index) => ({ str: `Local ${index}`, x: 200 + (index % 10) * 80, y: 140 + Math.floor(index / 10) * 90,
      width: 30, height: 6, angle: 0 }));
    const extraction = { ...page([...SHEET, ...hatches], 1), texts };
    const tap = (point: { x: number; y: number }) => previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { point, tolerancePt: 1 } });
    expect(tap({ x: 300, y: 300 })).toMatchObject({ kind: "preview", network: "EF", pen: { group_id: BLUE_ID }, added_pt: 425.19 });
    expect(tap({ x: 206.5, y: 150.5 })).toEqual({ kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.background });
  });

  it("counts none of the network's length in the grey of the background, draws none of it, and says how long it is", () => {
    // One layer proves the grey to be the background; another draws its pipe in that grey, and its drains in colour.
    const across = (layer: string, color: string, y: number, x1 = 667): Drawn => ({ layer, color, lines: [[100, y, x1, y]] });
    const drains: Drawn = { color: BLUE, layer: "EF", lines: [210, 270, 330, 390, 450].flatMap((x): Line[] =>
      [[x, 500, x + 12, 500], [x + 12, 500, x + 12, 512], [x + 12, 512, x, 512], [x, 512, x, 500]]) };
    const extraction = sheet([across("EU", "#ff8000", 100), across("EU", "#a0a0a0", 140), across("EF", "#a0a0a0", 300), drains, across("DIVERS", RED, 650, 383.46)]);
    const result = previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { point: { x: 300, y: 651 }, tolerancePt: 4 } });
    if (result.kind !== "preview") throw new Error(result.message);
    expect(correspondenceMetres(result.added_pt, 50)).toBeCloseTo(5, 1);
    expect(correspondenceMetres(result.network_pt, 50)).toBeCloseTo(9.2, 1);
    expect(correspondenceMetres(result.background_pt, 50)).toBeCloseTo(10, 1);
    expect(result.runs_pt.filter(([, y0, , y1]) => y0 === 300 && y1 === 300)).toEqual([]);
    expect(result.segments.some(([, y0, , y1]) => y0 === y1 && Math.abs(y0 - 300 / 841.89) < 1e-3)).toBe(false);
  });

  it("counts what the next reading counts of a pen: the branches of each room, and never the marks it leaves away from its pipes", () => {
    // 2.8 m of drain in twelve rooms at 1/100, joined to nothing.
    const calibration = { page: 1, denominator: 100, source: "test" } as const;
    const rooms = Array.from({ length: 12 }, (_, k): Line[] => { const x = 120 + 170 * (k % 6), y = 150 + 220 * Math.floor(k / 6); return [[x, y, x + 57, y], [x + 57, y, x + 57, y + 22.37]]; }).flat();
    const marks = Array.from({ length: 12 }, (_, k): Line => [120 + 80 * k, 600, 129 + 80 * k, 600]), collectors: Line[] = [[100, 700, 900, 700], [100, 740, 900, 740]];
    for (const [lines, counted, waiting] of [[rooms, 33.6, 0], [[...marks, ...collectors], 56.44, 3.81]] as const) {
      const extraction = sheet([{ layer: "LOT 7", color: RED, lines: [...lines] }]);
      const result = previewUserCorrespondence(extraction, { kept: new Map(), network: "EU", target: { point: { x: lines[0][0] + 5, y: lines[0][1] }, tolerancePt: 4 }, calibration });
      if (result.kind !== "preview") throw new Error(result.message);
      const totals = readVectorPage(extraction, { calibration, correspondences: new Map([[result.pen.group_id, "EU"]]), correspondenceSource: "user" }).networks!.totals;
      expect(totals.map(({ length_m, reviewExtent }) => [length_m, reviewExtent])).toEqual([[expect.closeTo(counted, 1), undefined], ...(waiting ? [[expect.closeTo(waiting, 1), "loose"]] : [])]);
      expect([result.network_pt, result.added_pt, result.background_pt].map((length) => correspondenceMetres(length, 100))).toEqual([counted, counted, waiting].map((metres) => expect.closeTo(metres, 1)));
    }
  });

  /** Pieces of a drain filled at its width, edge to edge. */
  const filled = (y0: number, y1: number, ...xs: number[]): Stroke[] => xs.slice(1).map((x, k) =>
    ({ color: BLUE, width: 0, filled: true, points: [xs[k], y0, x, y0, x, y1, xs[k], y1, xs[k], y0] }));

  it("counts nothing of a drain the next reading holds, whatever the reason: the edges of a surface, the second edge of a pipe", () => {
    const calibration = { page: 1, denominator: 50, source: "test" } as const, surface = filled(300, 311.34, 100, 300, 450, 700, 820);
    // One drain filled in two pieces, and one drawn as two edges, their size printed without a network: two ways to draw Ø200.
    const edges: Stroke[] = [...filled(160, 172, 158, 184, 220), ...[210, 221].map((y) => ({ color: BLUE, width: 0, points: [221, y, 571, y] }))];
    for (const [strokes, texts] of [[surface, [written("Ø200", 250, 297)]], [edges, [written("Ø200", 166, 158), written("Ø200", 261, 208)]]] as const) {
      const extraction = { ...page(strokes), texts: [...texts] };
      const result = previewUserCorrespondence(extraction, { kept: new Map(), network: "EU", target: { point: { x: strokes[0].points[0] + 20, y: strokes[0].points[1] }, tolerancePt: 2 }, calibration });
      if (result.kind !== "preview") throw new Error(result.message);
      const totals = readVectorPage(extraction, { calibration, correspondences: new Map([[result.pen.group_id, "EU"]]), correspondenceSource: "user" }).networks!.totals;
      const lengthOf = (held: boolean) => totals.filter(({ reviewExtent }) => Boolean(reviewExtent) === held).reduce((sum, { length_pt }) => sum + length_pt, 0);
      expect(lengthOf(true)).toBeGreaterThan(300);
      expect([result.network_pt, result.background_pt]).toEqual([lengthOf(false), lengthOf(true)].map((length) => expect.closeTo(length, 1)));
    }
  });

  it("never says that a pen adds less than nothing: the surface it names takes a stroke of another pen in its edge", () => {
    const calibration = { page: 1, denominator: 200, source: "test" } as const, pen: Stroke = { color: BLUE, width: 1.4, points: [175, 190, 184.9, 190, 184.9, 197.1] };
    const extraction = { ...page([pen, ...filled(160, 195, 180, 265.4, 320.2, 426.8)]), texts: [written("EV Ø110", 202, 158)] };
    const result = previewUserCorrespondence(extraction, { kept: new Map([[groupId({ layer: null, color: BLUE, width: 1.4, dash: null }), "EU"]]), network: "EU",
      target: { groupId: groupId({ layer: null, color: BLUE, width: 0, dash: null }) }, calibration });
    if (result.kind !== "preview") throw new Error(result.message);
    expect([result.network_pt, result.added_pt]).toEqual([expect.closeTo(7.1, 1), 0]);
    expect(result.background_pt).toBeGreaterThan(500);
  });

  it("never takes from a pen's length what its answer moves to the grey of the background", () => {
    // Nothing proves the grey of the EF layer, until the member names the pen that draws its own pipe over a grey line.
    const across = (layer: string, color: string, y: number, x1 = 667): Drawn => ({ layer, color, lines: [[100, y, x1, y]] });
    const drains: Drawn = { color: BLUE, layer: "EF", lines: [210, 270, 330, 390, 450].flatMap((x): Line[] =>
      [[x, 500, x + 12, 500], [x + 12, 500, x + 12, 512], [x + 12, 512, x, 512], [x, 512, x, 500]]) };
    for (const [x1, metres] of [[383.46, 5], [950.4, 15]]) {
      const extraction = sheet([across("EF", "#a0a0a0", 300), drains, across("LOT 7", RED, 650, x1), across("LOT 7", "#a0a0a0", 700, 157)]);
      const result = previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { point: { x: 300, y: 650 }, tolerancePt: 4 } });
      if (result.kind !== "preview") throw new Error(result.message);
      expect(correspondenceMetres(result.added_pt, 50)).toBeCloseTo(metres, 1);
      expect(correspondenceMetres(result.network_pt, 50)).toBeCloseTo(metres + 4.23, 1);
      expect(correspondenceMetres(result.background_pt, 50)).toBeCloseTo(10, 1);
    }
  });

  it("never takes from a pen's length the marks of the network's other pens, which wait once it draws a pipe", () => {
    // Alone in their network, the ends in the EU layer are its pipes; beside the 20 m of the pen, they may be marks.
    const ends = Array.from({ length: 8 }, (_, k): Line => [120 + 80 * k, 300, 134 + 80 * k, 300]);
    const extraction = sheet([{ layer: "EU", color: BLUE, lines: ends }, { layer: "LOT 7", color: RED, lines: [[100, 650, 667, 650], [100, 700, 667, 700]] }]);
    const result = previewUserCorrespondence(extraction, { kept: new Map(), network: "EU", target: { point: { x: 300, y: 650 }, tolerancePt: 4 } });
    if (result.kind !== "preview") throw new Error(result.message);
    expect([result.network_pt, result.added_pt, result.background_pt]).toEqual([1134, 1134, 112]);
  });

  it("counts the grey pipe the member points at, whatever proves that grey to be the background", () => {
    const across = (layer: string, color: string, y: number): Drawn => ({ layer, color, lines: [[100, y, 667, y]] });
    for (const layer of ["LOT 7", "EF"]) {
      const symbols: Drawn = { color: BLUE, layer, lines: [210, 270, 330].flatMap((x): Line[] => [[x, 500, x + 12, 500], [x + 12, 500, x + 12, 512], [x + 12, 512, x, 512], [x, 512, x, 500]]) };
      const extraction = sheet([across("EU", "#ff8000", 100), across("EU", "#a0a0a0", 140), across(layer, "#a0a0a0", 300), symbols]);
      const result = previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { point: { x: 300, y: 300 }, tolerancePt: 4 } });
      if (result.kind !== "preview") throw new Error(result.message);
      expect(result.background_pt).toBe(0);
      expect(result.runs_pt.filter(([, y0, , y1]) => y0 === 300 && y1 === 300)).toHaveLength(1);
      expect(correspondenceMetres(result.added_pt, 50)).toBeGreaterThan(9.9);
    }
  });

  it("picks the coloured pipe drawn over the background's grey, whose layer keeps its drains in colour, whichever is drawn first", () => {
    const across = (layer: string, color: string, x1 = 667): Drawn => ({ layer, color, lines: [[100, 300, x1, 300]] });
    const drains: Drawn = { color: BLUE, layer: "EF", lines: [210, 270, 330].flatMap((x): Line[] => [[x, 500, x + 12, 500], [x + 12, 500, x + 12, 512], [x + 12, 512, x, 512], [x, 512, x, 500]]) };
    const proof: Drawn[] = [{ ...across("EU", "#ff8000"), lines: [[100, 100, 667, 100]] }, { ...across("EU", "#a0a0a0"), lines: [[100, 140, 667, 140]] }];
    for (const drawn of [[across("EF", "#a0a0a0"), across("LOT 7", RED, 383.46)], [across("LOT 7", RED, 383.46), across("EF", "#a0a0a0")]]) {
      const result = previewUserCorrespondence(sheet([...proof, ...drawn, drains]), { kept: new Map(), network: "EF", target: { point: { x: 180, y: 300 }, tolerancePt: 4 } });
      if (result.kind !== "preview") throw new Error(result.message);
      expect(result.pen.layer_name).toBe("LOT 7");
      expect(correspondenceMetres(result.added_pt, 50)).toBeCloseTo(5, 1);
      expect(correspondenceMetres(result.background_pt, 50)).toBeCloseTo(5, 1);
    }
  });

  it("picks the coloured pen over the wall it runs along", () => {
    const extraction = page([...SHEET, { color: BLUE, points: [150, 102, 400, 102] }]);
    expect(penAtPoint(extraction, { x: 300, y: 101 }, 4)?.id).toBe(BLUE_ID);
  });

  it("reads a fictional PDF drawn without legend nor labels: the blue pen tapped gives the blue pipes' length", async () => {
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([1190.55, 841.89]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    // A title block whose scale the reading may read, and no legend, no pipe label.
    sheet.drawText("PLAN FICTIF NIVEAU R+1 - ECHELLE 1/50", { x: 800, y: 40, font, size: 10 });
    const draw = (color: ReturnType<typeof rgb>, thickness: number, [x0, y0, x1, y1]: readonly number[]) =>
      sheet.drawLine({ start: { x: x0!, y: 841.89 - y0! }, end: { x: x1!, y: 841.89 - y1! }, thickness, color });
    for (const [x0, y0, x1, y1] of [[100, 100, 900, 100], [900, 100, 900, 700], [900, 700, 100, 700], [100, 700, 100, 100]]) {
      draw(rgb(0, 0, 0), 1.5, [x0!, y0!, x1!, y1!]);
    }
    draw(rgb(0, 0, 1), 0.7, [200, 300, 483.46, 300]);
    draw(rgb(0, 0, 1), 0.7, [600, 200, 600, 341.73]);
    draw(rgb(0.88, 0, 0), 0.7, [200, 500, 483.46, 500]);
    const extraction = await extractVectorPage(await pdf.save(), 1);
    const before = readVectorPage(extraction);
    expect((before.networks?.runs ?? []).length).toBe(0);
    const result = previewUserCorrespondence(extraction, {
      kept: new Map(), network: "EF", target: { point: { x: 340, y: 300.5 }, tolerancePt: 4 },
    });
    expect(result.kind).toBe("preview");
    if (result.kind !== "preview") return;
    expect(result.pen.colors).toEqual(["#0000ff"]);
    expect(correspondenceMetres(result.network_pt, 50)).toBeCloseTo(7.5, 1);
  });
});

// Air ducts, lot 1: the air codes joined the networks after the table's check was written (pipes only). A member is not
// offered an air network for a pen, and the command naming one is refused before the database would.
describe("the networks a member may say of a pen", () => {
  it("are the pipes' only: no air duct's network is offered nor accepted", () => {
    expect(USER_CORRESPONDENCE_NETWORKS.filter((code) => (AIR_NETWORK_CODES as readonly string[]).includes(code))).toEqual([]);
    expect(USER_CORRESPONDENCE_NETWORKS).toContain("EF");
    const preview = (network: string) => userCorrespondenceCommandSchema.safeParse({ action: "preview", network, point: { x: 0.5, y: 0.5 } }).success;
    expect(preview("EF")).toBe(true);
    expect(preview("AS")).toBe(false);
  });
});
