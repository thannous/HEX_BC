import { PDFDocument, PDFName, PDFNumber, clip, degrees, drawObject, endPath, lineTo, moveTo, popGraphicsState,
  pushGraphicsState, rectangle, stroke as paintStroke } from "pdf-lib";
import { createDrawnRunIndex } from "./drawn-run";
import { describe, expect, it } from "vitest";

import {
  DRAWN_STROKES_REFUSALS, readDrawnStrokes, readDrawnStrokesNow, type DrawnStrokes, type DrawnStrokesInput, type DrawnStrokesReading,
} from "@/lib/takeoff/plan-traces/drawn-strokes";

// The walker against operator lists written by hand in pdf.js's own form (the OPS table of the installed pdfjs-dist,
// a constructPath buffer of DrawOPS), so that each rule reads on its own: where a stroke lands on the visible page,
// which strokes are printed, and what the walk keeps of them.

const { OPS, getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");

/** An A4 page upright: pdf.js's viewport at scale 1 turns y down from the top. */
const A4 = { width: 595, height: 842 };
const UPRIGHT = [1, 0, 0, -1, 0, A4.height];

type Entry = [number, unknown[] | null];
const m = (x: number, y: number) => [0, x, y];
const l = (x: number, y: number) => [1, x, y];
const c = (...points: number[]) => [2, ...points];
const q = (...points: number[]) => [3, ...points];
const h = () => [4];
/** A path painted by `paint`, as pdf.js's evaluator hands it over. */
const path = (paint: number, ...drawing: number[][]): Entry => [OPS.constructPath, [paint, [new Float32Array(drawing.flat())], null]];
const stroke = (...drawing: number[][]) => path(OPS.stroke, ...drawing);
const op = (fn: number, ...args: unknown[]): Entry => [fn, args];

function input(entries: readonly Entry[], options: Partial<DrawnStrokesInput> = {}): DrawnStrokesInput {
  return {
    fnArray: entries.map(([fn]) => fn), argsArray: entries.map(([, args]) => args), ops: OPS,
    viewportTransform: UPRIGHT, pageSize: A4, hiddenLayers: new Set(), ...options,
  };
}

function read(entries: readonly Entry[], options: Partial<DrawnStrokesInput> = {}): DrawnStrokes {
  const reading = readDrawnStrokesNow(input(entries, options));
  if (reading.status !== "read") throw new Error("The page was refused.");
  return reading.strokes;
}

/** Each segment rounded to the hundredth, with its style. */
function segmentsOf(strokes: DrawnStrokes) {
  return Array.from({ length: strokes.count }, (_, index) => ({
    at: Array.from(strokes.segments.subarray(4 * index, 4 * index + 4), (value) => Math.round(value * 100) / 100),
    ...strokes.styles[strokes.styleOf[index]],
    subpath: strokes.subpathOf[index],
  }));
}

const total = (strokes: DrawnStrokes) => {
  let length = 0;
  for (let index = 0; index < strokes.count; index += 1) {
    const [x0, y0, x1, y1] = strokes.segments.subarray(4 * index, 4 * index + 4);
    length += Math.hypot(x1 - x0, y1 - y0);
  }
  return length;
};

describe("where a stroke lands on the visible page", () => {
  it("places a stroke in points of the page, y down, through the CTM that save, transform and restore carry", () => {
    const strokes = read([
      op(OPS.save), op(OPS.transform, 2, 0, 0, 2, 100, 100), stroke(m(0, 0), l(10, 0)), op(OPS.restore),
      stroke(m(0, 0), l(10, 0)),
    ]);
    expect(segmentsOf(strokes).map((segment) => segment.at)).toEqual([[100, 742, 120, 742], [0, 842, 10, 842]]);
  });

  it("draws a form at its matrix, gives the outer CTM back after it, and scales the line width with the CTM", () => {
    const strokes = read([
      op(OPS.setLineWidth, 0.5),
      op(OPS.paintFormXObjectBegin, [3, 0, 0, 3, 50, 0], [0, 0, 100, 100]),
      stroke(m(0, 0), l(0, 10)),
      op(OPS.paintFormXObjectEnd),
      stroke(m(0, 0), l(0, 10)),
    ]);
    expect(segmentsOf(strokes).map(({ at, width }) => ({ at, width }))).toEqual([
      { at: [50, 842, 50, 812], width: 1.5 },
      { at: [0, 842, 0, 832], width: 0.5 },
    ]);
  });

  it("follows the viewport of a page turned by /Rotate 90 or 270 and drawn at a UserUnit, as pdf.js places its points", async () => {
    const document = await PDFDocument.create();
    for (const rotation of [0, 90, 270]) {
      const page = document.addPage([600, 400]);
      page.setCropBox(10, 20, 500, 300);
      page.setRotation(degrees(rotation));
    }
    const large = document.addPage([600, 400]);
    large.node.set(PDFName.of("UserUnit"), PDFNumber.of(2));
    large.setRotation(degrees(90));
    const task = getDocument({ data: await document.save(), useSystemFonts: true });
    const pdf = await task.promise;
    try {
      for (let number = 1; number <= pdf.numPages; number += 1) {
        const page = await pdf.getPage(number);
        const viewport = page.getViewport({ scale: 1 });
        const strokes = read([op(OPS.setLineWidth, 1), stroke(m(110, 120), l(410, 220))],
          { viewportTransform: viewport.transform, pageSize: { width: viewport.width, height: viewport.height } });
        const [from, to] = [viewport.convertToViewportPoint(110, 120), viewport.convertToViewportPoint(410, 220)];
        const [segment] = segmentsOf(strokes);
        expect(segment.at[0]).toBeCloseTo(from[0], 2);
        expect(segment.at[1]).toBeCloseTo(from[1], 2);
        expect(segment.at[2]).toBeCloseTo(to[0], 2);
        expect(segment.at[3]).toBeCloseTo(to[1], 2);
        // A point of user space is UserUnit points of the sheet: the width grows with it.
        expect(segment.width).toBe(number === 4 ? 2 : 1);
      }
    } finally {
      await task.destroy();
    }
  });
});

describe("which strokes are printed", () => {
  const layer = (id: string) => op(OPS.beginMarkedContentProps, "OC", { type: "OCG", id });
  const end = op(OPS.endMarkedContent);
  const line = (y: number) => stroke(m(10, y), l(110, y));
  const rows = (strokes: DrawnStrokes) => segmentsOf(strokes).map(({ at }) => A4.height - at[1]);

  it("skips a stroke under a hidden layer, nested or not, and keeps the layer a printed stroke is drawn on in its style", () => {
    const strokes = read([
      layer("1R"), line(100), end,
      layer("2R"), line(200), layer("1R"), line(210), end, end,
      layer("1R"), layer("2R"), line(300), end, end,
      op(OPS.beginMarkedContent, "Artifact"), line(400), end,
      op(OPS.beginMarkedContentProps, "OC", { type: "OCMD", ids: ["1R", "2R"], policy: "AnyOn" }), line(500), end,
      op(OPS.beginMarkedContentProps, "OC", { type: "OCMD", ids: ["1R", "2R"], policy: "AllOn" }), line(510), end,
      op(OPS.beginMarkedContentProps, "OC", { type: "OCMD", expression: ["Not", "2R"] }), line(520), end,
    ], { hiddenLayers: new Set(["2R"]) });
    expect(rows(strokes)).toEqual([100, 400, 500, 520]);
    expect(segmentsOf(strokes).map((segment) => segment.layer)).toEqual(["1R", null, null, null]);
  });

  it("skips a stroke at CA 0, a transparent stroke colour, and what a group painted at ca 0 holds", () => {
    const strokes = read([
      op(OPS.save), op(OPS.setGState, [["CA", 0]]), line(100), op(OPS.restore),
      op(OPS.save), op(OPS.setGState, [["CA", 0.4]]), line(200), op(OPS.restore),
      op(OPS.save), op(OPS.setStrokeTransparent), line(300), op(OPS.setStrokeRGBColor, "#2176D2"), line(310), op(OPS.restore),
      op(OPS.save), op(OPS.setGState, [["ca", 0]]), op(OPS.beginGroup, { needsIsolation: true, isolated: true }), line(400), op(OPS.endGroup), op(OPS.restore),
      op(OPS.beginGroup, { smask: {} }), line(500), op(OPS.endGroup),
    ]);
    expect(rows(strokes)).toEqual([200, 310]);
    expect(segmentsOf(strokes)[1].color).toBe("#2176d2");
  });

  it("measures the stroking paints only: a fill alone is no line, a fill and stroke is", () => {
    const square = [m(10, 10), l(50, 10), l(50, 50), l(10, 50), h()];
    const strokes = read([path(OPS.fill, ...square), path(OPS.fillStroke, ...square), path(OPS.endPath, m(0, 0), l(100, 100))]);
    expect(strokes.count).toBe(4);
    expect(total(strokes)).toBeCloseTo(160, 6);
  });
});

describe("what the walk keeps of a stroke", () => {
  it("says whether a stroke is dashed, from setDash or from a graphics state, and a solid pattern resets it", () => {
    const strokes = read([
      op(OPS.setDash, [3, 2], 0), stroke(m(0, 100), l(50, 100)),
      op(OPS.setDash, [], 0), stroke(m(0, 200), l(50, 200)),
      op(OPS.setGState, [["D", [[6, 3], 0]]]), stroke(m(0, 300), l(50, 300)),
    ]);
    expect(segmentsOf(strokes).map((segment) => segment.dashed)).toEqual([true, false, true]);
    expect(strokes.styles).toHaveLength(2);
  });

  it("flattens a cubic and a quadratic curve as the server does, ends exact and length within a percent of the arc", () => {
    const k = 0.5522847498 * 100;
    const strokes = read([stroke(m(200, 300), c(200, 300 + k, 300 - k, 400, 300, 400)), stroke(m(0, 0), q(50, 100, 100, 0))]);
    const [arc, parabola] = [0, 1].map((subpath) => segmentsOf(strokes).filter((segment) => segment.subpath === subpath + 1));
    expect(arc.length).toBeGreaterThanOrEqual(2);
    expect(arc.length).toBeLessThanOrEqual(16);
    expect(arc[0].at.slice(0, 2)).toEqual([200, 542]);
    expect(arc.at(-1)!.at.slice(2)).toEqual([300, 442]);
    const arcLength = arc.reduce((sum, { at }) => sum + Math.hypot(at[2] - at[0], at[3] - at[1]), 0);
    expect(Math.abs(arcLength - (Math.PI / 2) * 100) / ((Math.PI / 2) * 100)).toBeLessThan(0.01);
    expect(parabola.at(-1)!.at.slice(2)).toEqual([100, 842]);
  });

  it("numbers each subpath, closes a closed one back to its start, and lets a lineTo after a close start a new one", () => {
    const strokes = read([stroke(m(10, 10), l(20, 10), l(20, 20), h(), l(30, 30), m(100, 100), l(110, 100))]);
    expect(segmentsOf(strokes).map(({ at, subpath }) => ({ at, subpath }))).toEqual([
      { at: [10, 832, 20, 832], subpath: 1 }, { at: [20, 832, 20, 822], subpath: 1 }, { at: [20, 822, 10, 832], subpath: 1 },
      { at: [10, 832, 30, 812], subpath: 2 }, { at: [100, 742, 110, 742], subpath: 3 },
    ]);
  });

  it("cuts a stroke at the edge of the page and drops one wholly outside it", () => {
    const strokes = read([stroke(m(-100, 100), l(100, 100)), stroke(m(-100, 200), l(-10, 200)), stroke(m(500, 900), l(700, 900))]);
    expect(segmentsOf(strokes).map(({ at }) => at)).toEqual([[0, 742, 100, 742]]);
  });
});

describe("what a PDF clip path leaves selectable", () => {
  const box = (x: number, x1: number, paint = Number(OPS.endPath)) =>
    path(paint, m(x, 100), l(x1, 100), l(x1, 300), l(x, 300), h());
  const across = (y: number) => stroke(m(0, y), l(450, y));

  it.each([OPS.clip, OPS.eoClip])("cuts at a saved window and leaves no line outside it (%i)", mode => {
    const strokes = read([op(OPS.save), op(mode), box(100, 300), across(200), across(350), op(OPS.restore), across(400)]);
    expect(segmentsOf(strokes).map(s => s.at)).toEqual([[100, 642, 300, 642], [0, 442, 450, 442]]);
    expect(createDrawnRunIndex(strokes).pick({ x: 340, y: 642 }, 1)).toBeNull();
  });

  it("uses the previous clip to paint a new clipping path, and the transformed bounds thereafter", () => {
    const strokes = read([op(OPS.save), op(OPS.transform, 1, 0, 0, 1, 40, 0), op(OPS.clip),
      path(OPS.stroke, m(50, 100), l(250, 100), l(150, 300), h()), across(190), op(OPS.restore), across(410)]);
    expect(segmentsOf(strokes).map(s => s.at)).toEqual([
      [90, 742, 290, 742], [290, 742, 190, 542], [190, 542, 90, 742],
      [90, 652, 290, 652], [0, 432, 450, 432],
    ]);
  });

  it("intersects nested windows and splits a path which leaves the window before returning", () => {
    const strokes = read([op(OPS.clip), box(100, 300), op(OPS.save), op(OPS.eoClip), box(50, 200),
      stroke(m(120, 200), l(310, 200), l(310, 210), l(120, 210)), op(OPS.restore), across(280)]);
    const parts = segmentsOf(strokes);
    expect(parts.map(s => s.at)).toEqual([[120, 642, 200, 642], [200, 632, 120, 632], [100, 562, 300, 562]]);
    expect(parts[0].subpath).not.toBe(parts[1].subpath);
  });

  it.each([true, false])("does not bridge three clipped intervals, including at a printed vertex (%s)", vertex => {
    const strokes = read([100, 124, 148].flatMap(x => [
      op(OPS.save), op(OPS.clip), box(x, x + 20),
      vertex ? stroke(m(5, 200), l(x, 200), l(x + 20, 200), l(530, 200)) : across(200), op(OPS.restore),
    ]));
    expect(Array.from(strokes.clippedEnds ?? []).slice(0, 3)).toEqual([3, 3, 3]);
    const index = createDrawnRunIndex(strokes);
    for (const x of [110, 134, 158]) expect(index.pick({ x, y: 642 }, 1)).toMatchObject({ length: 20, bridges: 0 });
  });

  it("keeps exactly the visible part of a 400 pt stroke on a real PDF, including a fully masked line", async () => {
    const document = await PDFDocument.create();
    const page = document.addPage([A4.width, A4.height]);
    page.pushOperators(pushGraphicsState(), rectangle(100, 350, 200, 100), clip(), endPath(),
      moveTo(50, 400), lineTo(450, 400), paintStroke(), moveTo(50, 500), lineTo(450, 500), paintStroke(), popGraphicsState());
    const task = getDocument({ data: await document.save(), verbosity: 0 });
    try {
      const sheet = await (await task.promise).getPage(1);
      const list = await sheet.getOperatorList();
      const result = readDrawnStrokesNow({ ...input([]), fnArray: list.fnArray, argsArray: list.argsArray });
      if (result.status !== "read") throw new Error("Page refusée");
      const index = createDrawnRunIndex(result.strokes);
      expect(index.pick({ x: 200, y: 442 }, 1)?.length).toBe(200);
      expect(index.pick({ x: 200, y: 342 }, 1)).toBeNull();
    } finally {
      await task.destroy();
    }
  });
});

describe("what a form's box clips", () => {
  const box = (...values: number[]) => new Float32Array(values);
  const form = (matrix: number[] | null, bbox: Float32Array | null) => op(OPS.paintFormXObjectBegin, matrix && new Float32Array(matrix), bbox);
  const end = () => op(OPS.paintFormXObjectEnd);

  it("cuts a line to its form's BBox: only the visible part is followed, and the outer drawing is clipped no more after it", () => {
    const strokes = read([
      form(null, box(0, 0, 100, 100)), stroke(m(0, 50), l(500, 50)), stroke(m(200, 20), l(300, 20)), end(),
      stroke(m(200, 20), l(300, 20)),
    ]);
    // The line of 500 points shows 100 of them; the one wholly outside the box is dropped, and kept once the form ends.
    expect(segmentsOf(strokes).map(({ at }) => at)).toEqual([[0, 792, 100, 792], [200, 822, 300, 822]]);
  });

  it("keeps the pieces of a stroke the box cuts in two apart, nothing laid along the edge between them", () => {
    const strokes = read([form(null, box(0, 0, 100, 100)), stroke(m(10, 10), l(200, 10), l(200, 90), l(10, 90)), end()]);
    const segments = segmentsOf(strokes);
    expect(segments.map(({ at }) => at)).toEqual([[10, 832, 100, 832], [100, 752, 10, 752]]);
    expect(segments[0].subpath).not.toBe(segments[1].subpath);
    expect(total(strokes)).toBeCloseTo(180, 3);
  });

  it("clips a nested form to both boxes, and its parent to its own once the inner one ends", () => {
    const strokes = read([
      form([1, 0, 0, 1, 0, 0], box(0, 0, 300, 300)),
      form([1, 0, 0, 1, 50, 0], box(0, 0, 100, 100)), stroke(m(-50, 50), l(500, 50)), end(),
      stroke(m(0, 20), l(500, 20)),
      end(),
    ]);
    expect(segmentsOf(strokes).map(({ at }) => at)).toEqual([[50, 792, 150, 792], [0, 822, 300, 822]]);
  });

  it("clips a form drawn inside a transformed and turned form by its box as placed on the page", () => {
    // Scaled by 2 from (300, 100), then a form turned a quarter: its box 100 × 50 stands from x 200 to 300 and y 100 to 300.
    const strokes = read([
      op(OPS.save), op(OPS.transform, 2, 0, 0, 2, 300, 100),
      form([0, 1, -1, 0, 0, 0], box(0, 0, 100, 50)), stroke(m(-20, 25), l(200, 25)), end(),
      op(OPS.restore),
    ]);
    expect(segmentsOf(strokes).map(({ at }) => at)).toEqual([[250, 742, 250, 542]]);
  });

  it("clips a transparency group's form by the box the group carries, in the space of its matrix", () => {
    const strokes = read([
      op(OPS.beginGroup, { matrix: [1, 0, 0, 1, 200, 0], bbox: box(0, 0, 100, 100), needsIsolation: false }),
      form([1, 0, 0, 1, 200, 0], null), stroke(m(0, 50), l(500, 50)), end(),
      op(OPS.endGroup),
    ]);
    expect(segmentsOf(strokes).map(({ at }) => at)).toEqual([[200, 792, 300, 792]]);
  });

  it("reads the box of a form and of a transparency group as pdf.js hands them over from a real PDF", async () => {
    const document = await PDFDocument.create();
    const page = document.addPage([A4.width, A4.height]);
    const formOf = (content: string, extra: Record<string, unknown>) => document.context.register(document.context.stream(content,
      { Type: "XObject", Subtype: "Form", BBox: [0, 0, 100, 100], ...extra }));
    const plain = page.node.newXObject("Fm", formOf("0 50 m 500 50 l S", {}));
    const group = page.node.newXObject("Gp", formOf("0 20 m 500 20 l S", {
      Matrix: [1, 0, 0, 1, 200, 0], Group: document.context.obj({ S: "Transparency" }) }));
    page.pushOperators(pushGraphicsState(), drawObject(plain), popGraphicsState(), pushGraphicsState(), drawObject(group), popGraphicsState());
    const task = getDocument({ data: await document.save(), useSystemFonts: true, verbosity: 0 });
    try {
      const pdfPage = await (await task.promise).getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const list = await pdfPage.getOperatorList();
      const reading = readDrawnStrokesNow({ fnArray: list.fnArray, argsArray: list.argsArray, ops: OPS, viewportTransform: viewport.transform,
        pageSize: { width: viewport.width, height: viewport.height }, hiddenLayers: new Set() });
      if (reading.status !== "read") throw new Error("The page was refused.");
      expect(segmentsOf(reading.strokes).map(({ at }) => at)).toEqual([[0, 792, 100, 792], [200, 822, 300, 822]]);
    } finally {
      await task.destroy();
    }
  });
});

describe("the bounds of the walk", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, index) => stroke(m(10, 10 + index), l(100, 10 + index)));

  it("stops past its bound of segments and says the page is too dense, keeping nothing", () => {
    expect(readDrawnStrokesNow(input(lines(10), { maxSegments: 10 })).status).toBe("read");
    expect(readDrawnStrokesNow(input(lines(11), { maxSegments: 10 }))).toEqual({ status: "too_dense", refusal: DRAWN_STROKES_REFUSALS.tooDense, limit: 10 });
  });

  it("gives the event loop back between slices of a long walk and reads the same strokes as the walk at once", async () => {
    let clock = 0, pauses = 0;
    const entries = lines(20_000);
    const sliced = await readDrawnStrokes(input(entries), {
      sliceMs: 5, now: () => (clock += 1), pause: async () => { pauses += 1; },
    });
    expect(pauses).toBeGreaterThan(0);
    const whole: DrawnStrokesReading = readDrawnStrokesNow(input(entries));
    expect(sliced).toEqual(whole);
  });

  it("stops when its signal is aborted: the estimator left the page", async () => {
    const controller = new AbortController();
    const reading = readDrawnStrokes(input(lines(20_000)), {
      sliceMs: 0, signal: controller.signal, pause: async () => controller.abort(new Error("page quittée")),
    });
    await expect(reading).rejects.toThrow("page quittée");
  });
});
