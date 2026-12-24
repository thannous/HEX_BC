import { describe, expect, it } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// A size printed without its network along a pipe whose network is read (bare-sizes.ts), on an invented storey at 1/50. Ways it
// could go wrong, written before the change:
// - the pipe keeps no diameter although « Ø100 » or « DN 20 » is written along it;
// - the size of a duct, of a neighbour, of a hole, of a pipe beyond a wall, or of a size no such pipe is made in, goes to it;
// - a size at the end of a leader goes to the pipe the text happens to lie by;
// - a page that writes its sizes in the pen of their pipes is not believed, or one that writes them all in one colour is;
// - two sizes one above the other, for two pipes, are read as one label;
// - the frame of a label, or its underline, is taken for a wall;
// - the size of a hole in a wall cuts the pipe that goes through it in two sizes, or names a pipe no label sizes.

type Point = [number, number];
type Line = { points: Point[]; layer?: string; color?: string; closed?: boolean; filled?: true; width?: number };
const DRAIN = "PLB_EU", COLD = "PLB_EF", HEAT = "CVC_HW", WALL = "ARCHI_MURS", DUCT = "DIVERS_1", NOTE = "TEXTES";
const PEN: Record<string, string> = { [DRAIN]: "#8b4513", [COLD]: "#0070c0", [HEAT]: "#d01020", [WALL]: "#404040", [DUCT]: "#10a010", [NOTE]: "#000000" };
const pipe = (layer: string, y: number, x0 = 100, x1 = 600): Line => ({ layer, points: [[x0, y], [x1, y]] });
/** A 6 pt text whose middle is at x, its baseline at y. */
const text = (str: string, x: number, y: number, color?: string): VectorText =>
  ({ str, x: x - 1.65 * str.length, y, width: 3.3 * str.length, height: 6, angle: 0, ...(color && { color }) });

