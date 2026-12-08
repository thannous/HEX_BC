import { describe, expect, it } from "vitest";

import { CONFIDENCE_DOUBT_LABELS } from "@/lib/takeoff/confidence-doubts";
import { lineConfidence } from "@/lib/takeoff/quantity-review-policy";
import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { distanceToSegment, pointsToMetres, type Point } from "@/lib/takeoff/vectors/geometry";
import { vectorItemsWithDoubts } from "@/lib/takeoff/vectors/items";
import type { NetworkRun } from "@/lib/takeoff/vectors/measure";
import { vectorItemRecords } from "@/lib/takeoff/vectors/persistence";
import { readVectorPage, type VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import type { Run } from "@/lib/takeoff/vectors/run-bundling";
import { spreadSizes, type SizeSeed } from "@/lib/takeoff/vectors/size-spread";

// A DN at a tee (TI-788, measure.ts rule 21), written before the change. Ways the reading misled the estimator: a
// branch leaving a labelled main silently took the main's DN, read « propagated » as a straight continuation is, with
// no doubt and nothing in its evidence; the DN that reached a run first by number of joins won, so a branch's label
// ran out along the main as far as the main's own. Every page, label and length is fictional; lengths are read at
// 1/50, where 283.46 pt of sheet are 5 m on site.

const A3 = { width: 1190.55, height: 841.89 };
const CALIBRATION = { page: 1, denominator: 50, source: "test" } as const;
const BLUE = "#0000ff"; // EF in the legend
const ORANGE = "#ff8000"; // EU in the legend
const BROWN = "#804000"; // EV in the legend
const PURPLE = "#8000c0"; // EU/EV in the legend
const RED = "#ff0000"; // HW-S (supply) in the legend
const CYAN = "#00c0c0"; // HW-R (return) in the legend
const GREEN = "#00a000"; // HW in the legend
const LOCATION = { zone: null, level: null, source: null };

type Stroke = { color: string; points: readonly number[] };
type Part = { strokes?: readonly Stroke[]; texts?: readonly VectorText[] };

const line = (color: string, x0: number, y0: number, x1: number, y1: number): Stroke => ({ color, points: [x0, y0, x1, y1] });

/** A 6 pt label centred along x at cx, baseline at y: printed along a horizontal pipe 3 pt under it. */
function label(str: string, cx: number, y: number): VectorText {
  const width = Math.round(0.55 * 6 * str.length * 100) / 100;
  return { str, x: cx - width / 2, y, width, height: 6, angle: 0 };
}

function page(parts: readonly Part[]): VectorPageExtraction {
  const rows = [["EF", BLUE], ["EU", ORANGE], ["EV", BROWN], ["EU/EV", PURPLE], ["HW-S", RED], ["HW-R", CYAN], ["HW", GREEN]];
  const legend: Part[] = rows.map(([code, color], row) => {
    const width = Math.round(0.55 * 8 * code.length * 100) / 100;
    const text = { str: code, x: 40, y: 60 + 24 * row, width, height: 8, angle: 0 };
    return { texts: [text], strokes: [line(color, 50 + width, text.y - 4, 90 + width, text.y - 4)] };
  });
  const groups: VectorGroupKey[] = [];
  const paths: VectorPath[] = [];
  const coordinates: number[] = [];
  for (const stroke of [...legend, ...parts].flatMap((part) => part.strokes ?? [])) {
    let group = groups.findIndex((key) => key.color === stroke.color);
    if (group < 0) group = groups.push({ layer: null, color: stroke.color, width: 0.5, dash: null }) - 1;
    paths.push({ group, start: coordinates.length / 2, count: stroke.points.length / 2, closed: false });
    coordinates.push(...stroke.points);
  }
  return {
    page: 1, pages: 1, width: A3.width, height: A3.height, userUnit: 1, rotate: 0, layers: [],
    groups, texts: [...legend, ...parts].flatMap((part) => part.texts ?? []), paths, points: Float32Array.from(coordinates),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

const read = (parts: readonly Part[]) => readVectorPage(page(parts), { calibration: CALIBRATION, clock: () => 0 });

/** The run through a point, as the review would show it: its network, DN and how it got it. */
function runAt(reading: VectorPageReading, point: Point) {
  const run = (reading.networks?.runs ?? []).find((entry) => distanceToSegment(point, entry.segment) < 0.5);
  return run ? { network: run.network, dn: run.dn, attached: run.attached } : null;
}

/** The lines a network gives the estimator: designation, quantity, evidence, and why it is not at high confidence. */
function lines(reading: VectorPageReading) {
  return vectorItemRecords(reading, LOCATION).map(({ item, doubts }) => ({
    designation: item.designation, quantity: item.quantity, evidence: item.evidence,
    reasons: lineConfidence({ confidence: item.confidence, metadata: { vector: { kind: "network" }, confidence: { rule_version: 3, doubts } } }).reasons,
    doubts,
  }));
}

const metres = (points: number) => Math.round(pointsToMetres(points, 50) * 100) / 100;
const INHERITED = CONFIDENCE_DOUBT_LABELS.DN_INHERITED_AT_BRANCH;

describe("a DN at a tee (TI-788)", () => {
  // EF main from x 100 to the tee at x 400 labelled DN 32, then on 5° up to x 700 (its straight continuation, a run of
  // its own); there, a square elbow up to a run labelled DN 20. An unlabelled branch leaves the main at the tee.
  const MAIN_END = { x: 700, y: 300 - 300 * Math.tan((5 * Math.PI) / 180) };
  const ON_MAIN = { x: 550, y: (300 + MAIN_END.y) / 2 };
  const MAIN_RIGHT = Math.hypot(300, 300 - MAIN_END.y);
  function main(more: Stroke[], texts: VectorText[] = []) {
    return read([{
      strokes: [line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, MAIN_END.x, MAIN_END.y), ...more],
      texts: [label("EF - cuivre DN 32", 250, 297), ...texts],
    }]);
  }
  const tee = (branch: Stroke) => main([line(BLUE, MAIN_END.x, MAIN_END.y, 700, 120), line(BLUE, 700, 120, 1000, 120), branch],
    [label("EF - cuivre DN 20", 850, 117)]);

  it("goes straight on through a tee, and a branch at 90° inherits the DN of the pipe it leaves, apart and in doubt", () => {
    const reading = tee(line(BLUE, 400, 300, 400, 500));
    expect(runAt(reading, { x: 250, y: 300 })).toEqual({ network: "EF", dn: 32, attached: "label" });
    expect(runAt(reading, ON_MAIN)).toEqual({ network: "EF", dn: 32, attached: "propagated" });
    expect(runAt(reading, { x: 400, y: 450 })).toEqual({ network: "EF", dn: 32, attached: "inherited" });
    expect(runAt(reading, { x: 700, y: 200 })).toEqual({ network: "EF", dn: 20, attached: "propagated" });
    const dn32 = lines(reading).find((entry) => entry.designation === "EF cuivre DN 32")!;
    expect(dn32.quantity).toBeCloseTo(metres(300 + MAIN_RIGHT + 200), 2);
    expect(dn32.evidence).toContain(`Dont ${metres(200).toLocaleString("fr-FR", { minimumFractionDigits: 2 })} m de dérivations au diamètre de la conduite qu’elles quittent, à vérifier.`);
    expect(dn32.doubts).toContain("DN_INHERITED_AT_BRANCH");
    expect(dn32.reasons).toContain(INHERITED);
    const dn20 = lines(reading).find((entry) => entry.designation === "EF cuivre DN 20")!;
    expect(dn20.quantity).toBeCloseTo(metres(MAIN_END.y - 120 + 300), 2);
    expect(dn20.evidence).not.toContain("dérivations");
    expect(dn20.doubts).not.toContain("DN_INHERITED_AT_BRANCH");
  });

  it("lets a branch at 45° inherit too, and a branch within 30° of the main go on as its continuation", () => {
    const wye = tee(line(BLUE, 400, 300, 541.42, 441.42));
    expect(runAt(wye, { x: 470, y: 370 })).toEqual({ network: "EF", dn: 32, attached: "inherited" });
    const shallow = tee(line(BLUE, 400, 300, 588, 368.4)); // 20° off the main
    expect(runAt(shallow, { x: 494, y: 334.2 })).toEqual({ network: "EF", dn: 32, attached: "propagated" });
  });

  it("gives a wye between two labels the DN of the nearer one by drawn length, the way it turns counting for nothing", () => {
    // DN 40 on the main from x 100 to 250, then 5° up to the tee; DN 25 on the main right of the tee; the wye leaves the
    // tee forward at 45°. DN 25 is nearer the wye by the length of the bent stretch, whichever way the wye turns.
    const tee = { x: 400, y: 300 - 150 * Math.tan((5 * Math.PI) / 180) };
    const reading = read([{
      strokes: [line(BLUE, 100, 300, 250, 300), line(BLUE, 250, 300, tee.x, tee.y), line(BLUE, tee.x, tee.y, 700, tee.y),
        line(BLUE, tee.x, tee.y, tee.x + 141.42, tee.y + 141.42)],
      texts: [label("EF - cuivre DN 40", 175, 297), label("EF - cuivre DN 25", 550, tee.y - 3)],
    }]);
    expect(runAt(reading, { x: tee.x + 70, y: tee.y + 70 })).toEqual({ network: "EF", dn: 25, attached: "inherited" });
    expect(runAt(reading, { x: 175, y: 300 })).toEqual({ network: "EF", dn: 40, attached: "label" });
    expect(runAt(reading, { x: 550, y: tee.y })).toEqual({ network: "EF", dn: 25, attached: "label" });
    expect(lines(reading).find((entry) => entry.designation === "EF cuivre DN 25")?.doubts).toContain("DN_INHERITED_AT_BRANCH");
  });

  it("keeps a branch's own DN on the branch, and never turns it onto the main", () => {
    // The branch is labelled DN 20 next to the tee, nearer the main's continuation in joins than DN 32 is; it turns at
    // its foot into an unlabelled run.
    const reading = main([line(BLUE, 400, 300, 400, 500), line(BLUE, 400, 500, 700, 500)],
      [{ ...label("EF - cuivre DN 20", 0, 0), x: 397, y: 380, angle: -Math.PI / 2 }]);
    expect(runAt(reading, { x: 400, y: 400 })).toEqual({ network: "EF", dn: 20, attached: "label" });
    expect(runAt(reading, ON_MAIN)).toEqual({ network: "EF", dn: 32, attached: "propagated" });
    expect(runAt(reading, { x: 550, y: 500 })).toEqual({ network: "EF", dn: 20, attached: "propagated" });
    expect(lines(reading).every((entry) => !entry.doubts.includes("DN_INHERITED_AT_BRANCH"))).toBe(true);
  });

  it("keeps a branch « propagated » on a network that prints a single DN: there is no other size it could take", () => {
    const reading = main([line(BLUE, 400, 300, 400, 500)]);
    expect(runAt(reading, { x: 400, y: 450 })).toEqual({ network: "EF", dn: 32, attached: "propagated" });
    const [only] = lines(reading);
    expect(only).toMatchObject({ designation: "EF cuivre DN 32", quantity: metres(300 + MAIN_RIGHT + 200), reasons: [] });
    expect(only.evidence).not.toContain("dérivations");
  });

  it("still stops a DN at a visible change of bore past a tee", () => {
    // EU drawn as a band (outlines and centre line): 2 pt wide to x 220, 4 pt beyond; a branch leaves at x 180.
    const reading = read([{
      strokes: [
        line(ORANGE, 120, 299, 220, 299), line(ORANGE, 120, 301, 220, 301), line(ORANGE, 220, 298, 370, 298), line(ORANGE, 220, 302, 370, 302),
        line(ORANGE, 120, 300, 370, 300), line(ORANGE, 180, 301, 180, 450),
      ],
      texts: [label("EU - PVC DN 32", 150, 296)],
    }]);
    expect(runAt(reading, { x: 300, y: 300 })).toEqual({ network: "EU", dn: null, attached: null });
    expect(runAt(reading, { x: 180, y: 400 })).toMatchObject({ network: "EU", dn: 32 });
  });

  // The bores a size meets on a profiled axis are recorded at each step of the spread by the offers that win their run
  // (rule 21), no longer per wave of joins (rule 20 and before): two paths from one label reaching the two bores of a
  // reducer in as many joins named neither bore, and one more stroke on a path named the bore of the other. A tee
  // touching both bores still names neither.
  it("gives a reducer's bore reached first by drawn length the DN of the label, whatever the number of joins of each path", () => {
    // EU band 2 pt wide from x 120 to 220, 4 pt wide to x 370. DN 32 on a run above it; from its left end a pipe drops
    // to the narrow bore (199 pt), from its right end a shorter one to the wide bore (118 pt), drawn in one or two strokes.
    const band = [
      line(ORANGE, 120, 299, 220, 299), line(ORANGE, 120, 301, 220, 301), line(ORANGE, 220, 298, 370, 298), line(ORANGE, 220, 302, 370, 302),
      line(ORANGE, 120, 300, 370, 300),
    ];
    const above = line(ORANGE, 150, 100, 350, 180);
    const toNarrow = line(ORANGE, 150, 100, 150, 299);
    // Rules 20 and before named neither bore with the one-stroke drawing, and the narrow one (fewer joins) with the two-stroke one.
    for (const toWide of [[line(ORANGE, 350, 180, 350, 298)], [line(ORANGE, 350, 180, 345, 240), line(ORANGE, 345, 240, 350, 298)]]) {
      const reading = read([{ strokes: [...band, above, toNarrow, ...toWide], texts: [{ ...label("EU - PVC DN 32", 250, 0), y: 137, angle: Math.atan2(80, 200) }] }]);
      expect(runAt(reading, { x: 250, y: 140 })).toMatchObject({ network: "EU", dn: 32, attached: "label" });
      expect(runAt(reading, { x: 300, y: 300 })).toEqual({ network: "EU", dn: 32, attached: "propagated" });
      expect(runAt(reading, { x: 170, y: 300 })).toEqual({ network: "EU", dn: null, attached: null });
    }
  });

  it("counts only the pipes of a network the DN may join at a node another network shares", () => {
    // EF turns at (400, 300) by a square elbow; EU passes through the same point; EF DN 20 is further along.
    const reading = read([{
      strokes: [
        line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, 400, 150), line(BLUE, 400, 150, 550, 150), line(BLUE, 550, 150, 800, 150),
        line(ORANGE, 400, 300, 700, 300), line(ORANGE, 400, 300, 400, 500),
      ],
      texts: [label("EF - cuivre DN 32", 250, 297), label("EF - cuivre DN 20", 675, 147), label("EU - PVC DN 100", 550, 297)],
    }]);
    // Nearer DN 32 than DN 20 by drawn length, and no tee: EU's pipes at the node are not EF's.
    expect(runAt(reading, { x: 400, y: 220 })).toEqual({ network: "EF", dn: 32, attached: "propagated" });
    expect(runAt(reading, { x: 400, y: 450 })).toEqual({ network: "EU", dn: 100, attached: "propagated" });
    expect(runAt(reading, { x: 550, y: 300 })).toEqual({ network: "EU", dn: 100, attached: "label" });
  });
});

// Review of the spread (TI-788, each case written before its fix). Ways it misled the estimator: a leg overshooting
// its corner by a few points made the corner a tee, so the next leg took a far label's DN; a size a bore did not take
// was still recorded as that bore's, so the reading depended on the length of an unrelated pipe; a label's position on
// its run was ignored, and the stroke order settled the commonest competition; a network printing two diameters on
// separate pieces was read as one printing a single diameter, so its branches raised no doubt; a long chain overflowed.
describe("review of the spread (TI-788)", () => {
  /** The lines as the estimator reads them: designation and quantity. */
  const quantities = (reading: VectorPageReading) => Object.fromEntries(lines(reading).map(({ designation, quantity }) => [designation, quantity]));
  // The main of the first cases: labelled DN 32 to the tee at x 400, then on 5° up to x 700.
  const MAIN_END = { x: 700, y: 300 - 300 * Math.tan((5 * Math.PI) / 180) };
  const ON_MAIN = { x: 550, y: (300 + MAIN_END.y) / 2 };
  const main = (more: Stroke[]) => read([{ strokes: [line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, MAIN_END.x, MAIN_END.y), ...more],
    texts: [label("EF - cuivre DN 32", 250, 297)] }]);
  /** A second EF piece elsewhere, labelled DN 20: the page then prints two diameters of EF. */
  const elsewhere = { strokes: [line(BLUE, 100, 700, 700, 700)], texts: [label("EF - cuivre DN 20", 400, 697)] };

  it("reads an elbow whose first leg overshoots its corner by 4 pt as an elbow", () => {
    // DN 32 on the first leg, DN 20 three legs further: the second leg is the first label's, overshoot or not.
    const elbow = (over: number) => read([{
      strokes: [line(BLUE, 100, 300, 400 + over, 300), line(BLUE, 400, 300, 400, 500), line(BLUE, 400, 500, 700, 500),
        line(BLUE, 700, 500, 700, 650), line(BLUE, 700, 650, 900, 650)],
      texts: [label("EF - cuivre DN 32", 250, 297), label("EF - cuivre DN 20", 800, 647)],
    }]);
    expect(quantities(elbow(0))).toEqual({ "EF cuivre DN 32": metres(300 + 200), "EF cuivre DN 20": metres(300 + 150 + 200) });
    expect(quantities(elbow(4))).toEqual({ "EF cuivre DN 32": metres(304 + 200), "EF cuivre DN 20": metres(300 + 150 + 200) });
  });

  it("reads the same bores of a reducer whatever the length of a pipe that reaches one of them second", () => {
    // EU band 2 pt wide to x 220, 4 pt wide beyond. DN 40 drops to the narrow bore; DN 32 drops to it too (second, by a
    // drop of 50 or 150 pt) and reaches the wide bore round the other way.
    const band = [
      line(ORANGE, 120, 299, 220, 299), line(ORANGE, 120, 301, 220, 301), line(ORANGE, 220, 298, 370, 298), line(ORANGE, 220, 302, 370, 302),
      line(ORANGE, 120, 300, 370, 300),
    ];
    const bores = (top: number) => {
      const reading = read([{
        strokes: [...band, line(ORANGE, 150, 200, 150, 299), line(ORANGE, 190, top, 330, top), line(ORANGE, 190, top, 190, 299),
          line(ORANGE, 330, top, 360, top - 99), line(ORANGE, 360, top - 99, 360, 298)],
        texts: [{ ...label("EU - PVC DN 40", 0, 0), x: 147, y: 275, angle: -Math.PI / 2 }, label("EU - PVC DN 32", 260, top - 3)],
      }]);
      return [runAt(reading, { x: 170, y: 300 })?.dn, runAt(reading, { x: 300, y: 300 })?.dn];
    };
    expect(bores(249)).toEqual([40, 32]);
    expect(bores(149)).toEqual([40, 32]);
  });

  it("starts a size at its label's station on the run, whatever the stroke order", () => {
    // An unlabelled leg between two runs: the label printed nearer the leg gives it its DN.
    const strokes = [line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, 400, 420), line(BLUE, 400, 420, 700, 420)];
    const leg = (texts: VectorText[], order: Stroke[]) => runAt(read([{ strokes: order, texts }]), { x: 400, y: 360 })?.dn;
    const nearTwenty = [label("EF - cuivre DN 32", 130, 297), label("EF - cuivre DN 20", 430, 417)];
    const nearThirtyTwo = [label("EF - cuivre DN 32", 370, 297), label("EF - cuivre DN 20", 670, 417)];
    for (const order of [strokes, [...strokes].reverse(), [strokes[2], strokes[0], strokes[1]]]) {
      expect(leg(nearTwenty, order)).toBe(20);
      expect(leg([...nearTwenty].reverse(), order)).toBe(20);
      expect(leg(nearThirtyTwo, order)).toBe(32);
    }
  });

  it("reads a loop with tees the same way whatever the order and direction of its strokes", () => {
    const strokes: Stroke[] = [
      line(BLUE, 200, 200, 500, 200), line(BLUE, 500, 200, 800, 200), line(BLUE, 800, 200, 800, 500), line(BLUE, 800, 500, 500, 500),
      line(BLUE, 500, 500, 200, 500), line(BLUE, 200, 500, 200, 200), line(BLUE, 500, 200, 500, 120), line(BLUE, 500, 500, 500, 600),
      line(BLUE, 200, 350, 120, 350), line(BLUE, 800, 350, 900, 350),
    ];
    const texts = [label("EF - cuivre DN 32", 350, 197), label("EF - cuivre DN 20", 650, 497)];
    const reverse = (stroke: Stroke): Stroke => ({ ...stroke, points: [stroke.points[2], stroke.points[3], stroke.points[0], stroke.points[1]] });
    const reference = quantities(read([{ strokes, texts }]));
    expect(Object.keys(reference).sort()).toEqual(["EF cuivre DN 20", "EF cuivre DN 32"]);
    for (const variant of [[...strokes].reverse(), strokes.map(reverse), [...strokes.slice(5), ...strokes.slice(0, 5)].map((s, i) => (i % 2 ? reverse(s) : s))]) {
      expect(quantities(read([{ strokes: variant, texts: [...texts].reverse() }]))).toEqual(reference);
    }
  });

  it("doubts a branch on a network the page prints two diameters of, even on separate pieces", () => {
    const branch = [line(BLUE, 400, 300, 400, 500)];
    const alone = main(branch);
    expect(lines(alone).find((entry) => entry.designation === "EF cuivre DN 32")?.doubts).not.toContain("DN_INHERITED_AT_BRANCH");
    const withOther = read([{ strokes: [line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, MAIN_END.x, MAIN_END.y), ...branch, ...elsewhere.strokes],
      texts: [label("EF - cuivre DN 32", 250, 297), ...elsewhere.texts] }]);
    expect(lines(withOther).find((entry) => entry.designation === "EF cuivre DN 32")?.doubts).toContain("DN_INHERITED_AT_BRANCH");
  });

  it("goes straight on across a cross, its two side arms inherited", () => {
    const reading = read([{
      strokes: [line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, MAIN_END.x, MAIN_END.y), line(BLUE, 400, 300, 400, 500),
        line(BLUE, 400, 300, 400, 100), ...elsewhere.strokes],
      texts: [label("EF - cuivre DN 32", 250, 297), ...elsewhere.texts],
    }]);
    expect(runAt(reading, ON_MAIN)).toEqual({ network: "EF", dn: 32, attached: "propagated" });
    expect(runAt(reading, { x: 400, y: 450 })).toEqual({ network: "EF", dn: 32, attached: "inherited" });
    expect(runAt(reading, { x: 400, y: 150 })).toEqual({ network: "EF", dn: 32, attached: "inherited" });
  });

  it("reads an elbow with a short piece of its network at its corner as an elbow", () => {
    // A 4 pt tick at the corner (a symbol's stroke): no direction of its own.
    const reading = read([{
      strokes: [line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, 400, 500), line(BLUE, 400, 300, 403, 303), ...elsewhere.strokes],
      texts: [label("EF - cuivre DN 32", 250, 297), ...elsewhere.texts],
    }]);
    expect(runAt(reading, { x: 400, y: 450 })).toEqual({ network: "EF", dn: 32, attached: "propagated" });
  });

  it("merges two pipe directions within 10° at a join, not beyond", () => {
    // The second leg leaves the corner as two runs 8° (one direction: an elbow) or 15° apart (a tee).
    const fork = (degrees: number) => {
      const r = (degrees * Math.PI) / 180;
      return read([{
        strokes: [line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, 400, 500), line(BLUE, 400, 300, 400 + 200 * Math.sin(r), 300 + 200 * Math.cos(r)),
          ...elsewhere.strokes],
        texts: [label("EF - cuivre DN 32", 250, 297), ...elsewhere.texts],
      }]);
    };
    expect(runAt(fork(8), { x: 400, y: 450 })?.attached).toBe("propagated");
    expect(runAt(fork(15), { x: 400, y: 450 })?.attached).toBe("inherited");
  });

  it("spreads a size along a chain of 12,000 runs", () => {
    const count = 12_000;
    const result = Array.from({ length: count }, (_, i): NetworkRun => ({ network: "EF", candidates: [], width_pt: 0,
      segment: { x0: 10 * i, y0: (i % 2) * 2, x1: 10 * (i + 1), y1: ((i + 1) % 2) * 2 }, length_pt: Math.hypot(10, 2),
      dn: null, notation: null, material: null, insulated: false, label: null, attached: null }));
    const neighbours = result.map((_, i) => [i - 1, i + 1].filter((j) => j >= 0 && j < count));
    const seeds = [[0, 32], [count - 1, 20]].map(([id, dn]): SizeSeed => {
      Object.assign(result[id], { dn, attached: "label" });
      return { id, carried: { network: "EF", dn, notation: "DN", material: "cuivre", insulated: false, label: `DN ${dn}`, sizeKey: `${dn}` } };
    });
    spreadSizes({ result, runs: result.map(() => ({}) as Run), neighbours, seeds, join: 3 });
    expect(result.filter((run) => run.dn === 32)).toHaveLength(count / 2);
    expect(result.filter((run) => run.dn === 20)).toHaveLength(count / 2);
  });

  it("says, in the evidence of a length and of its insulation, how much of them is inherited, and doubts it only over 10 %", () => {
    const calo = (branch: number) => read([{
      strokes: [line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, MAIN_END.x, MAIN_END.y), line(BLUE, 400, 300, 400, 300 + branch), ...elsewhere.strokes],
      texts: [label("EF - cuivre DN 32 + calo", 250, 297), ...elsewhere.texts],
    }]);
    const sentence = (points: number) => `Dont ${metres(points).toLocaleString("fr-FR", { minimumFractionDigits: 2 })} m de dérivations`;
    // 200 pt of 801 inherited: the length, its total and its insulation say so, and the doubt is raised.
    const long = calo(200);
    const total = long.networks?.totals.find((entry) => entry.dn === 32);
    expect(total).toMatchObject({ inherited_pt: 200, inherited_m: expect.closeTo(pointsToMetres(200, 50), 3) });
    const { items, doubts } = vectorItemsWithDoubts(long, "plan-fictif.pdf");
    const pipe = items.findIndex((item) => item.designation === "EF cuivre DN 32");
    const insulation = items.findIndex((item) => item.designation === "EF calorifuge DN 32");
    expect(items[pipe].evidence).toContain(sentence(200));
    expect(items[insulation].evidence).toContain(sentence(200));
    expect(doubts[pipe]).toContain("DN_INHERITED_AT_BRANCH");
    expect(lines(long).filter((entry) => entry.evidence?.includes(sentence(200)))).toHaveLength(2);
    // 60 pt of 661, under 10 %: the sentence stays, no doubt, the line keeps its high confidence.
    const short = calo(60);
    const kept = vectorItemsWithDoubts(short, "plan-fictif.pdf");
    const shortPipe = kept.items.findIndex((item) => item.designation === "EF cuivre DN 32");
    expect(kept.items[shortPipe]).toMatchObject({ confidence: 0.9, evidence: expect.stringContaining(sentence(60)) });
    expect(kept.doubts[shortPipe]).not.toContain("DN_INHERITED_AT_BRANCH");
  });
});

