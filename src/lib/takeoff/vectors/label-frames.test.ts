import { describe, expect, it } from "vitest";

import type { VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { labelFrameStrokes } from "@/lib/takeoff/vectors/label-frames";
import { buildPageModel } from "@/lib/takeoff/vectors/page-model";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// The labels a drawing tool frames in the pen of their network (label-frames.ts), on an invented storey. Ways it could
// fail, written before the change:
// - the frame and its leader are counted as pipe, or the size written in the frame no longer reaches the pipe its leader points at;
// - a loop of pipe around a named room, a pipe drawn as a rectangle at its width with its size inside, or a pipe that
//   crosses a frame, is lost;
// - a pipe that leaves a framed appliance (a manifold, a tank) is taken for a leader, straight, with an elbow or slanted,
//   though other pipes, whatever their shape, end on the same frame;
// - each framed label is compared with every line of the sheet.

const FIVE_M = 283.46;
/** A pipe of 5 m on site at 1/50. */
const PIPE = [100, 600, 100 + FIVE_M, 600];
const box = (x0: number, y0: number, x1: number, y1: number) => [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0];
const text = (str: string, x: number, y: number, height = 6): VectorText => ({ str, x, y, width: 0.55 * height * str.length, height, angle: 0 });

function sheet(lines: readonly number[][], texts: readonly VectorText[]): VectorPageExtraction {
  const paths: VectorPath[] = [], points: number[] = [];
  for (const line of lines) {
    paths.push({ group: 0, start: points.length / 2, count: line.length / 2, closed: false });
    points.push(...line);
  }
  return {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: [{ id: "1", name: "PLB_EF", visible: true }],
    groups: [{ layer: "1", color: "#0000ff", width: 0.5, dash: null }], texts: [...texts], paths, points: Float32Array.from(points),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

const networksOf = (lines: readonly number[][], texts: readonly VectorText[]) =>
  readVectorPage(sheet(lines, texts), { calibration: { page: 1, denominator: 50, source: "test" }, clock: () => 0 }).networks;
const metres = (lines: readonly number[][], texts: readonly VectorText[]) =>
  Math.round((networksOf(lines, texts)?.totals ?? []).reduce((sum, { length_m }) => sum + (length_m ?? 0), 0) * 10) / 10;

describe("the framed labels of a network", () => {
  // Two lines of text in 100 by 25 pt, and a leader from the frame's side to the pipe, with a landing.
  const FRAME = box(400, 500, 500, 525), LEADER = [250, 599, 380, 512, 400, 512];
  const LABEL = [text("Robinet garage", 410, 510), text("avec purge", 410, 520)];

  it("counts neither the frame of a label nor its leader as pipe", () => {
    expect(metres([PIPE, FRAME, LEADER], LABEL)).toBe(5);
    // A line between its two rows, 1.8 m at this scale, is no second leader.
    expect(metres([PIPE, FRAME, LEADER, [400, 512.5, 500, 512.5]], LABEL)).toBeLessThan(7);
  });

  it("gives the pipe the size written in the frame, by its leader", () => {
    // The leader lands on another pipe than the one below the frame.
    const near = [100 + FIVE_M, 535, 100 + 2 * FIVE_M, 535], sizes = [text("EF PER Ø20", 405, 516)];
    const { totals = [], labels } = networksOf([PIPE, near, box(400, 505, 442, 520), [250, 599, 380, 512, 400, 512]], sizes) ?? {};
    expect(totals.map(({ dn, material, length_m }) => [dn, material, Math.round(length_m ?? 0)])).toEqual(expect.arrayContaining([[20, "per", 5], [null, null, 5]]));
    expect(labels).toMatchObject({ attached: 1, unattached: 0 });
  });

  it("keeps a loop of pipe around a named room, with the pipe that feeds it", () => {
    const loop = metres([PIPE, box(400, 300, 683.46, 583.46), [500, 583.46, 500, 600]], [text("Sanitaires", 500, 440, 8)]);
    expect(loop).toBeGreaterThan(24.5);
  });

  it("keeps a frame that no leader leaves, and the pipe that crosses one", () => {
    expect(metres([PIPE, FRAME], LABEL)).toBeGreaterThan(8);
    expect(metres([[100, 512, 100 + 2 * FIVE_M, 512], FRAME, LEADER], LABEL)).toBeCloseTo(10, 0);
  });

  it("keeps the pipes that leave a framed appliance, straight, with elbows or on a slanted wing", () => {
    // Its own frame counts with them, 2.8 m: nothing tells it from a loop of pipe.
    const leaving = (...pipes: number[][]) => metres([box(400, 400, 460, 420), ...pipes], [text("Nourrice EF", 410, 413)]) - 2.8;
    expect(leaving([460, 410, 460 + FIVE_M, 410], [430, 420, 430, 420 + 0.8 * FIVE_M])).toBeCloseTo(9, 0);
    expect(leaving([460, 410, 540, 410, 540, 470, 620, 470])).toBeCloseTo(3.9, 0);
    // An elbow at 45°, a pipe with its elbow in a wing at 20°, and one of 8 m that joins this wing after a straight start.
    expect(leaving([460, 410, 480, 410, 580, 510])).toBeCloseTo(2.8, 0);
    expect(leaving([460, 410, 560, 446.4, 523.6, 546.4])).toBeCloseTo(3.8, 0);
    expect(leaving([460, 410, 480, 410, 906.2, 565.1])).toBeCloseTo(8.4, 0);
  });

  it("keeps the slanted pipes of a framed manifold, and the one that leaves a tank straight first", () => {
    // Three pipes leave square by 0.3 m, then run 4 m at 30° or 43°; the tank's goes straight for 1 m, then 3 m at 20°.
    const slanted = (y: number, square: number, degrees: number, long: number) => [460, y, 460 + square, y,
      460 + square + long * Math.cos((degrees * Math.PI) / 180), y + long * Math.sin((degrees * Math.PI) / 180)];
    const read = (name: string, pipes: number[][]) => metres([box(400, 400, 460, 430), ...pipes], [text(name, 408, 418, 8)]);
    for (const degrees of [30, 43]) expect(read("Nourrice", [405, 415, 425].map((y) => slanted(y, 17, degrees, 0.8 * FIVE_M)))).toBeGreaterThan(15);
    expect(read("Ballon ECS", [slanted(415, 56.7, 20, 0.6 * FIVE_M)])).toBeGreaterThan(6.5);
  });

  it("keeps a framed appliance with one pipe shaped as a leader, when another line ends on its frame", () => {
    // 0.3 m square to the frame, then 3 m at 30°, beside another pipe: two straight ones, one that arrives, one of many elbows.
    const leader = [460, 425, 477, 425, 624.3, 510], frame = box(400, 400, 460, 430);
    const read = (...pipes: number[][]) => metres([frame, leader, ...pipes], [text("Nourrice", 408, 418, 8)]);
    expect(read([460, 405, 460 + 0.8 * FIVE_M, 405], [460, 412, 460 + 0.8 * FIVE_M, 412])).toBeCloseTo(14.5, 0);
    expect(read([400, 415, 400 - FIVE_M, 415])).toBeCloseTo(11.5, 0);
    expect(read([430, 400, 430, 380, 410, 380, 410, 340, 300, 340])).toBeCloseTo(9.8, 0);
    expect(read()).toBe(0);
    // Four legs are more than a leader's.
    expect(metres([frame, [460, 425, 477, 425, 520, 440, 560, 460, 624.3, 510]], [text("Nourrice", 408, 418, 8)])).toBeCloseTo(6.5, 0);
  });

  it("keeps a framed appliance whose other pipe belongs to a network nobody has named yet", () => {
    const page = sheet([box(400, 400, 460, 430), [460, 425, 477, 425, 624.3, 510], [400, 415, 400 - FIVE_M, 415]], [text("Nourrice", 408, 418, 8)]);
    page.layers.push({ id: "2", name: "Calque2", visible: true });
    page.groups.push({ layer: "2", color: "#ff0000", width: 0.5, dash: null });
    page.paths[2] = { ...page.paths[2], group: 1 };
    const model = buildPageModel(page);
    expect([[true, false], [true, true]].map((eligible) => labelFrameStrokes(model, eligible).strokes.size)).toEqual([0, 0]);
  });

  // Counted in coordinates read, not in seconds: ten times the labels cost ten times as much, not a hundred with the lines.
  it("looks for a label's leader around its frame only", () => {
    const lines = Array.from({ length: 2000 }, (_, k) => { const x = 60 + 5 * (k % 200), y = 600 + 4 * Math.floor(k / 200); return [x, y, x + 3, y]; });
    const reads = (labels: number) => {
      const place = Array.from({ length: labels }, (_, k) => [60 + 45 * (k % 24), 40 + 22 * Math.floor(k / 24)]);
      const { extraction, ...model } = buildPageModel(sheet([...place.map(([x, y]) => box(x, y, x + 30, y + 12)), ...lines], place.map(([x, y]) => text("Robinet", x + 1, y + 9))));
      let count = 0;
      const points = new Proxy(extraction.points, { get: (target, key) => { count += 1; return Reflect.get(target, key); } });
      expect(labelFrameStrokes({ ...model, extraction: { ...extraction, points } }, [true]).strokes.size).toBe(0);
      return count;
    };
    expect(reads(400) - reads(40)).toBeLessThan(100 * 360);
  });
});

describe("the size of a framed label, wherever its line stands (relecture 1699)", () => {
  const LEAD = [400, 512, 380, 512, 250, 600];
  it.each([
    ["centred under a wide line", box(400, 500, 500, 525), [text("Alimentation de la cuisine", 405, 510), text("EF Ø20", 440, 521)]],
    ["on the third line", box(400, 503, 500, 545), [text("Alimentation", 405, 514), text("cuisine niveau 1", 405, 526), text("EF Ø20", 405, 538)]],
  ])("reaches the pipe %s", (_, frame, texts) => {
    const totals = networksOf([PIPE, frame, LEAD], texts)?.totals ?? [];
    expect(totals.map(({ network, dn, length_m }) => [network, dn, Math.round((length_m ?? 0) * 10) / 10])).toEqual([["EF", 20, 5]]);
  });
});