function runsOf(lines: readonly Line[], texts: readonly VectorText[], denominator = 50) {
  const groups: VectorGroupKey[] = [], paths: VectorPath[] = [], points: number[] = [];
  for (const { points: line, layer = NOTE, color = PEN[layer], closed = false, filled, width = 0.5 } of lines) {
    let group = groups.findIndex((key) => key.layer === layer && key.width === width && key.color === color);
    if (group < 0) group = groups.push({ layer, color, width, dash: null }) - 1;
    paths.push({ group, start: points.length / 2, count: line.length, closed, ...(filled && { filled }) });
    points.push(...line.flat());
  }
  const sheet: VectorPageExtraction = {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0,
    layers: Object.keys(PEN).map((name) => ({ id: name, name, visible: true })), groups, texts: [...texts], paths, points: Float32Array.from(points),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
  return readVectorPage(sheet, { calibration: { page: 1, denominator, source: "test" }, clock: () => 0 }).networks?.runs ?? [];
}
const read = (...page: Parameters<typeof runsOf>) => runsOf(...page).map(({ network, dn, segment }) => [network, dn, Math.round(segment.y0)]).sort((left, right) => Number(left[2]) - Number(right[2]));

describe("a size written without its network", () => {
  it("cuts a pipe where its size stays and its material changes, as complete labels do", () => {
    const joint: Line = { layer: COLD, points: [[100, 300], [350, 300], [600, 300]] };
    const spec = (texts: readonly VectorText[]) => runsOf([joint], texts).map(({ material, notation, dn, length_pt }) => [material, `${notation}${dn}`, Math.round(length_pt)]);
    for (const network of ["EF ", ""]) {
      expect(spec([text(`${network}DN 25 cuivre`, 200, 297), text(`${network}DN 25 acier`, 500, 297)])).toEqual([["cuivre", "DN25", 250], ["acier", "DN25", 250]]);
      expect(spec([text(`${network}DN 25`, 200, 297), text(`${network}Ø25`, 500, 297)])).toEqual([[null, "DN25", 250], [null, "Ø25", 250]]);
    }
    // One size printed twice, once with less, stays one pipe.
    expect(spec([text("DN 25 cuivre", 200, 297), text("DN 25", 500, 297)])).toEqual([["cuivre", "DN25", 500]]);
  });

  it.each(["Ø100", "DN 100", "Ø100 PVC SN8 2 %", "p = 1,5 % Ø100", "PVC Ø100 L = 4,20 m", "PVC évacuation Ø100"])("gives « %s » to the pipe it is written along", (label) => {
    expect(read([pipe(DRAIN, 300)], [text(label, 300, 297)])).toEqual([["EU", 100, 300]]);
  });

  it("gives it to the only pipe it can be of, under its text or over it, and never across a corner", () => {
    expect(read([pipe(HEAT, 300), { layer: HEAT, points: [[600, 300], [600, 500]] }, pipe(COLD, 500, 100, 400)], [text("DN 20", 300, 309)]))
      .toEqual([["HW", 20, 300], ["HW", 20, 300], ["EF", null, 500]]);
  });

  it.each(["Réservation Ø100", "Ø100 percement", "Regard Ø100", "100", "Ø100 à déposer", "Vanne DN 100", "Poteau Ø100"])("takes no size from « %s »", (label) => {
    expect(read([pipe(DRAIN, 300)], [text(label, 300, 297)])).toEqual([["EU", null, 300]]);
  });

  it("takes no size such a pipe is not made in: a drain of 20, a cold water of 700, a heating pipe of « Ø 250 », a duct's section", () => {
    expect(read([pipe(DRAIN, 200), pipe(COLD, 300), pipe(HEAT, 400), pipe(HEAT, 500)],
      [text("DN 20", 300, 197), text("DN 700", 300, 297), text("Ø 250", 300, 397), text("250x200", 300, 497)]).map(([, dn]) => dn)).toEqual([null, null, null, null]);
    expect(read([pipe(HEAT, 400)], [text("DN 250", 300, 397)])).toEqual([["HW", 250, 400]]);
  });

  it("names neither of two pipes as near, and the clearly nearer one", () => {
    expect(read([pipe(COLD, 300), pipe(HEAT, 312)], [text("DN 20", 300, 309)]).map(([, dn]) => dn)).toEqual([null, null]);
    expect(read([pipe(COLD, 300), pipe(HEAT, 318)], [text("DN 20", 300, 309)])).toEqual([["EF", 20, 300], ["HW", null, 318]]);
  });

  it("leaves a size to the line of another colour it is written along, though that line is no pipe read", () => {
    expect(read([pipe(HEAT, 306), pipe(DUCT, 298)], [text("DN 80", 300, 297)])).toEqual([["HW", null, 306]]);
  });

  it("gives no size through a wall, but minds neither the frame of the label nor its underline", () => {
    const frame: Line = { closed: true, points: [[285, 289], [315, 289], [315, 299], [285, 299], [285, 289]] };
    expect(read([pipe(DRAIN, 304), pipe(WALL, 300)], [text("Ø100", 300, 297)])).toEqual([["EU", null, 304]]);
    expect(read([pipe(DRAIN, 304), frame], [text("Ø100", 300, 297)])).toEqual([["EU", 100, 304]]);
    expect(read([pipe(DRAIN, 304), { points: [[292, 298.5], [308, 298.5]] }], [text("Ø100", 300, 297)])).toEqual([["EU", 100, 304]]);
  });

  it("follows the leader of the label to its pipe, and names none when a nearer pipe contradicts it", () => {
    const leader: Line = { points: [[293, 259], [307, 259], [330, 300]] };
    expect(read([pipe(DRAIN, 300), leader], [text("Ø100", 300, 257)])).toEqual([["EU", 100, 300]]);
    expect(read([pipe(DRAIN, 300), pipe(COLD, 264), leader], [text("Ø100", 300, 257)])).toEqual([["EF", null, 264], ["EU", null, 300]]);
  });

  it("goes past the head of a leader's arrow, straight ahead only", () => {
    const leader = (...tip: Point): Line => ({ points: [[293, 259], [307, 259], tip] });
    expect(read([pipe(DRAIN, 300), leader(328, 296)], [text("Ø100", 300, 257)])).toEqual([["EU", 100, 300]]);
    expect(read([pipe(DRAIN, 300), leader(328, 290)], [text("Ø100", 300, 257)])).toEqual([["EU", null, 300]]);
    expect(read([pipe(DRAIN, 300), { points: [[293, 259], [307, 259], [328, 285], [340, 296], [350, 296]] }], [text("Ø100", 300, 257)])).toEqual([["EU", null, 300]]);
  });

  it("gives no size to the pipe a slanted riser label leaves from: it is not written along it", () => {
    const slanted: VectorText = { ...text("Ø100", 320, 280), angle: -Math.PI / 4 };
    expect(read([pipe(DRAIN, 300)], [slanted])).toEqual([["EU", null, 300]]);
  });

  it("keeps the size of the complete label printed at the same place", () => {
    expect(read([pipe(DRAIN, 300)], [text("EU Ø125", 300, 297), text("Ø100", 302, 309)])).toEqual([["EU", 125, 300]]);
    expect(read([pipe(DRAIN, 300)], [text("EU PVC Ø100", 200, 297), text("Ø100", 500, 297)])).toEqual([["EU", 100, 300]]);
  });

  it("reads two sizes one above the other between two pipes as the size of each", () => {
    expect(read([pipe(COLD, 291), pipe(HEAT, 309)], [text("DN 20", 300, 299, PEN[COLD]), text("DN 32", 300, 307, PEN[HEAT])]))
      .toEqual([["EF", 20, 291], ["HW", 32, 309]]);
  });
});

describe("a size written beside a hole in a wall", () => {
  const wall = [346, 354].map((x): Line => ({ layer: WALL, points: [[x, 200], [x, 420]] }));
  const round = (x: number, y: number, radius: number, layer = WALL): Line => ({ layer, closed: true, points: Array.from({ length: 25 }, (_, k): Point => [x + radius * Math.cos((k * Math.PI) / 12), y + radius * Math.sin((k * Math.PI) / 12)]) });
  /** The radius of a hole, in points. */
  const radius = (mm: number, denominator = 50) => (mm * 72) / 25.4 / denominator / 2;
  const sizes = (lines: readonly Line[], texts: readonly VectorText[], denominator?: number) => read(lines, texts, denominator).map(([, dn]) => dn);

  it("does not cut a pipe whose complete labels agree on both sides, whatever the hole looks like", () => {
    const square: Line = { layer: WALL, closed: true, points: [[346, 294], [354, 294], [354, 306], [346, 306], [346, 294]] };
    expect(sizes([pipe(DRAIN, 300), ...wall, square], [text("EU Ø100", 200, 297), text("EU Ø100", 520, 297), text("Ø125", 368, 297)])).toEqual([100]);
  });

  it("does not take over from the one complete label of a pipe no joint divides, dashed or not", () => {
    const labels = [text("EU Ø100", 200, 297), text("Ø125", 368, 297)], dashes = Array.from({ length: 25 }, (_, k) => pipe(DRAIN, 300, 100 + 20 * k, 114 + 20 * k));
    expect(sizes([pipe(DRAIN, 300), ...wall], labels)).toEqual([100]);
    expect(sizes([...dashes, ...wall], labels)).toEqual([100]);
  });

  it.each([[50, 125], [100, 200]])("names no pipe by a hole drawn at its size on it, at 1/%i", (denominator, size) => {
    const drawn = [pipe(DRAIN, 300), ...wall, round(350, 300, radius(size, denominator))];
    expect(sizes(drawn, [text(`Ø${size}`, 372, 297)], denominator)).toEqual([null]);
    // A pipe the page sizes elsewhere keeps its size: Ø100, printed alone too.
    expect(sizes(drawn, [text("Ø100", 200, 297), text(`Ø${size}`, 372, 297)], denominator)).toEqual([100]);
  });

  it("is not told by the triangle of an arrow as large as the size, over a line across the pipe", () => {
    const side = radius(125) * 2, arrow: Line = { closed: true, points: [[350 - side / 2, 300 - side / 2], [350 + side / 2, 300], [350 - side / 2, 300 + side / 2], [350 - side / 2, 300 - side / 2]] };
    expect(sizes([pipe(DRAIN, 300), ...wall, arrow], [text("Ø125", 372, 297)])).toEqual([125]);
  });

  it("is told from a real change of size, at a joint or at the end of a stroke, and from the riser of the pipe", () => {
    const branch: Line = { layer: DRAIN, points: [[350, 300], [350, 150]] };
    expect(read([pipe(DRAIN, 300), branch], [text("EU Ø100", 200, 297), text("Ø125", 480, 297)]).filter(([, , y]) => y === 300).map(([, dn]) => dn).sort()).toEqual([100, 125]);
    expect(sizes([pipe(DRAIN, 300, 100, 350), pipe(DRAIN, 300, 350, 600)], [text("EU Ø100", 200, 297), text("Ø80", 480, 297)]).sort()).toEqual([100, 80]);
    expect(sizes([pipe(DRAIN, 300), round(100, 300, radius(100), DRAIN), { layer: WALL, points: [[92, 200], [92, 420]] }], [text("Ø100", 122, 297)])).toEqual([100]);
  });
});

describe("a size written in the pen of its pipe", () => {
  const RED = PEN[HEAT], BLUE = PEN[COLD], GREEN = PEN[DUCT];
  it("goes to the pipe of its colour, not to a nearer one", () => {
    expect(read([pipe(HEAT, 300), pipe(COLD, 308)], [text("DN 25", 200, 298, RED), text("DN 20", 400, 299, BLUE), text("DN 20", 500, 316, BLUE), text("DN 20", 300, 316, BLUE)]))
      .toEqual([["HW", 25, 300], ["EF", 20, 308]]);
  });

  it("is the duct's when it is written in the duct's green, even right along a pipe", () => {
    expect(read([pipe(HEAT, 300), pipe(DUCT, 290)], [text("DN 25", 200, 298, RED), text("Ø 63", 400, 298, GREEN), text("Ø 63", 500, 288, GREEN), text("Ø 63", 300, 288, GREEN)]))
      .toEqual([["HW", 25, 300]]);
  });

  it("follows a leader drawn in the same pen to a pipe across it", () => {
    const riser: Line = { layer: HEAT, points: [[370, 200], [370, 450]] }, leader: Line = { layer: HEAT, points: [[312, 295], [330, 295], [370, 320]] };
    expect(read([pipe(HEAT, 280, 100, 330), riser, leader], [text("DN 32", 302, 298, RED), text("DN 20", 150, 278, RED)]).filter(([, , y]) => y === 200 || y === 280))
      .toEqual([["HW", 32, 200], ["HW", 20, 280]]);
  });

  it("is no other pipe's for the end of a line of its colour caught along that pipe", () => {
    const VIOLET = "#a010d0", other: Line = { ...pipe(HEAT, 300), color: VIOLET };
    const labels = [text("DN 15", 407, 298, RED), text("DN 25", 200, 497, RED), text("DN 25", 500, 497, RED)];
    expect(read([other, pipe(HEAT, 301, 400, 413), pipe(HEAT, 500)], labels).filter(([, , y]) => Number(y) < 400).every(([, dn]) => dn === null)).toBe(true);
  });

  it("is placed by the drawing alone where the page writes every size in one colour", () => {
    const NOTES = "#dd6e6e";
    expect(read([pipe(DRAIN, 300), pipe(COLD, 400)], [text("Ø100", 200, 297, NOTES), text("DN 20", 400, 397, NOTES)])).toEqual([["EU", 100, 300], ["EF", 20, 400]]);
  });
});

describe("a size and the width its pipe is drawn at", () => {
  const outline = (y: number): Line => ({ layer: DRAIN, closed: true, filled: true, points: [[100, y - 2], [600, y - 2], [600, y + 2], [100, y + 2], [100, y - 2]] });
  const edges = (layer: string, y: number, mm: number, x0 = 100, x1 = 600) => [-1, 1].map((side) => pipe(layer, y + (side * mm * 72) / 25.4 / 50 / 2, x0, x1));
  it("minds no edge drawn in another pen on both sides of the pipe's axis", () => {
    const [near, far] = edges(NOTE, 300, 110).map((edge) => ({ ...edge, color: "#0000ff" }));
    expect(read([pipe(DRAIN, 300), near, far], [text("PVC Ø110", 300, 295)])).toEqual([["EU", 110, 300]]);
    expect(read([pipe(DRAIN, 300), near], [text("PVC Ø110", 300, 295)])).toEqual([["EU", null, 300]]);
  });

  it("gives the size to both edges of a pipe drawn at its true width", () => {
    const runs = read(edges(DRAIN, 300, 160), [text("Ø160", 300, 293)]);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every(([network, dn]) => network === "EU" && dn === 160)).toBe(true);
  });

  it("refuses another size than the drawn one, once the page is seen to draw its pipes so", () => {
    const labels = (last: string) => [text("Ø140", 300, 195), text("Ø140", 300, 295), text("Ø140", 300, 395), text(last, 300, 495)];
    expect(read([200, 300, 400, 500].map(outline), labels("Ø40"), 100).map(([, dn]) => dn)).toEqual([140, 140, 140, null]);
    // Lines 4 pt apart are no width where the labels of the page say another one than theirs.
    expect(read([200, 300, 400, 500].map(outline), labels("Ø40"), 20).map(([, dn]) => dn)).toEqual([140, 140, 140, 40]);
  });

  it("minds no slope's arrow drawn along the pipe in its pen", () => {
    const arrow = (y: number): Line => ({ layer: DRAIN, points: [[285, y], [330, y]] });
    const labels = [text("Ø140", 300, 195), text("Ø140", 300, 295), text("Ø140", 300, 395), text("Ø140", 305, 495)];
    expect(read([...[200, 300, 400].map(outline), outline(500), arrow(504)], labels, 100).filter(([, , y]) => Number(y) >= 490).map(([, dn]) => dn)).not.toContain(null);
  });
});