// Known limits of the tee rule, pinned as read today so that a later change is seen (docs/metier/lecture-vectorielle.md):
// a branch that leaves its main by a curve drawn as short chords, a wye closer than 30° to its main, and one closer than
// 10° (its direction merged with the main's) pass the main's DN on as a continuation, with no doubt.
describe("known limits of the tee rule (TI-788)", () => {
  const elsewhere = { strokes: [line(BLUE, 100, 700, 700, 700)], texts: [label("EF - cuivre DN 20", 400, 697)] };
  const main = (more: Stroke[]) => read([{ strokes: [line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, 700, 300 - 300 * Math.tan(Math.PI / 36)),
    ...more, ...elsewhere.strokes], texts: [label("EF - cuivre DN 32", 250, 297), ...elsewhere.texts] }]);

  it("passes the main's DN as a continuation into a branch swept off it by 5 pt chords", () => {
    const chords: Stroke[] = [];
    let at = { x: 400, y: 300 };
    for (const degrees of [15, 30, 45, 60, 75]) {
      const next = { x: at.x + 5 * Math.cos((degrees * Math.PI) / 180), y: at.y + 5 * Math.sin((degrees * Math.PI) / 180) };
      chords.push(line(BLUE, at.x, at.y, next.x, next.y));
      at = next;
    }
    const reading = main([...chords, line(BLUE, at.x, at.y, at.x, at.y + 200)]);
    expect(runAt(reading, { x: at.x, y: at.y + 100 })).toEqual({ network: "EF", dn: 32, attached: "propagated" });
  });

  it("passes the main's DN as a continuation into a wye 20° off it", () => {
    const reading = main([line(BLUE, 400, 300, 400 + 200 * Math.cos(Math.PI / 9), 300 + 200 * Math.sin(Math.PI / 9))]);
    expect(runAt(reading, { x: 400 + 100 * Math.cos(Math.PI / 9), y: 300 + 100 * Math.sin(Math.PI / 9) })).toEqual({ network: "EF", dn: 32, attached: "propagated" });
  });

  it("reads a tee 5 pt before a bend drawn in 5 pt chords as an elbow: the branch's DN goes onto the main", () => {
    // The main turns down through six 15° chords at x 400, labelled DN 32 past the bend; a branch labelled DN 16 leaves
    // the main upwards at x 395.
    const chords: Stroke[] = [];
    let at = { x: 400, y: 300 };
    for (let step = 1; step <= 6; step += 1) {
      const angle = ((15 * step - 7.5) * Math.PI) / 180;
      const next = { x: at.x + 5 * Math.cos(angle), y: at.y + 5 * Math.sin(angle) };
      chords.push(line(BLUE, at.x, at.y, next.x, next.y));
      at = next;
    }
    const vertical = (str: string, x: number, y: number) => ({ ...label(str, 0, 0), x: x - 3, y, angle: -Math.PI / 2 });
    const reading = read([{ strokes: [line(BLUE, 100, 300, 400, 300), ...chords, line(BLUE, at.x, at.y, at.x, at.y + 300), line(BLUE, 395, 300, 395, 100)],
      texts: [vertical("EF - cuivre DN 16", 395, 250), vertical("EF - cuivre DN 32", at.x, at.y + 200)] }]);
    expect(runAt(reading, { x: 250, y: 300 })).toEqual({ network: "EF", dn: 16, attached: "propagated" });
    expect(lines(reading).find((entry) => entry.designation === "EF cuivre DN 16")?.doubts).toEqual([]);
  });

  it("reads a wye 8° off the main's continuation as no tee at all", () => {
    // The continuation rises 5°; the wye drops 3°: 8° apart, one pipe direction.
    const reading = main([line(BLUE, 400, 300, 700, 300 + 300 * Math.tan(Math.PI / 60))]);
    expect(runAt(reading, { x: 550, y: 300 + 150 * Math.tan(Math.PI / 60) })).toEqual({ network: "EF", dn: 32, attached: "propagated" });
  });
});

