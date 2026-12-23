import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";

import { extractVectorPage, type VectorText } from "@/lib/takeoff/vectors/extraction";
import { SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import { RevisionSegmentIndex } from "@/lib/takeoff/vectors/page-model";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { findCotes, parseCote, readPageScale, type PageCalibration } from "@/lib/takeoff/vectors/scale";
import { readRevisionScale } from "@/lib/takeoff/vectors/view-scale";

// Ways the page scale could mislead every length of a plan, written before the
// fixtures (TI-662 step 2):
// - Cartouche: a view scale (« 1 : 25 » beside a section title) taken as the
//   page scale while an « Echelle » label names 1/50; two labelled scales that
//   differ, in two texts or in one cartouche cell (« ECHELLES : 1/50 - 1/20 »),
//   resolved to one of them instead of « ambiguous_scale »; two unlabelled
//   values resolved to one; a date « 06/01/2026 », « 06/01/25 » or
//   « 1/10/2026 », a time « 11:50 » or a reference « 1/2026 » read as a scale,
//   or making a labelled 1/50 ambiguous.
// - Cote value: « 5,00 » not in metres, « 4500 » not in millimetres, « 450 cm »
//   not in centimetres; the rounding unit not taken from the decimals (« 1,5 »
//   and « 1,50 » given the same tolerance); a date, a scale or a DN read as a
//   number.
// - Cote detection: a framed number read as a cote (the frame's corners are
//   joints, not crossings); a line with a tick at one end only accepted; a
//   number over a short cross-hatch stroke or over a table rule crossed by the
//   column borders accepted; a candidate drawn more than 4 times, or less than a
//   quarter of, its value accepted, or a print reduction of A0 on A3 (within
//   that ratio) dropped instead of reported inconsistent; a vertical cote with
//   its text turned a quarter left not found, or its text centre put on the
//   wrong side so that a parallel wall line takes the cote's place.
// - Tolerance max(2 %, half the rounding unit): either term ignored, or the
//   exact bound rejected.
// - Status: a consistent cote not giving « verified » with the cartouche
//   denominator; an inconsistent cote (alone or beside a consistent one) not
//   giving « unverified / dimension_mismatch » with a null denominator and the
//   cotes listed; without cote, an A0 page (landscape or portrait, « A0 » or
//   « 1398x841ht » by « Format ») not giving « format », a different or unknown
//   format giving a denominator; no scale not giving « no_scale ».
// - A dimension line running past its ticks (CAD extension of 1.25 mm on each
//   side) measured end to end instead of between its ticks, so a true cote
//   reads long and blocks the page; a sheet number (« Page 1/2 »,
//   « Planche 1/5 ») taken as an unlabelled scale.
// - Calibration: {denominator} or {from, to, distance_m} not lifting an
//   ambiguous or absent cartouche, the distance read along one axis only, or an
//   empty calibration (from = to) giving an infinite denominator.
// Third Codex round of PR #145 (3/11/2026, written before the fix):
// - on a page turned by /Rotate 90, 180 or 270 (texts at ±90° or 180°), a
//   cartouche value in a separate text after its label (« Echelle : » 1/50,
//   « Format » A0) or under its header is not attached to it (offsets read
//   along page x and y): the scale falls to the unlabelled reading (ambiguous
//   beside a view at 1 : 25) and the format to unknown; or a text of another
//   cartouche row, right of the label once turned, is taken as its format.

const PT_PER_MM = 72 / 25.4;
const A0_LANDSCAPE = { width: 3370.39, height: 2383.94 }; // 1189 x 841 mm
const A0_PORTRAIT = { width: 2383.94, height: 3370.39 };
const H = 8; // text height in points (2.8 mm)

type Sheet = { width: number; height: number; texts: VectorText[]; segments: Segment[] };

function sheet(size: { width: number; height: number } = A0_LANDSCAPE): Sheet {
  return { ...size, texts: [], segments: [] };
}

function text(target: Sheet, str: string, x: number, y: number, height = H): VectorText {
  const entry = { str, x, y, width: str.length * 0.6 * height, height, angle: 0 };
  target.texts.push(entry);
  return entry;
}

/** A value right after a label on its baseline, as a cartouche cell. */
function after(target: Sheet, label: VectorText, str: string) {
  return text(target, str, label.x + label.width + 4, label.y);
}

function cartouche(target: Sheet, cells: { scale?: string; format?: string }) {
  const x = target.width - 370, y = target.height - 80;
  if (cells.scale) after(target, text(target, "Echelle :", x, y), cells.scale);
  if (cells.format) after(target, text(target, "Format", x, y + 40), cells.format);
}

/** Sheet points of a site length drawn at 1/denominator. */
function sheetPoints(metres: number, denominator: number) {
  return ((metres * 1000) / denominator) * PT_PER_MM;
}

/** A 45° stroke 8.5 pt long whose middle is the point. */
function tick({ x, y }: Point): Segment {
  return { x0: x - 3, y0: y + 3, x1: x + 3, y1: y - 3 };
}

/** A horizontal cote line of `drawn_m` at 1/denominator, a tick crossing each end, the text centred 2 pt above. */
function horizontalCote(target: Sheet, str: string, drawn_m: number, origin: Point, options: { denominator?: number; ticks?: "both" | "start" } = {}) {
  const length = sheetPoints(drawn_m, options.denominator ?? 50);
  const start = origin, end = { x: origin.x + length, y: origin.y };
  target.segments.push({ x0: start.x, y0: start.y, x1: end.x, y1: end.y }, tick(start));
  if ((options.ticks ?? "both") === "both") target.segments.push(tick(end));
  const entry = text(target, str, 0, origin.y - 2);
  entry.x = origin.x + length / 2 - entry.width / 2;
}

function read(target: Sheet, calibration?: PageCalibration) {
  return readPageScale({ texts: target.texts, index: new SegmentIndex(target.segments, target.width), width: target.width, height: target.height, calibration });
}

function cotesOf(target: Sheet, denominator = 50) {
  return findCotes(target.texts, new SegmentIndex(target.segments, target.width), denominator);
}

describe("dimensions drawn as two half ticks", () => {
  function example(length = 4) {
    const target = sheet();
    cartouche(target, { scale: "1/50", format: "A1" });
    horizontalCote(target, "4,00 m", length, { x: 200, y: 120 });
    const [line, ...ticks] = target.segments;
    target.segments = [{ ...line, x0: line.x0 - 4, x1: line.x1 + 4 }];
    for (const { x0, y0, x1, y1 } of ticks) {
      const centre = { x0: (x0 + x1) / 2, y0: (y0 + y1) / 2 };
      target.segments.push({ ...centre, x1, y1 }, { x0, y0, x1: centre.x0 + 0.01, y1: centre.y0 });
    }
    return target;
  }

  it("measures between the junctions, includes all four halves and respects reversed lines", () => {
    const target = example();
    const [s] = target.segments;
    target.segments[0] = { ...s, x0: s.x1, x1: s.x0 };
    const seen = vi.fn();
    const results = findCotes(target.texts, new SegmentIndex(target.segments, target.width), 50, undefined, true, seen);
    expect(results).toHaveLength(1);
    expect(results[0].measured_m).toBeCloseTo(4, 3);
    expect(seen).toHaveBeenCalledOnce();
    expect([...seen.mock.calls[0]].sort()).toEqual([0, 1, 2, 3, 4]);
    expect(read(target)).toMatchObject({ status: "verified", denominator: 50 });
  });

  it("rejects a contradicted scale and does not let a calibration confirm its own span", () => {
    expect(read(example(3))).toMatchObject({ status: "unverified", reason: "dimension_mismatch", denominator: null });
    expect(read(example(), { page: 1, source: "repère", from: { x: 200, y: 120 },
      to: { x: 200 + sheetPoints(4, 50), y: 120 }, distance_m: 4 })).toMatchObject({ status: "calibrated", cotes: [] });
  });

  it("uses both halves when quantization puts one stroke near a tolerance", () => {
    const target = example();
    for (const s of target.segments) { s.y0 += 10; s.y1 += 10; }
    for (const t of target.texts) if (t.str === "4,00 m") t.y += 10;
    const [, a, b] = target.segments;
    a.x1 += 0.01; a.y1 -= 0.01; b.x0 -= 0.01; b.y0 += 0.02;
    expect(read(target).status).toBe("verified");
    target.segments.splice(1, 2, b, a);
    expect(read(target).status).toBe("verified");
  });

  it.each([1, 3])("rejects competing slashes at the same point independently of order (%i)", index => {
    const target = example();
    const [, a, b] = target.segments;
    target.segments.splice(index, 0, { ...a, y1: a.y1 + 6 }, { ...b, y0: b.y0 - 6 });
    expect(read(target)).toMatchObject({ status: "unverified", denominator: null, cotes: [] });
  });

  it.each(["single", "same side", "different intersection", "perpendicular", "mirrored", "ambiguous"])(
    "leaves a %s pair unverified", kind => {
      const target = example();
      const [, first, second] = target.segments;
      if (kind === "single") target.segments.splice(2, 1);
      if (kind === "same side") target.segments[2] = { ...first };
      if (kind === "different intersection") { second.x1++; second.x0++; }
      if (kind === "perpendicular") { first.x1 = first.x0; second.x0 = second.x1; }
      if (kind === "mirrored") { first.y1 += 6; second.y0 -= 6; }
      if (kind === "ambiguous") for (const s of [first, second]) target.segments.push({ ...s, x0: s.x0 + 1, x1: s.x1 + 1 });
      expect(read(target)).toMatchObject({ status: "unverified", denominator: null, cotes: [] });
    });
});

describe("parseCote", () => {
  it.each([
    ["5,00", 5, 0.01],
    ["5.00", 5, 0.01],
    ["1,5", 1.5, 0.1],
    ["5 m", 5, 1],
    ["4500", 4.5, 0.001],
    ["4500 mm", 4.5, 0.001],
    ["450 cm", 4.5, 0.01],
    ["450cm", 4.5, 0.01],
    ["12,5 cm", 0.125, 0.001],
  ])("reads « %s » as %s m with a rounding unit of %s m", (str, value, unit) => {
    const parsed = parseCote(str);
    expect(parsed?.value_m).toBeCloseTo(value, 9);
    expect(parsed?.unit_m).toBeCloseTo(unit, 9);
  });

  it.each(["06/01/2026", "1/2026", "1/50", "DN 50", "A0", "0,00", "5,0000", "-5,00", ""])("reads no cote in « %s »", (str) => {
    expect(parseCote(str)).toBeNull();
  });
});

describe("cartouche scale", () => {
  it("takes the 1/50 labelled by « Echelle », not the 1 : 25 beside a section title", () => {
    const page = sheet();
    after(page, text(page, "COUPE A-A", 600, 1500), "1 : 25");
    cartouche(page, { scale: "1/50", format: "A0" });
    const scale = read(page);
    expect(scale.cartouche).toEqual({ denominator: 50, text: "1/50", labelled: true });
    expect(scale.candidates).toEqual([25, 50]);
    expect(scale).toMatchObject({ status: "format", reason: null, denominator: 50 });
  });

  it("calls two labelled scales that differ ambiguous, with no denominator", () => {
    const page = sheet();
    text(page, "COUPE A-A - Échelle 1:25", 600, 1500);
    cartouche(page, { scale: "1/50", format: "A0" });
    horizontalCote(page, "5,00", 5, { x: 400, y: 600 });
    expect(read(page)).toMatchObject({ status: "unverified", reason: "ambiguous_scale", denominator: null, cartouche: null, candidates: [25, 50] });
  });

  it("calls a cartouche cell naming two scales ambiguous", () => {
    const page = sheet();
    text(page, "ECHELLES : 1/50 - 1/20", 3000, 2300);
    text(page, "Format A0", 3000, 2340);
    expect(read(page)).toMatchObject({ status: "unverified", reason: "ambiguous_scale", denominator: null, cartouche: null });
  });

  it("takes a single unlabelled value, and calls two unlabelled values ambiguous", () => {
    const single = sheet();
    text(single, "1/50", 3000, 2300);
    cartouche(single, { format: "A0" });
    expect(read(single)).toMatchObject({ status: "format", denominator: 50, cartouche: { denominator: 50, labelled: false } });

    const two = sheet();
    text(two, "1/50", 3000, 2300);
    text(two, "1:100", 600, 1500);
    cartouche(two, { format: "A0" });
    expect(read(two)).toMatchObject({ status: "unverified", reason: "ambiguous_scale", denominator: null, candidates: [50, 100] });
  });

  it("reads no scale in a date (« 06/01/2026 », « 06/01/25 », « 1/10/2026 »), a time or a reference « 1/2026 »", () => {
    const page = sheet();
    after(page, text(page, "Date :", 3000, 2260), "06/01/2026");
    after(page, text(page, "Réf.", 3000, 2280), "1/2026");
    text(page, "Indice B du 01/05/2026", 3000, 2220);
    text(page, "Indice A du 06/01/25 à 11:50", 3000, 2200);
    text(page, "1/10/2026", 3000, 2180);
    cartouche(page, { format: "A0" });
    expect(read(page)).toMatchObject({ status: "unverified", reason: "no_scale", denominator: null, candidates: [] });

    cartouche(page, { scale: "1/50" });
    expect(read(page)).toMatchObject({ status: "format", denominator: 50, candidates: [50] });
  });
});

describe("findCotes", () => {
  it("returns independent unique segment lists in first-cell order, including off-page strokes", () => {
    const grid = new SegmentIndex([
      { x0: 0, y0: 0, x1: 20, y1: 6 },
      { x0: -30, y0: -3, x1: 50, y1: 1 },
      { x0: -900000, y0: 4, x1: 900000, y1: 4 },
      { x0: 0, y0: 0, x1: 10, y1: 7 },
    ], 100);
    const first = grid.near({ x: 0, y: 0 }, 25);
    expect(first).toEqual([2, 1, 0, 3]);
    expect(grid.near({ x: 250, y: 0 }, 0)).toEqual([2]);
    expect(grid.near({ x: 3, y: 4 }, 0)).toEqual([2, 0, 1, 3]);
    expect(grid.near({ x: 0, y: 0 }, 25)).toEqual(first);
    expect(first).toEqual([2, 1, 0, 3]);
  });

  it("indexes only requested strokes while preserving their original ids", () => {
    const ink = Array.from({ length: 5 }, (_, y) => ({ x0: 0, y0: y, x1: 90, y1: y }));
    const filtered = new SegmentIndex(ink, 100, 24, id => id === 1 || id === 4);
    const hits = filtered.near({ x: 8, y: 7 }, 1);
    expect(hits).toEqual([1, 4]);
    hits.pop();
    expect(filtered.near({ x: 8, y: 7 }, 1)).toEqual([1, 4]);
    expect(filtered.near({ x: 48, y: 7 }, 30)).toEqual([1, 4]);
    expect(filtered.segments[4]).toBe(ink[4]);
  });

  it("indexes each visible edge once for revisions, including white strokes, in original path order", () => {
    const grid = new RevisionSegmentIndex({
      layers: [{ id: "omitted", name: "Masqué", visible: false }],
      groups: [
        { layer: null, color: "#ffffff", width: 1, dash: null },
        { layer: "omitted", color: "#111111", width: 1, dash: null },
      ],
      points: Float32Array.of(0, 0, 60, 0, 60, 40, 4, 3, 5, 6, 8, 8, -8, -8),
      paths: [
        { group: 0, start: 0, count: 3, closed: false },
        { group: 1, start: 3, count: 2, closed: false },
        { group: 0, start: 5, count: 2, closed: false },
      ],
    });
    expect(grid.length).toBe(3);
    const strokes = [
      { x0: 0, y0: 0, x1: 60, y1: 0 },
      { x0: 60, y0: 0, x1: 60, y1: 40 },
      { x0: 8, y0: 8, x1: -8, y1: -8 },
    ];
    expect(strokes.map((_, i) => grid.at(i))).toEqual(strokes);
    const centre = { x: 30, y: 30 };
    expect(grid.near(centre, 40)).toEqual(new SegmentIndex(strokes, 100).near(centre, 40));
  });

  it("keeps the inner ticks at both ends even if crossed by other dimension marks", () => {
    const target = sheet();
    const length = sheetPoints(5, 50);
    const x = 400, y = 600;
    target.segments.push({ x0: x - 10, y0: y, x1: x + length + 10, y1: y },
      tick({ x: x - 10, y }), tick({ x: x + length, y }), tick({ x, y }), tick({ x: x + length + 10, y }));
    const entry = text(target, "5,00", 0, y - 2);
    entry.x = x + length / 2 - entry.width / 2;
    expect(cotesOf(target)[0].measured_m).toBeCloseTo(5, 3);
  });

  it.each([-256.25, 255.75, 2 ** 24 + 6])("retains a reversed line and oblique ticks on a dense sheet at x=%s", (x) => {
    const target = sheet();
    const length = sheetPoints(5, 50);
    const y = 257;
    // Force many cell hits at the centre, without creating any other plausible line.
    for (let i = 0; i < 540; i++) {
      const px = x + (i % 5) / 5;
      target.segments.push({ x0: px, y0: y - 6, x1: px + 1, y1: y - 7 });
    }
    const left = { x: x - length / 2, y }, right = { x: x + length / 2, y };
    // A stroke over 255 pt, with a tick crossing each side of a bin boundary.
    target.segments.push({ x0: right.x, y0: y, x1: left.x, y1: y }, tick(left), tick(right));
    const label = text(target, "5,00", x, y - 2);
    label.x -= label.width / 2;
    const calls: Point[][] = [];
    const result = findCotes(target.texts, new SegmentIndex(target.segments, target.width), 50, ends => {
      calls.push(ends);
      return true;
    });
    expect(calls).toHaveLength(1);
    expect(calls[0][0].x).toBeCloseTo(right.x, 6);
    expect(calls[0][1].x).toBeCloseTo(left.x, 6);
    expect(result).toMatchObject([{ measured_m: 5, consistent: true }]);
  });

  it("ignores unassigned stroke ids when filtering a dense group", () => {
    const target = sheet();
    horizontalCote(target, "5,00", 5, { x: 400, y: 600 });
    const expected = cotesOf(target);
    expect(expected).toHaveLength(1);
    const x = 400 + sheetPoints(5, 50) / 2;
    for (let id = 0; id < 65; id++) {
      target.segments.push({ x0: x, y0: 594, x1: x + 1, y1: 593 });
    }
    target.segments.length = 512;
    expect(cotesOf(target)).toEqual(expected);
  });

  it("does not search the far end after a missing first tick", () => {
    const target = sheet();
    horizontalCote(target, "5,00", 5, { x: 400, y: 600 });
    target.segments.splice(1, 1);
    const index = new SegmentIndex(target.segments, target.width);
    const near = vi.spyOn(index, "near");
    expect(findCotes(target.texts, index, 50)).toEqual([]);
    expect(near).toHaveBeenCalledTimes(2); // the text and the first end
  });

  it("still presents implausible spans to a custom dimension filter", () => {
    const target = sheet();
    horizontalCote(target, "50,00", 5, { x: 400, y: 600 });
    const expected: number[] = [];
    const result = findCotes(target.texts, new SegmentIndex(target.segments, target.width), 50, (_, value) => {
      expected.push(value);
      return true;
    });
    expect(expected).toEqual([50]);
    expect(result).toEqual([]);
  });

  it("reads « 5,00 » in metres, « 4500 » in millimetres and « 450 cm » in centimetres", () => {
    const page = sheet();
    horizontalCote(page, "5,00", 5, { x: 400, y: 600 });
    horizontalCote(page, "4500", 4.5, { x: 400, y: 800 });
    horizontalCote(page, "450 cm", 4.5, { x: 400, y: 1000 });
    expect(cotesOf(page)).toEqual([
      { text: "5,00", value_m: 5, measured_m: 5, deviation: 0, tolerance: 0.1, consistent: true },
      { text: "4500", value_m: 4.5, measured_m: 4.5, deviation: 0, tolerance: 0.09, consistent: true },
      { text: "450 cm", value_m: 4.5, measured_m: 4.5, deviation: 0, tolerance: 0.09, consistent: true },
    ]);
  });

  it("reads a vertical cote whose text is turned a quarter left, beside a wall line on the other side", () => {
    const page = sheet();
    const length = sheetPoints(3.2, 50), x = 900, y0 = 400, y1 = 400 + length;
    page.segments.push({ x0: x, y0, x1: x, y1 }, tick({ x, y: y0 }), tick({ x, y: y1 }), { x0: x + 12, y0: y0 - 40, x1: x + 12, y1: y1 + 40 });
    const width = 4 * 0.6 * H;
    // Reading bottom to top: the baseline starts low and its glyphs rise towards -x.
    page.texts.push({ str: "3,20", x: x - 2, y: (y0 + y1) / 2 + width / 2, width, height: H, angle: -Math.PI / 2 });
    expect(cotesOf(page)).toEqual([{ text: "3,20", value_m: 3.2, measured_m: 3.2, deviation: 0, tolerance: 0.064, consistent: true }]);
  });

  it("reads no cote in a framed number, whose corners are joints", () => {
    const frame = (target: Sheet) => {
      const x0 = 400, x1 = 400 + sheetPoints(1.5, 50), bottom = 600, top = 586;
      target.segments.push(
        { x0, y0: bottom, x1, y1: bottom }, { x0: x1, y0: bottom, x1, y1: top },
        { x0: x1, y0: top, x1: x0, y1: top }, { x0, y0: top, x1: x0, y1: bottom },
      );
      const entry = text(target, "1,50", 0, bottom - 2);
      entry.x = (x0 + x1) / 2 - entry.width / 2;
      return { x0, x1, bottom };
    };
    const framed = sheet();
    frame(framed);
    cartouche(framed, { scale: "1/50", format: "A0" });
    expect(cotesOf(framed)).toEqual([]);
    expect(read(framed)).toMatchObject({ status: "format", denominator: 50, cotes: [] });

    // Control: the same frame with a tick crossing each bottom corner is a cote.
    const ticked = sheet();
    const { x0, x1, bottom } = frame(ticked);
    ticked.segments.push(tick({ x: x0, y: bottom }), tick({ x: x1, y: bottom }));
    expect(cotesOf(ticked)).toMatchObject([{ text: "1,50", measured_m: 1.5, consistent: true }]);
  });

  it("reads no cote in a line ticked at one end only", () => {
    const page = sheet();
    horizontalCote(page, "5,00", 5, { x: 400, y: 600 }, { ticks: "start" });
    expect(cotesOf(page)).toEqual([]);
  });

  it("reads no cote in a number over a short cross-hatch stroke", () => {
    const hatch = (length: number) => {
      const target = sheet();
      const x0 = 400, x1 = 400 + length, y = 600;
      target.segments.push({ x0, y0: y, x1, y1: y }, tick({ x: x0, y }), tick({ x: x1, y }));
      const entry = text(target, "0,20", 0, y - 2);
      entry.x = (x0 + x1) / 2 - entry.width / 2;
      return target;
    };
    // 28 pt: under 4 text heights (32 pt), though within 4 times the value at 1/50 (0.49 m for 0.20 m).
    expect(cotesOf(hatch(28))).toEqual([]);
    // Control: the same stroke at 40 pt (0.71 m) passes the length rule and is reported inconsistent.
    expect(cotesOf(hatch(40))).toMatchObject([{ text: "0,20", value_m: 0.2, measured_m: 0.7056, consistent: false }]);
  });

  it("reads no cote in the quantities of a table whose rule is crossed by the column borders", () => {
    const table = (cells: [string, string]) => {
      const target = sheet();
      const x0 = 400, x1 = 550, y = 600;
      target.segments.push(
        { x0, y0: y - 14, x1, y1: y - 14 }, { x0, y0: y, x1, y1: y }, { x0, y0: y + 14, x1, y1: y + 14 },
        { x0, y0: y - 14, x1: x0, y1: y + 14 }, { x0: 475, y0: y - 14, x1: 475, y1: y + 14 }, { x0: x1, y0: y - 14, x1, y1: y + 14 },
      );
      cells.forEach((str, column) => {
        const entry = text(target, str, 0, y - 2);
        entry.x = x0 + 37.5 + 75 * column - entry.width / 2;
      });
      return target;
    };
    expect(cotesOf(table(["12", "250"]))).toEqual([]);
    // Control: the rule (150 pt, 2.65 m at 1/50) is ticked; a plausible value over it is read.
    expect(cotesOf(table(["12", "2,65"]))).toMatchObject([{ text: "2,65", measured_m: 2.6458, consistent: true }]);
  });

  it("reads no cote drawn more than 4 times or less than a quarter of its value, and keeps an A3 print of an A0 sheet as inconsistent", () => {
    const page = sheet();
    horizontalCote(page, "20,50", 5, { x: 400, y: 600 });
    horizontalCote(page, "1,20", 5, { x: 400, y: 800 });
    expect(cotesOf(page)).toEqual([]);

    const reduced = sheet();
    horizontalCote(reduced, "5,00", 5 / Math.SQRT2 ** 3, { x: 400, y: 600 });
    expect(cotesOf(reduced)).toEqual([{ text: "5,00", value_m: 5, measured_m: 1.7678, deviation: 3.2322, tolerance: 0.1, consistent: false }]);
  });

  it.each([
    ["5,00", 5.08, 0.1, true],
    ["5,00", 5.1, 0.1, true],
    ["5,00", 5.11, 0.1, false],
    ["5,00", 4.88, 0.1, false],
    ["5 m", 5.09, 0.5, true],
    ["5 m", 5.5, 0.5, true],
    ["5 m", 5.51, 0.5, false],
    ["1,5", 1.54, 0.05, true],
    ["1,50", 1.54, 0.03, false],
  ])("tolerates the larger of 2 per cent and half the rounding unit: « %s » drawn %s m (tolerance %s m) consistent: %s", (str, drawn, tolerance, consistent) => {
    const page = sheet();
    horizontalCote(page, str, drawn, { x: 400, y: 600 });
    expect(cotesOf(page)).toMatchObject([{ text: str, measured_m: drawn, tolerance, consistent }]);
  });
});

describe("readPageScale status", () => {
  it("verifies the cartouche denominator with a consistent cote", () => {
    const page = sheet();
    cartouche(page, { scale: "1/50" });
    horizontalCote(page, "5,00", 5.03, { x: 400, y: 600 });
    expect(read(page)).toMatchObject({
      status: "verified", reason: null, denominator: 50, calibration: null,
      cotes: [{ text: "5,00", value_m: 5, measured_m: 5.03, deviation: 0.03, consistent: true }],
    });
  });

  it("leaves a page whose cartouche says 1/50 but whose drawing is at 1/100 unverified, with its cotes", () => {
    const page = sheet();
    cartouche(page, { scale: "1/50", format: "A0" });
    horizontalCote(page, "5,00", 5, { x: 400, y: 600 }, { denominator: 100 });
    expect(read(page)).toMatchObject({
      status: "unverified", reason: "dimension_mismatch", denominator: null, cartouche: { denominator: 50 },
      cotes: [{ text: "5,00", measured_m: 2.5, consistent: false }],
    });
  });

  it("leaves a page unverified when one cote of two is inconsistent", () => {
    const page = sheet();
    cartouche(page, { scale: "1/50", format: "A0" });
    horizontalCote(page, "5,00", 5, { x: 400, y: 600 });
    horizontalCote(page, "3,00", 3.4, { x: 400, y: 800 });
    const scale = read(page);
    expect(scale).toMatchObject({ status: "unverified", reason: "dimension_mismatch", denominator: null });
    expect(scale.cotes.map((cote) => [cote.text, cote.measured_m, cote.consistent])).toEqual([["5,00", 5, true], ["3,00", 3.4, false]]);
  });

  it.each([
    ["A0 landscape", A0_LANDSCAPE, "A0", [1189, 841]],
    ["A0 portrait", A0_PORTRAIT, "A0", [841, 1189]],
    ["1398x841ht landscape", { width: 1398 * PT_PER_MM, height: 841 * PT_PER_MM }, "1398x841ht", [1398, 841]],
    ["1398x841ht portrait", { width: 841 * PT_PER_MM, height: 1398 * PT_PER_MM }, "1398x841ht", [841, 1398]],
  ])("measures a %s page without cote by its cartouche format", (_name, size, format, pageMm) => {
    const page = sheet(size);
    cartouche(page, { scale: "1/50", format });
    expect(read(page)).toMatchObject({ status: "format", reason: null, denominator: 50, cotes: [],
      format: { cartouche: format, page_mm: pageMm, matches: true } });
  });

  it("reads a format written with its label in one text", () => {
    const page = sheet();
    cartouche(page, { scale: "1/50" });
    text(page, "FORMAT : A0", 3000, 2340);
    expect(read(page)).toMatchObject({ status: "format", denominator: 50, format: { cartouche: "FORMAT : A0", cartouche_mm: [1189, 841] } });
  });

  it("leaves a page without cote unverified when its cartouche format differs from the page", () => {
    const page = sheet();
    cartouche(page, { scale: "1/50", format: "A1" });
    expect(read(page)).toMatchObject({ status: "unverified", reason: "no_dimension_format_differs", denominator: null,
      format: { cartouche: "A1", cartouche_mm: [841, 594], page_mm: [1189, 841], matches: false } });
  });

  it("leaves a page without cote unverified when its format is unknown", () => {
    const none = sheet();
    cartouche(none, { scale: "1/50" });
    expect(read(none)).toMatchObject({ status: "unverified", reason: "no_dimension_format_unknown", denominator: null,
      format: { cartouche: null, matches: null } });

    // An « A0 » that no « Format » label names (a grid reference) is no format.
    const unlabelled = sheet();
    cartouche(unlabelled, { scale: "1/50" });
    text(unlabelled, "A0", 1200, 900);
    expect(read(unlabelled)).toMatchObject({ status: "unverified", reason: "no_dimension_format_unknown", format: { cartouche: null } });
  });

  it("leaves a page without scale unverified even with its format and a cote", () => {
    const page = sheet();
    cartouche(page, { format: "A0" });
    horizontalCote(page, "5,00", 5, { x: 400, y: 600 });
    expect(read(page)).toMatchObject({ status: "unverified", reason: "no_scale", denominator: null, cartouche: null, candidates: [] });
  });
});

describe("readPageScale calibration", () => {
  it.each([
    [2.4638, "calibrated", null, 25.4, 1.0417, true],
    [2.5146, "unverified", "dimension_mismatch", 76.2, 3.125, false],
  ])("checks another dimension drawn at %s m after calibrating on 16 feet",
    (measured, status, reason, deltaMm, deltaPercent, consistent) => {
      const page = sheet();
      const from = { x: 400, y: 450 };
      const to = { x: from.x + sheetPoints(4.8768, 50), y: from.y };
      horizontalCote(page, "4876,8 mm", 4.8768, from);
      horizontalCote(page, "2438,4 mm", measured, { x: 400, y: 600 });
      const scale = read(page, { page: 1, from, to, distance_m: 4.8768, source: "user" });

      expect(scale).toMatchObject({ status, reason, cotes: [
        { text: "2438,4 mm", value_m: 2.4384, measured_m: measured, tolerance: 0.0488, consistent },
      ] });
      const [cote] = scale.cotes;
      expect((cote.measured_m - cote.value_m) * 1000).toBeCloseTo(deltaMm, 4);
      expect(((cote.measured_m - cote.value_m) / cote.value_m) * 100).toBeCloseTo(deltaPercent, 4);
    });

  it("keeps a calibration alone when its reference is the only dimension on the page", () => {
    const page = sheet();
    const from = { x: 400, y: 450 };
    const to = { x: from.x + sheetPoints(4.8768, 50), y: from.y };
    horizontalCote(page, "4876,8 mm", 4.8768, from);

    expect(read(page, { page: 1, from, to, distance_m: 4.8768, source: "user" }))
      .toMatchObject({ status: "calibrated", cotes: [] });
  });

  it("does not apply a detail's nonstandard marked scale to the whole calibrated sheet", () => {
    const page = sheet();
    cartouche(page, { scale: "1/50" });
    text(page, "Détail — Échelle 1:60", 300, 450);
    horizontalCote(page, "5,00", 5, { x: 400, y: 600 }, { denominator: 60 });

    expect(read(page, { page: 1, denominator: 50, span_pt: 100, source: "user" })).toMatchObject({
      status: "calibrated", reason: null, calibration: { multiple_scales: true },
    });
  });

  it("lifts an ambiguous cartouche with a denominator calibration", () => {
    const page = sheet();
    text(page, "COUPE A-A - Échelle 1:25", 600, 1500);
    cartouche(page, { scale: "1/50", format: "A0" });
    horizontalCote(page, "5,00", 5, { x: 400, y: 600 });
    expect(read(page, { page: 1, denominator: 50, source: "user" })).toMatchObject({
      status: "calibrated", reason: null, denominator: 50, cartouche: null, candidates: [25, 50],
      calibration: { denominator: 50, source: "user" }, cotes: [{ text: "5,00", measured_m: 5, consistent: true }],
    });
  });

  it("derives the denominator of a two-point calibration: 100 mm on the sheet for 5 m is 1/50", () => {
    const page = sheet();
    horizontalCote(page, "2,40", 2.4, { x: 400, y: 600 });
    // 60 mm across and 80 mm down: 100 mm on the diagonal.
    const from = { x: 1000, y: 1000 }, to = { x: 1000 + 60 * PT_PER_MM, y: 1000 + 80 * PT_PER_MM };
    const scale = read(page, { page: 1, from, to, distance_m: 5, source: "user" });
    expect(scale).toMatchObject({ status: "calibrated", reason: null, cartouche: null, calibration: { denominator: 50, source: "user" },
      cotes: [{ text: "2,40", measured_m: 2.4, consistent: true }] });
    expect(scale.denominator).toBeCloseTo(50, 6);
  });

  it("ignores a calibration whose two points are the same and keeps the cartouche reading", () => {
    const page = sheet();
    cartouche(page, { scale: "1/50", format: "A0" });
    const point = { x: 1000, y: 1000 };
    expect(read(page, { page: 1, from: point, to: point, distance_m: 5, source: "user" })).toMatchObject({
      status: "format", denominator: 50, calibration: null,
    });
  });

  it("ignores a purported reference beyond the page the worker measured", () => {
    const page = sheet();
    const from = { x: 1, y: 200 }, to = { x: 100000, y: 200 };
    expect(read(page, { page: 1, from, to, distance_m: 5, source: "user" })).toMatchObject({
      status: "unverified", denominator: null, calibration: null,
    });
  });
});

describe("cote span and sheet numbers", () => {
  it("measures a cote between its ticks when the line runs past them", () => {
    const page = sheet();
    const length = sheetPoints(5, 50);
    const overrun = 1.25 * PT_PER_MM;
    const start = { x: 400, y: 600 }, end = { x: 400 + length, y: 600 };
    page.segments.push({ x0: start.x - overrun, y0: start.y, x1: end.x + overrun, y1: end.y }, tick(start), tick(end));
    const entry = text(page, "5,00", 0, start.y - 2);
    entry.x = start.x + length / 2 - entry.width / 2;
    const [cote] = cotesOf(page);
    expect(cote).toMatchObject({ text: "5,00", value_m: 5, consistent: true });
    expect(cote.measured_m).toBeCloseTo(5, 3);
  });

  it.each(["Page 1/2","Page : 1/2","Page n° : 1/2","Folio — 1/2"])("ignores %s in the same text run as a scale", (folio) => {
    const page=sheet();
    text(page,"Échelle — "+folio,200,200);
    expect(read(page).denominator).toBeNull();
    page.texts[0].str="Échelle 1/50 · "+folio;
    expect(read(page).cartouche?.denominator).toBe(50);
  });

  it("never takes a sheet number for an unlabelled scale", () => {
    const page = sheet();
    text(page, "Page 1/2", 200, 200);
    text(page, "Planche 1/5", 200, 260);
    expect(read(page)).toMatchObject({ status: "unverified", reason: "no_scale", cartouche: null });
    text(page, "1/50", 200, 320);
    expect(read(page).cartouche).toEqual({ denominator: 50, text: "1/50", labelled: false });
  });
});

describe("readPageScale, turned page (third review of PR #145)", () => {
  /** The same sheet as pdfjs gives it at /Rotate 90, 180 or 270 (page space, y down): positions and baselines turn together. */
  function turned(target: Sheet, rotate: 90 | 180 | 270): Sheet {
    const { width, height } = target;
    const move = ({ x, y }: Point): Point => (rotate === 90 ? { x: height - y, y: x } : rotate === 180 ? { x: width - x, y: height - y } : { x: y, y: width - x });
    const turn = rotate === 270 ? -Math.PI / 2 : (rotate * Math.PI) / 180;
    return {
      ...(rotate === 180 ? { width, height } : { width: height, height: width }),
      texts: target.texts.map((entry) => ({ ...entry, ...move(entry), angle: entry.angle + turn })),
      segments: target.segments.map((segment) => {
        const from = move({ x: segment.x0, y: segment.y0 }), to = move({ x: segment.x1, y: segment.y1 });
        return { x0: from.x, y0: from.y, x1: to.x, y1: to.y };
      }),
    };
  }

  it.each([90, 180, 270] as const)("reads a cartouche of separate cells and its cote at /Rotate %s as drawn", (rotate) => {
    // Values after their label (« Echelle : » 1/50, « Format » A0) or under their header (« ECHELLE » over 1/50), beside a view at 1 : 25.
    const inline = sheet();
    cartouche(inline, { scale: "1/50", format: "A0" });
    const stacked = sheet();
    text(stacked, "ECHELLE", 2900, 2300);
    text(stacked, "1/50", 2900, 2314);
    text(stacked, "FORMAT", 3050, 2300);
    text(stacked, "A0", 3050, 2314);
    for (const page of [inline, stacked]) {
      after(page, text(page, "COUPE A-A", 600, 1500), "1 : 25");
      horizontalCote(page, "5,00", 5, { x: 400, y: 600 });
      const expected = { status: "verified", reason: null, denominator: 50, cartouche: { denominator: 50, text: "1/50", labelled: true },
        candidates: [25, 50], format: { cartouche: "A0", matches: true }, cotes: [{ text: "5,00", measured_m: 5, consistent: true }] };
      expect(read(page)).toMatchObject(expected);
      expect(read(turned(page, rotate))).toMatchObject(expected);
    }
  });

  it("names no format by a text of another cartouche row, or by a grid reference, on a turned page", () => {
    const page = sheet();
    cartouche(page, { scale: "1/50" });
    text(page, "A0", 1200, 900); // a grid reference
    const label = text(page, "Format", 2900, 2200);
    text(page, "A1", 2900, 2200 - label.width - 4); // an index three rows above the label: right of it once turned by 90°
    for (const target of [page, turned(page, 90), turned(page, 180), turned(page, 270)]) {
      expect(read(target)).toMatchObject({ status: "unverified", reason: "no_dimension_format_unknown", denominator: null, format: { cartouche: null } });
    }
  });
});

describe("graduated scale bar (TI-750)", () => {
  /**
   * A fictional A3 plumbing sheet at 1/100 (PDF space, y up): « ECHELLE : 1/100 » without format, a legend of
   * codes (EF blue, EU orange) with their samples, an EF pipe of 12.5 m then 4 m, an EU pipe of 8 m, and a scale
   * bar of 60 mm (6 m) ticked every 20 mm, each tick labelled under it (« 0 m », « 2 m », « 4 m », « 6 m »).
   */
  async function barSheetPdf() {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const sheetPage = doc.addPage([1190.55, 841.89]);
    sheetPage.node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj({ F1: font.ref }) }));
    const mm = (value: number) => (value * PT_PER_MM).toFixed(3);
    const bar = { x: 700, y: 150 };
    const content = [
      "0.5 w",
      "BT /F1 8 Tf 40 780 Td (EF) Tj ET", "0 0 1 RG 60 783 m 100 783 l S",
      "BT /F1 8 Tf 40 760 Td (EU) Tj ET", "1 0.5 0 RG 60 763 m 100 763 l S",
      "BT /F1 8 Tf 900 60 Td (ECHELLE : 1/100) Tj ET",
      `0 0 1 RG 150 600 m ${150 + Number(mm(125))} 600 l ${150 + Number(mm(125))} ${600 - Number(mm(40))} l S`,
      `1 0.5 0 RG 150 400 m ${150 + Number(mm(80))} 400 l S`,
      `0 0 0 RG 0.4 w ${bar.x} ${bar.y} m ${bar.x + Number(mm(60))} ${bar.y} l S`,
    ];
    for (const metres of [0, 2, 4, 6]) {
      const x = bar.x + Number(mm(metres * 10)), label = `${metres} m`;
      content.push(`${x} ${bar.y - 3.1} m ${x} ${bar.y + 3.1} l S`,
        `BT /F1 8 Tf ${(x - font.widthOfTextAtSize(label, 8) / 2).toFixed(3)} ${bar.y - 11.9} Td (${label}) Tj ET`);
    }
    sheetPage.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(content.join("\n"))));
    return doc.save();
  }

  it("verifies a 1/100 page by its graduated bar, each graduation against its interval, and gives its lengths", async () => {
    const page = await extractVectorPage(await barSheetPdf(), 1);
    const reading = readVectorPage(page, { clock: () => 0 });
    expect(readRevisionScale(page)).toEqual({ denominator: 100, scaleStatus: "verified" });
    expect(reading.scale).toMatchObject({ status: "verified", reason: null, denominator: 100, cartouche: { denominator: 100 } });
    expect(reading.scale.cotes.map((cote) => [cote.text, cote.value_m, cote.consistent])).toEqual([
      ["0 m – 2 m", 2, true], ["0 m – 4 m", 4, true], ["0 m – 6 m", 6, true],
    ]);
    const metres = (network: string) => (reading.networks?.totals ?? []).filter((total) => total.network === network)
      .reduce((sum, total) => sum + (total.length_m ?? Number.NaN), 0);
    expect(metres("EF")).toBeCloseTo(16.5, 1);
    expect(metres("EU")).toBeCloseTo(8, 1);
  });

  /**
   * A scale bar from origin: a line from its first to its last graduation (each at its distance in metres, drawn
   * at 1/denominator), a vertical tick on each, each label centred on its tick 2 pt above the line.
   */
  function scaleBar(target: Sheet, graduations: ReadonlyArray<readonly [string, number]>, origin: Point,
    options: { denominator?: number; reversed?: boolean } = {}) {
    const at = (metres: number) => origin.x + sheetPoints(metres, options.denominator ?? 100);
    const xs = graduations.map(([, metres]) => at(metres));
    const left = Math.min(...xs), right = Math.max(...xs);
    target.segments.push(options.reversed ? { x0: right, y0: origin.y, x1: left, y1: origin.y } : { x0: left, y0: origin.y, x1: right, y1: origin.y });
    for (const [str, metres] of graduations) {
      target.segments.push({ x0: at(metres), y0: origin.y - 3, x1: at(metres), y1: origin.y + 3 });
      const entry = text(target, str, 0, origin.y - 2);
      entry.x = at(metres) - entry.width / 2;
    }
  }

  const BAR = [["0 m", 0], ["2 m", 2], ["4 m", 4], ["6 m", 6]] as const;

  it.each(["centre", "start"] as const)("reads a densely ticked bar using its printed %s alignment", (alignment) => {
    const page = sheet();
    cartouche(page, { scale: "1/250" });
    const x = (metres: number) => 400 + sheetPoints(metres, 250);
    const y = 600;
    page.segments.push({ x0: x(0), y0: y, x1: x(20), y1: y });
    for (let metre = 0; metre <= 20; metre++) page.segments.push(tick({ x: x(metre), y }));
    for (const metre of [0, 5, 10, 20]) {
      const label = text(page, metre === 0 ? "0" : `${metre} m`, x(metre), y - 2, 10);
      if (alignment === "centre") label.x -= label.width / 2;
    }
    const scale = read(page);
    expect(scale).toMatchObject({ status: "verified", denominator: 250 });
    expect(scale.cotes.map(cote => [cote.value_m, cote.measured_m])).toEqual([[5, 5], [10, 10], [20, 20]]);
  });

  it("rejects contradictory values printed beside the same end tick in different alignments", () => {
    const page = sheet();
    cartouche(page, { scale: "1/100", format: "A0" });
    const start = 400, end = start + sheetPoints(6, 100), y = 600;
    page.segments.push({ x0: start, y0: y, x1: end, y1: y }, tick({ x: start, y }), tick({ x: end, y }));
    const zero = text(page, "0", start, y - 2);
    zero.x -= zero.width / 2;
    const centred = text(page, "6 m", end, y - 2);
    centred.x -= centred.width / 2;
    text(page, "7 m", end, y + 9);
    expect(read(page)).toMatchObject({ status: "unverified", denominator: null });
  });

  it("holds the scale for review when equally aligned marks imply different intervals", () => {
    const page = sheet();
    cartouche(page, { scale: "1/100", format: "A0" });
    const y = 600, first = 400, second = 405.3, fullMetre = 406 + sheetPoints(1, 100);
    page.segments.push({ x0: first, y0: y, x1: 500, y1: y });
    for (const x of [first, second, 406, fullMetre]) page.segments.push(tick({ x, y }));
    text(page, "0", first, y - 2, 10).width = 12;
    text(page, "1000 mm", second, y - 2, 10).width = 2 * (fullMetre - second);
    const scale = read(page);
    expect(scale).toMatchObject({ status: "unverified", reason: "dimension_mismatch", denominator: null });
    expect(scale.cotes.map(cote => cote.measured_m).sort()).toEqual([0.187, 1]);
  });

  it.each([
    ["4 m", "verified", [true, true, true]],
    ["5 m", "unverified", [true, false, true]],
  ] as const)("checks all intervals of a start-aligned scale bar labelled %s on its third tick", (third, status, consistent) => {
    const page = barPage([["0 m", 0], ["2 m", 2], [third, 4], ["6 m", 6]]);
    for (const label of page.texts.filter(value => /^\d m$/.test(value.str))) label.x += label.width / 2;
    const scale = read(page);
    expect(scale.status).toBe(status);
    expect(scale.cotes.map(cote => cote.consistent)).toEqual(consistent);
  });

  function barPage(graduations: ReadonlyArray<readonly [string, number]> = BAR, options: { denominator?: number; reversed?: boolean } = {}) {
    const page = sheet();
    cartouche(page, { scale: "1/100", format: "A0" });
    scaleBar(page, graduations, { x: 400, y: 600 }, options);
    return page;
  }

  it.each([1, 8, 9])("retains a reversed bar with %i zeroes and competing ticks on a dense sheet", (zeroes) => {
    const page = barPage(BAR, { reversed: true });
    const length = sheetPoints(6, 100);
    // A competing line sits closer to the 2 m label and wins its tick,
    // but does not reach the zero. It must not become a bar itself.
    const two = 400 + length / 3;
    page.segments.push({ x0: two - 20, y0: 597, x1: two + 20, y1: 597 },
      { x0: two, y0: 594, x1: two, y1: 600 });
    const expected = read(page);
    expect(expected.cotes.map(cote => cote.value_m)).toEqual([4, 6]);
    for (let i = 0; i < 550; i++) {
      const px = 400 + i % 4;
      page.segments.push({ x0: px, y0: 594, x1: px + 1, y1: 595 });
    }
    for (let i = 1; i < zeroes; i++) text(page, "0", 400, 900 + 20 * i);
    for (let i = 0; i < 140; i++) text(page, "1,23", 900, 600 + i);
    expect(read(page)).toEqual(expected);
  });

  it.each([
    ["a graduation off its tick (4 m drawn at 4.5 m)", barPage([["0 m", 0], ["2 m", 2], ["4 m", 4.5], ["6 m", 6]]), [[2, 2, true], [4, 4.5, false], [6, 6, true]]],
    ["a bar drawn at 1/50 under a 1/100 cartouche", barPage(BAR, { denominator: 50 }), [[2, 4, false], [4, 8, false], [6, 12, false]]],
  ])("leaves the page unverified for %s", (_name, page, graduations) => {
    const scale = read(page);
    expect(scale).toMatchObject({ status: "unverified", reason: "dimension_mismatch", denominator: null });
    expect(scale.cotes.map((cote) => [cote.value_m, cote.measured_m, cote.consistent])).toEqual(graduations);
  });

  it("still rejects the scale for an inconsistent cote beside a consistent bar", () => {
    const page = barPage();
    horizontalCote(page, "5,00", 5.5, { x: 400, y: 900 }, { denominator: 100 });
    const scale = read(page);
    expect(scale).toMatchObject({ status: "unverified", reason: "dimension_mismatch", denominator: null });
    expect(scale.cotes.map((cote) => [cote.text, cote.consistent])).toEqual([["5,00", false], ["0 m – 2 m", true], ["0 m – 4 m", true], ["0 m – 6 m", true]]);
  });

  it("reads a single number on a tick as a cote between the ends of its line, never as a one-graduation bar", () => {
    // A 6 m dimension line printed « 5,00 », a tick crossing its middle under the text.
    const page = sheet();
    cartouche(page, { scale: "1/100", format: "A0" });
    horizontalCote(page, "5,00", 6, { x: 400, y: 600 }, { denominator: 100 });
    const middle = 400 + sheetPoints(3, 100);
    page.segments.push({ x0: middle, y0: 597, x1: middle, y1: 603 });
    expect(read(page)).toMatchObject({ status: "unverified", reason: "dimension_mismatch",
      cotes: [{ text: "5,00", value_m: 5, measured_m: 6, consistent: false }] });
  });

  it("reads the numbers of a dimension chain whose origin is marked « 0 », centred between its ticks, as cotes, never as graduations", () => {
    // Ticks at 0, 2 and 5 m drawn at 1/200: « 0 » on the first tick, « 2,00 » centred over 0–2 m (14 pt from its
    // ticks, under 2 text heights), « 3,00 » over 2–5 m. Only a number within half a text height of a tick is a graduation.
    const page = sheet();
    cartouche(page, { scale: "1/100", format: "A0" });
    const x = (metres: number) => 400 + sheetPoints(metres, 200);
    page.segments.push({ x0: x(0), y0: 600, x1: x(5), y1: 600 }, ...[0, 2, 5].map((metres) => tick({ x: x(metres), y: 600 })));
    for (const [str, centre] of [["0", 0], ["2,00", 1], ["3,00", 3.5]] as const) {
      const entry = text(page, str, 0, 598);
      entry.x = x(centre) - entry.width / 2;
    }
    expect(read(page).cotes.map((cote) => cote.text)).toEqual(["2,00", "3,00"]);
  });

  it("never verifies a page by a second zero: a « 0,00 » extracted twice on a tick checks nothing", () => {
    // A 1/100 cartouche whose format (A1) is not the sheet's (A0): without a cote, no length. A 200 pt line, a
    // mark across its middle, and the same « 0,00 » twice on the mark.
    const page = sheet();
    cartouche(page, { scale: "1/100", format: "A1" });
    page.segments.push({ x0: 400, y0: 600, x1: 600, y1: 600 }, { x0: 500, y0: 594, x1: 500, y1: 606 });
    for (let copy = 0; copy < 2; copy += 1) {
      const entry = text(page, "0,00", 0, 598);
      entry.x = 500 - entry.width / 2;
    }
    expect(read(page)).toMatchObject({ status: "unverified", reason: "no_dimension_format_differs", denominator: null, cotes: [] });
  });

  it("reads cotes printed on the ticks of one line, without a « 0 », as cotes, never as a bar", () => {
    // A 6 m line ticked every 2 m (1/100), « 2,00 » and « 4,00 » centred on the 2 m and 4 m ticks: as a bar from
    // « 2,00 », 2 m between them would verify the page; as cotes, each against the whole line, both are inconsistent.
    const page = barPage([["2,00", 2], ["4,00", 4]]);
    const x = (metres: number) => 400 + sheetPoints(metres, 100);
    page.segments[0] = { x0: x(0), y0: 600, x1: x(6), y1: 600 };
    page.segments.push(tick({ x: x(0), y: 600 }), tick({ x: x(6), y: 600 }));
    expect(read(page)).toMatchObject({ status: "unverified", reason: "dimension_mismatch", cotes: [
      { text: "2,00", measured_m: 6, consistent: false }, { text: "4,00", measured_m: 6, consistent: false },
    ] });
  });

  it("gives the numbers of a bar it cannot read back to the cotes, so that an implausible bar hides no inconsistent cote", () => {
    // An 8 m line ticked at its ends (1/100), « 0 » and « 6,00 » centred on ticks at 3 m and 3.5 m: as a bar, 6 m
    // drawn 0.5 m is implausible; « 6,00 » is then a cote of the whole line, inconsistent.
    const page = barPage([["0", 3], ["6,00", 3.5]]);
    const x = (metres: number) => 400 + sheetPoints(metres, 100);
    page.segments[0] = { x0: x(0), y0: 600, x1: x(8), y1: 600 };
    page.segments.push(tick({ x: x(0), y: 600 }), tick({ x: x(8), y: 600 }));
    expect(read(page)).toMatchObject({ status: "unverified", reason: "dimension_mismatch", cotes: [{ text: "6,00", value_m: 6, measured_m: 8, consistent: false }] });
  });

  it("reads a bar drawn right to left, with a subdivided head and graduations that take the bar's unit (« 5 0 5 10 m »)", () => {
    const page = barPage([["5", -5], ["0", 0], ["5", 5], ["10 m", 10]], { reversed: true });
    expect(read(page)).toMatchObject({ status: "verified", reason: null, denominator: 100, cotes: [
      { text: "0 – 5", value_m: 5, measured_m: 5, consistent: true }, { text: "0 – 5", value_m: 5, measured_m: 5, consistent: true },
      { text: "0 – 10 m", value_m: 10, measured_m: 10, consistent: true },
    ] });
  });

  it("reads no bar whose graduations print no unit (millimetres, implausible), nor any of them as a cote", () => {
    expect(read(barPage([["0", 0], ["2", 2], ["4", 4], ["6", 6]]))).toMatchObject({ status: "format", denominator: 100, cotes: [] });
  });
});
