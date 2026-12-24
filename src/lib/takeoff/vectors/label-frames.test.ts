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
//   though other pipes, whatever their shape, end on the same frame, one drawn tight around a sentence too;
// - each framed label is compared with every line of the sheet;
// - a frame drawn over a room's name is no longer full of its own texts, and stays pipe; or a loop of pipe around a room
//   whose names have no colour, or another one, is lost;
// - the cards of a sewer plan (a manhole, its levels, its depth), hundreds on a sheet, are counted as pipe: drawn twice, with
//   round corners, in several strokes, along a street, with a table in them or with a leader square to them; or the pipes
//   of an appliance framed with three texts are lost with its frame.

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

  it("reads a frame by the texts of its own colour, whatever the plan prints under it", () => {
    const own = (one: VectorText): VectorText => ({ ...one, color: "#0000ff" }), room = text("SALLE DE REUNION 12", 330, 521, 14), under = { ...room, color: "#808080" };
    expect(metres([PIPE, FRAME, LEADER], [...LABEL.map(own), under])).toBe(5);
    // Without a colour of its own, the frame is read as before; and a loop of pipe around the name of a room stays.
    expect(metres([PIPE, box(400, 300, 683.46, 583.46)], [{ ...text("Sanitaires", 500, 440, 8), color: "#808080" }])).toBeGreaterThan(24.5);
  });

  // The card of a manhole, 40 by 26 pt, from the point given.
  const CARD = ["B6", "T :51.50", "Fe :50.37"], rows = (x: number, y: number) => CARD.map((str, k) => text(str, x + 4, y + 8 + 7.5 * k));

  it("counts neither the card of a manhole nor its leader, drawn twice or with a table in it", () => {
    const card = box(400, 500, 440, 526), leader = [250, 600, 400, 513];
    expect(metres([PIPE, card, leader], rows(400, 500))).toBe(5);
    expect(metres([PIPE, card, card, leader, leader, [400, 509, 440, 509], [420, 500, 420, 526]], rows(400, 500))).toBe(5);
    // Two texts may be the size and the network of a pipe drawn at its width; a room may hold three names.
    expect(metres([PIPE, box(400, 500, 440, 526)], rows(400, 500).slice(0, 2))).toBeGreaterThan(7);
    expect(metres([PIPE, box(400, 300, 683.46, 583.46)], CARD.map((str, k) => text(str, 500, 400 + 20 * k)))).toBeGreaterThan(24.5);
  });

  it("keeps the pipes of an appliance framed with three texts", () => {
    const pipes = [410, 420, 430].map((x) => [x, 526, x, 526 + FIVE_M / 2]);
    expect(metres([PIPE, box(400, 500, 440, 526), ...pipes], ["Nourrice", "EF", "3 départs"].map((str, k) => text(str, 404, 508 + 7.5 * k)))).toBe(12.5);
  });

  it("counts no card with round corners, in one path or in strokes, along the sheet or its street", () => {
    /** A card's outline from (x, y): its four sides, and between them its corners in three points, turned by `degrees`. */
    const sides = (x: number, y: number, radius: number, degrees = 0) => {
      const c = Math.cos((degrees * Math.PI) / 180), s = Math.sin((degrees * Math.PI) / 180), on = ([a, b]: readonly number[]) => [x + a * c - b * s, y + a * s + b * c], cut = radius * (1 - Math.SQRT1_2);
      const straight = [[radius, 0, 40 - radius, 0], [40, radius, 40, 26 - radius], [40 - radius, 26, radius, 26], [0, 26 - radius, 0, radius]];
      const round = [[40 - radius, 0, 40 - cut, cut, 40, radius], [40, 26 - radius, 40 - cut, 26 - cut, 40 - radius, 26], [radius, 26, cut, 26 - cut, 0, 26 - radius], [0, radius, cut, cut, radius, 0]];
      return { strokes: straight.flatMap((side, k) => [side, round[k]]).map((line) => Array.from({ length: line.length / 2 }, (_, k) => on(line.slice(2 * k, 2 * k + 2))).flat()), on };
    };
    // Its leader ends on a round corner.
    const { strokes, on } = sides(400, 500, 6), one = [...strokes.flat(), ...strokes[0].slice(0, 2)];
    expect(metres([PIPE, one, [250, 600, ...on([1.76, 24.24])]], rows(400, 500))).toBe(5);
    expect(metres([PIPE, ...strokes, [420, 526, 420, 600]], rows(400, 500))).toBe(5);
    // Drawn against each other, along a street that turns by 4°.
    const street = sides(400, 500, 9, 4), turned = rows(0, 0).map((row) => { const [x, y] = street.on([row.x, row.y]); return { ...row, x, y, angle: (4 * Math.PI) / 180 }; });
    const against = street.strokes.map((line, k) => (k % 2 ? line : [...line.slice(2), ...line.slice(0, 2)]));
    expect(metres([PIPE, ...against, [...street.on([20, 26]), ...street.on([20, 100])]], turned)).toBe(5);
    // A loop of pipe with round corners, around a room, stays.
    const loop = [500, 300, 700, 300, 720, 320, 720, 500, 700, 520, 500, 520, 480, 500, 480, 320, 500, 300];
    expect(metres([PIPE, loop], [text("Local technique", 560, 400), text("CTA 1", 560, 420), text("12 m2", 560, 440)])).toBeGreaterThan(18);
  });

  it("counts neither a frame drawn tight around a sentence nor the line that leaves it, in one path or in four strokes", () => {
    const sentence = [text("Départ radiateurs en dalle", 404, 509, 8)], tight = box(400, 498, 522, 512);
    const sides = [0, 1, 2, 3].map((k) => tight.slice(2 * k, 2 * k + 4));
    expect(metres([PIPE, tight, [400, 505, 340, 599]], sentence)).toBe(5);
    expect(metres([PIPE, ...sides], sentence)).toBe(5);
    // A leader that points at nothing the page draws is as well a pipe that ends there: it is counted, 1.5 m here.
    expect(metres([PIPE, tight, [522, 505, 560, 580]], sentence)).toBe(6.5);
    // A size in a pipe drawn at its width.
    expect(metres([PIPE, box(400, 498, 440, 510)], [text("PVC Ø200", 403, 508, 7)])).toBeGreaterThan(5.5);
  });

  it("keeps the pipes of an appliance framed tight around its name, but not its frame", () => {
    const read = (...pipes: number[][]) => metres([box(400, 498, 522, 512), ...pipes], [text("Ballon eau chaude sanitaire", 404, 509, 7.5)]);
    // One pipe of 4 m square to the frame; two of 4 m that slant from its edge, as a leader would.
    expect(read([522, 505, 522 + 0.8 * FIVE_M, 505])).toBe(4);
    expect(read([522, 505, 580, 720], [400, 505, 342, 720])).toBeCloseTo(7.9, 0);
  });

  it("keeps the one pipe of an appliance framed tight around its name, with an elbow or slanted into nothing", () => {
    const read = (pipe: number[]) => metres([PIPE, box(400, 498, 522, 512), pipe], [text("Ballon eau chaude sanitaire", 404, 509, 7.5)]) - 5;
    expect(read([522, 505, 542, 505, 542, 285])).toBeCloseTo(4.2, 1);
    expect(read([522, 505, 642, 345])).toBeCloseTo(3.5, 1);
  });

  it("keeps the pipes of a manifold framed with round corners, whatever figure it prints", () => {
    const [x, y, w, h, r, q] = [400, 500, 40, 26, 4, 1.2];
    const frame = [x + r, y, x + w - r, y, x + w - q, y + q, x + w, y + r, x + w, y + h - r, x + w - q, y + h - q, x + w - r, y + h, x + r, y + h, x + q, y + h - q, x, y + h - r, x, y + r, x + q, y + q, x + r, y];
    const read = (texts: string[], ...pipes: number[][]) => metres([PIPE, frame, ...pipes], texts.map((str, k) => text(str, 404, 508 + 7.5 * k))) - 5;
    expect(read(["Nourrice", "EF", "5 départs"], ...[408, 414, 420, 426, 432].map((at) => [at, 526, at, 580]))).toBeCloseTo((5 * 54 * 5) / FIVE_M, 1);
    expect(read(["Nourrice", "EF", "1 départ"], [440, 513, 690, 513])).toBeCloseTo((250 * 5) / FIVE_M, 1);
    for (const figure of ["0,35 m3/h", "12,50 kW", "1,25 l/s", "2,50 bar", "NF 51,50"]) {
      expect(read(["Nourrice", "EF", figure], ...[408, 414, 420, 426, 432].map((at) => [at, 526, at, 686]))).toBeCloseTo((5 * 160 * 5) / FIVE_M, 1);
    }
    expect(read(["Module", "1 départ", "35,50 kW"], [440, 513, 690, 513])).toBeCloseTo((250 * 5) / FIVE_M, 1);
    // The card of a manhole prints its levels: the line that leaves it, as straight and as long, is its leader.
    expect(read(["EU 8", "T 51,50", "Fe 50,12"], [440, 513, 690, 513])).toBe(0);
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