// Second review of the spread (TI-788, each case written before its fix). Ways it misled the estimator: a branch whose
// foot lies a few points before the end of a run that another pipe continues (past an elbow, a kink, a label cut, a
// reducer) was read at an elbow, so the branch's DN ran onto the main, or the branch took the main's DN with no doubt;
// a network counted the diameters of a sibling it never exchanges a size with; two held labels differing only by
// « + calo » lost their material.
describe("second review of the spread (TI-788)", () => {
  const quantities = (reading: VectorPageReading) => Object.fromEntries(lines(reading).map(({ designation, quantity }) => [designation, quantity]));
  const elsewhere = { strokes: [line(BLUE, 100, 700, 400, 700)], texts: [label("EF - cuivre DN 20", 250, 697)] };
  const inheritedOn = (reading: VectorPageReading, designation: string) => lines(reading).find((entry) => entry.designation === designation);
  const sentence = (points: number) => `Dont ${metres(points).toLocaleString("fr-FR", { minimumFractionDigits: 2 })} m de dérivations`;

  it("keeps a labelled branch's DN on the branch when its foot lies 5 pt before a kink of the main", () => {
    // The main: DN 32 printed past a 4° kink at x 400; the branch at x 395 (and 360) labelled DN 16.
    for (const x of [395, 360]) {
      const reading = read([{
        strokes: [line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, 700, 280), line(BLUE, x, 300, x, 520)],
        texts: [{ ...label("EF - cuivre DN 16", 0, 0), x: x - 3, y: 330, angle: -Math.PI / 2 }, label("EF - cuivre DN 32", 600, 284)],
      }]);
      expect(quantities(reading)).toEqual({ "EF cuivre DN 32": metres(300 + Math.hypot(300, 20)), "EF cuivre DN 16": metres(220) });
    }
  });

  it("reads a branch 5 pt from an elbow of the main as leaving the main at a tee", () => {
    const reading = read([{
      strokes: [line(BLUE, 300, 100, 300, 300), line(BLUE, 300, 300, 700, 300), line(BLUE, 305, 300, 305, 520), ...elsewhere.strokes],
      texts: [label("EF - cuivre DN 32", 600, 297), ...elsewhere.texts],
    }]);
    const dn32 = inheritedOn(reading, "EF cuivre DN 32");
    expect(dn32?.doubts).toContain("DN_INHERITED_AT_BRANCH");
    expect(dn32?.evidence).toContain(sentence(220));
  });

  it("gives a branch next to a label cut of the main the DN of the side it leaves, inherited", () => {
    // DN 32 and DN 25 cut the main at x 350; the branch leaves 2 or 5 pt before or after the cut.
    for (const [x, side] of [[348, "EF cuivre DN 32"], [345, "EF cuivre DN 32"], [352, "EF cuivre DN 25"], [355, "EF cuivre DN 25"]] as const) {
      const reading = read([{
        strokes: [line(BLUE, 100, 300, 600, 300), line(BLUE, x, 300, x, 520)],
        texts: [label("EF - cuivre DN 32", 200, 297), label("EF - cuivre DN 25", 500, 297)],
      }]);
      expect(inheritedOn(reading, side)?.evidence).toContain(sentence(220));
    }
  });

  it("gives the wide bore of a reducer the DN of the drop that lands on it, a few points past the reducer or further", () => {
    // EU band 2 pt wide to x 220, 4 pt wide to x 520; DN 40 drops to the narrow bore, DN 50 to the wide one at x 228 or 300.
    const band = [
      line(ORANGE, 120, 299, 220, 299), line(ORANGE, 120, 301, 220, 301), line(ORANGE, 220, 298, 520, 298), line(ORANGE, 220, 302, 520, 302),
      line(ORANGE, 120, 300, 520, 300),
    ];
    const vertical = (str: string, x: number, y: number) => ({ ...label(str, 0, 0), x: x - 3, y, angle: -Math.PI / 2 });
    for (const x of [228, 300]) {
      const reading = read([{
        strokes: [...band, line(ORANGE, 150, 150, 150, 299), line(ORANGE, x, 100, x, 298)],
        texts: [vertical("EU - PVC DN 40", 150, 250), vertical("EU - PVC DN 50", x, 250)],
      }]);
      expect(quantities(reading)).toEqual({ "EU PVC DN 50": metres(300 + 198), "EU PVC DN 40": metres(100 + 149) });
      // Each bore takes its DN from the drop it leaves at a tee: both lengths are inherited, and doubted.
      expect(lines(reading).every((entry) => entry.doubts.includes("DN_INHERITED_AT_BRANCH"))).toBe(true);
    }
  });

  it("counts a member's diameters with its parent's, a sibling's only where their parent is drawn", () => {
    // An EU tee labelled DN 40; an EV pipe labelled DN 100 elsewhere: an EV size never reaches EU, the branch stays sure.
    const tee = [line(ORANGE, 100, 300, 400, 300), line(ORANGE, 400, 300, 700, 300 - 300 * Math.tan((5 * Math.PI) / 180)), line(ORANGE, 400, 300, 400, 500)];
    const withSibling = read([{ strokes: [...tee, line(BROWN, 100, 650, 700, 650)], texts: [label("EU - PVC DN 40", 250, 297), label("EV - PVC DN 100", 400, 647)] }]);
    expect(inheritedOn(withSibling, "EU PVC DN 40")?.doubts).not.toContain("DN_INHERITED_AT_BRANCH");
    // EF printing one diameter is not concerned by EU printing two.
    const ef = read([{ strokes: [line(BLUE, 100, 300, 400, 300), line(BLUE, 400, 300, 700, 300 - 300 * Math.tan((5 * Math.PI) / 180)), line(BLUE, 400, 300, 400, 500),
      line(ORANGE, 100, 650, 400, 650), line(ORANGE, 100, 700, 400, 700)],
    texts: [label("EF - cuivre DN 32", 250, 297), label("EU - PVC DN 40", 250, 647), label("EU - PVC DN 100", 250, 697)] }]);
    expect(inheritedOn(ef, "EF cuivre DN 32")?.doubts).not.toContain("DN_INHERITED_AT_BRANCH");
    // With an EU/EV run drawn, EU and EV sizes meet through it: the EU branch is doubted.
    const withParent = read([{ strokes: [...tee, line(BROWN, 100, 650, 700, 650), line(PURPLE, 100, 750, 700, 750)],
      texts: [label("EU - PVC DN 40", 250, 297), label("EV - PVC DN 100", 400, 647)] }]);
    expect(inheritedOn(withParent, "EU PVC DN 40")?.doubts).toContain("DN_INHERITED_AT_BRANCH");
  });

  it("counts a supply's diameters with its return's: an unlabelled supply branch beside a labelled return branch is doubted", () => {
    // HW-S labelled DN 32 on its main, its branch unlabelled; HW-R beside it labelled DN 32 on its main, DN 20 on its branch.
    const reading = read([{
      strokes: [line(RED, 100, 300, 700, 300), line(RED, 400, 300, 400, 520), line(CYAN, 100, 320, 700, 320), line(CYAN, 420, 320, 420, 520)],
      texts: [label("HW-S - acier DN 32", 200, 297), label("HW-R - acier DN 32", 600, 330), { ...label("HW-R - acier DN 20", 0, 0), x: 426, y: 480, angle: -Math.PI / 2 }],
    }]);
    const supply = inheritedOn(reading, "HW-S acier DN 32");
    expect(supply?.doubts).toContain("DN_INHERITED_AT_BRANCH");
    expect(supply?.evidence).toContain(sentence(220));
  });
});

// Review of the measure along the drawing (TI-788, both cases written before their fix). Ways it misled the estimator:
// a size paid the whole length of every run it went through, so a branch leaving a long main a few points past where
// the main's label entered it took a farther label's DN, and how far the main went on past the branch decided; two
// labels of one size reaching the two bores of a reducer as near named the bore of the one handled first.
describe("the drawn length from each label (TI-788)", () => {
  const vertical = (str: string, x: number, y: number) => ({ ...label(str, 0, 0), x: x - 3, y, angle: -Math.PI / 2 });

  it("measures a size from where it enters a run to where it leaves it, whatever the run's length beyond", () => {
    // DN 32 on a run ending at x 300; the main goes on 5° up from there; a branch leaves it 10 pt further, 20° down; from
    // the branch's far end, two elbows lead to a run labelled DN 20 (150 pt from the branch, against 110 pt for DN 32).
    for (const mainLength of [1000, 300]) {
      const r5 = (5 * Math.PI) / 180, r20 = (20 * Math.PI) / 180;
      const foot = { x: 300 + 10 * Math.cos(r5), y: 300 - 10 * Math.sin(r5) };
      const end = { x: foot.x + 150 * Math.cos(r20), y: foot.y + 150 * Math.sin(r20) };
      const reading = read([{
        strokes: [line(BLUE, 100, 300, 300, 300), line(BLUE, 300, 300, 300 + mainLength * Math.cos(r5), 300 - mainLength * Math.sin(r5)),
          line(BLUE, foot.x, foot.y, end.x, end.y), line(BLUE, end.x, end.y, end.x, end.y + 100), line(BLUE, end.x, end.y + 100, end.x + 100, end.y + 100)],
        texts: [label("EF - cuivre DN 32", 200, 297), label("EF - cuivre DN 20", end.x + 50, end.y + 97)],
      }]);
      const branch = runAt(reading, { x: (foot.x + end.x) / 2, y: (foot.y + end.y) / 2 });
      expect(branch?.dn).toBe(32);
    }
  });

  it("starts a run's size from every label printing it on the run, the nearest one deciding", () => {
    // DN 32 printed twice along a run from x 100 to 700, at x 130 and x 670; an unlabelled leg drops from its end to a run
    // labelled DN 20 at x 800: DN 32 is printed 30 pt from the leg, DN 20 100 pt.
    const reading = read([{
      strokes: [line(BLUE, 100, 300, 700, 300), line(BLUE, 700, 300, 700, 420), line(BLUE, 700, 420, 900, 420)],
      texts: [label("EF - cuivre DN 32", 130, 297), label("EF - cuivre DN 32", 670, 297), label("EF - cuivre DN 20", 800, 417)],
    }]);
    expect(runAt(reading, { x: 700, y: 360 })?.dn).toBe(32);
  });

  it("names neither bore of a reducer two labels of one size reach as near", () => {
    // EU band 2 pt wide to x 220, 4 pt wide beyond; DN 32 drops on both bores, drawn and labelled alike, as long.
    const band = [
      line(ORANGE, 120, 299, 220, 299), line(ORANGE, 120, 301, 220, 301), line(ORANGE, 220, 298, 370, 298), line(ORANGE, 220, 302, 370, 302),
      line(ORANGE, 120, 300, 370, 300),
    ];
    const reading = read([{
      strokes: [...band, line(ORANGE, 150, 150, 150, 299), line(ORANGE, 300, 149, 300, 298)],
      texts: [vertical("EU - PVC DN 32", 150, 230), vertical("EU - PVC DN 32", 300, 229)],
    }]);
    expect(runAt(reading, { x: 170, y: 300 })?.dn).toBeNull();
    expect(runAt(reading, { x: 340, y: 300 })?.dn).toBeNull();
  });
});
