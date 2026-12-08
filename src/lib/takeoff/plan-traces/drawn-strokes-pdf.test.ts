import { readFile } from "node:fs/promises";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { fictionalCases, type FictionalCase } from "@/lib/takeoff/bench/fictional-plans/cases";
import { FICTIONAL_PLANS_CONTROL_FILE, FICTIONAL_PLANS_DIRECTORY, FICTIONAL_PLANS_SEED, type FictionalControl } from "@/lib/takeoff/bench/fictional-plans/dataset";
import { toPaper, type Pipe } from "@/lib/takeoff/bench/fictional-plans/model";
import { OVERVIEW_DETAIL_PLANS } from "@/lib/takeoff/bench/fictional-plans/overview-detail";
import { PT_PER_MM } from "@/lib/takeoff/bench/fictional-plans/sheet";
import { createDrawnRunIndex, type DrawnRun, type DrawnRunIndex } from "@/lib/takeoff/plan-traces/drawn-run";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { readPageDrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes-pdf";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import { MM_PER_POINT, polylineLength } from "@/lib/takeoff/vectors/geometry";

// End to end on the fictional plumbing set (TI-747, TI-699): the committed PDFs, opened by pdf.js (the legacy build,
// as Node needs; the browser hands the adapter the modern one), read by the adapter and the walker, picked by the run
// index; checked against the server's own reading of the same pages and against the truth the generator computed
// from its model before drawing them.

const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const ROOT = path.resolve(FICTIONAL_PLANS_DIRECTORY);
const OVERVIEW_DETAIL_DIRECTORY = path.join(ROOT, "ti-699-ensemble-detail");
const SPAWN = { timeout: 60_000 } as const;

type Opened = { strokes: DrawnStrokes; index: DrawnRunIndex };

async function open(bytes: Uint8Array, hide: readonly string[] = []): Promise<Opened> {
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const config = await pdf.getOptionalContentConfig();
    for (const [id, group] of config) if (hide.includes(String(group.name))) config.setVisibility(id, false);
    const reading = await readPageDrawnStrokes(pdfjs, page, { optionalContent: config });
    if (reading.status !== "read") throw new Error("The page was refused.");
    return { strokes: reading.strokes, index: createDrawnRunIndex(reading.strokes) };
  } finally {
    await task.destroy();
  }
}

function strokedLength(strokes: DrawnStrokes) {
  let length = 0;
  for (let segment = 0; segment < strokes.count; segment += 1) {
    const [x0, y0, x1, y1] = strokes.segments.subarray(4 * segment, 4 * segment + 4);
    length += Math.hypot(x1 - x0, y1 - y0);
  }
  return length;
}

const metres = (points: number, scale: number) => (points * MM_PER_POINT * scale) / 1000;

let control: FictionalControl;
const cases = new Map(fictionalCases(FICTIONAL_PLANS_SEED).map((entry) => [entry.slug, entry]));
const raw = (document: string) => readFile(path.join(ROOT, "raw", `${document}.pdf`));

beforeAll(async () => {
  control = JSON.parse(await readFile(path.join(ROOT, FICTIONAL_PLANS_CONTROL_FILE), "utf8")) as FictionalControl;
});

function sheet(slug: string) {
  const entry = control.cases.find((candidate) => candidate.case === slug);
  const model = cases.get(slug);
  if (!entry || !model) throw new Error(`The set has no sheet « ${slug} ».`);
  return { entry, model };
}

/**
 * Every distinct run met along a pipe's axis: a pick every 3 pt along each of its segments, on the drawn strokes of its
 * colour. A run is known by its two ends and its length, so the two pieces of one segment cut by a tee stay two.
 */
function runsAlong(opened: Opened, model: FictionalCase, pipe: Pipe): DrawnRun[] {
  const view = model.views.find((candidate) => candidate.name === pipe.view)!;
  const height = opened.strokes.pageSize.height;
  const toPage = (vertex: readonly [number, number]) => {
    const [x, y] = toPaper(view, vertex);
    return { x: x * PT_PER_MM, y: height - y * PT_PER_MM };
  };
  const found = new Map<string, DrawnRun>();
  for (const line of pipe.runs) {
    for (let k = 1; k < line.length; k += 1) {
      const [a, b] = [toPage(line[k - 1]), toPage(line[k])];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      for (let along = 1.5; along < length; along += 3) {
        const run = opened.index.pick({ x: a.x + ((b.x - a.x) * along) / length, y: a.y + ((b.y - a.y) * along) / length }, 0.5);
        if (!run || run.style.color !== pipe.color.toLowerCase()) continue;
        const [first, last] = [run.points[0], run.points[run.points.length - 1]].map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).sort();
        found.set(`${first}|${last}|${run.length.toFixed(1)}`, run);
      }
    }
  }
  return [...found.values()];
}

describe("the strokes read in the browser, against the server's reading of the same page", () => {
  it("strokes as much length as the server extractor on every fictional plan, to a hundredth of a percent", SPAWN, async () => {
    const files = [
      ...control.cases.map((entry) => path.join(ROOT, "raw", `${entry.document}.pdf`)),
      ...Object.values(OVERVIEW_DETAIL_PLANS.sheets).map((entry) => path.join(OVERVIEW_DETAIL_DIRECTORY, entry.fileName)),
    ];
    for (const file of files) {
      const bytes = await readFile(file);
      const { strokes } = await open(bytes);
      const server = await extractVectorPage(new Uint8Array(bytes), 1);
      const serverLength = server.paths.reduce((sum, entry) => sum + polylineLength(server.points, entry.start, entry.count), 0);
      expect(strokes.pageSize).toEqual({ width: server.width, height: server.height });
      // The server keeps points to the hundredth of a point; this reading keeps them in single precision.
      expect(Math.abs(strokedLength(strokes) - serverLength) / serverLength, path.basename(file)).toBeLessThan(1e-4);
    }
  });

  it("leaves out the strokes of a layer the viewer hides, and names the layer of those it shows", SPAWN, async () => {
    const { entry } = sheet("calques");
    const bytes = await raw(entry.document);
    const blue = (strokes: DrawnStrokes) => strokes.styles.filter((style) => style.color === "#2176d2");
    const shown = await open(bytes);
    expect(blue(shown.strokes).length).toBeGreaterThan(0);
    expect(blue(shown.strokes).every((style) => style.layer !== null)).toBe(true);
    const hidden = await open(bytes, ["PLB-EF"]);
    // The pipes and their legend sample, drawn on that layer, are gone; nothing else is.
    expect(blue(hidden.strokes)).toEqual([]);
    expect(hidden.strokes.count).toBeLessThan(shown.strokes.count);
  });
});

describe("a click on a pipe of a fictional plan, against the truth computed before it was drawn", () => {
  it("takes a whole pipe of the overview-detail pair at its computed length, and an L through its bend as its two pieces", SPAWN, async () => {
    const truth = JSON.parse(await readFile(path.join(OVERVIEW_DETAIL_DIRECTORY, "truth.json"), "utf8")) as typeof OVERVIEW_DETAIL_PLANS;
    for (const [name, sheetOf] of Object.entries(truth.sheets)) {
      const opened = await open(await readFile(path.join(OVERVIEW_DETAIL_DIRECTORY, sheetOf.fileName)));
      const ppm = (1000 / sheetOf.denominator) * PT_PER_MM;
      const at = ([x, y]: readonly [number, number]) => ({ x: sheetOf.offset[0] + x * ppm, y: opened.strokes.pageSize.height - (sheetOf.offset[1] + y * ppm) });
      const middle = (run: { from: readonly [number, number]; to: readonly [number, number] }) => at([(run.from[0] + run.to[0]) / 2, (run.from[1] + run.to[1]) / 2]);
      for (const [key, run] of Object.entries(truth.runs)) {
        if (run.sheet !== "both" && run.sheet !== name) continue;
        const picked = opened.index.pick(middle(run), 1);
        expect(picked, `${name} ${key}`).not.toBeNull();
        // The return and the riser meet at a bend (2, 4): one run, their two lengths.
        const expected = key === "return" || key === "riser" ? truth.runs.return.length_m + truth.runs.riser.length_m : run.length_m;
        expect(metres(picked!.length, sheetOf.denominator), `${name} ${key}`).toBeCloseTo(expected, 2);
        expect(picked!.ends, `${name} ${key}`).toEqual({ start: "free", end: "free" });
      }
    }
  });

  it("takes a pipe outside the truth's list, a single run, at the length the control file gives it", SPAWN, async () => {
    for (const slug of ["hors-liste", "leurres"]) {
      const { entry, model } = sheet(slug);
      const [outside] = entry.outside_truth;
      const pipe = model.pipes.find((candidate) => candidate.label === outside.label)!;
      const opened = await open(await raw(entry.document));
      const runs = runsAlong(opened, model, pipe);
      expect(runs, slug).toHaveLength(1);
      expect(metres(runs[0].length, model.views[0].scale), slug).toBeCloseTo(outside.length_m, 2);
      expect(runs[0].ends).toEqual({ start: "free", end: "free" });
    }
  });

  it("adds up the pieces of every network, cut at their tees, to the length of the truth, drawn solid, dashed by the PDF or dash by dash, or in five strokes", SPAWN, async () => {
    // The truth is per network (a key: network, material, diameter): the pieces between its junctions, each taken by
    // a click, add up to it. Its length rounds to the millimetre; the strokes to a thousandth of a point.
    for (const slug of ["temoin", "pointilles", "tubes-calorifuges"]) {
      const { entry, model } = sheet(slug);
      const opened = await open(await raw(entry.document));
      for (const length of entry.lengths) {
        const pipe = model.pipes.find((candidate) => candidate.key?.network === length.network && `DN ${candidate.key.dn}` === length.dn)!;
        const runs = runsAlong(opened, model, pipe);
        const scale = model.views.find((view) => view.name === pipe.view)!.scale;
        const total = runs.reduce((sum, run) => sum + metres(run.length, scale), 0);
        expect(total, `${slug} ${length.network} ${length.dn}: ${runs.length} pieces`).toBeCloseTo(length.length_m, 2);
        // A network of one polyline is one piece; one that branches, more: each stops at a tee, none runs across one.
        if (pipe.runs.length === 1) expect(runs, `${slug} ${length.network} ${length.dn}`).toHaveLength(1);
        else expect(runs.length, `${slug} ${length.network} ${length.dn}`).toBeGreaterThan(pipe.runs.length);
        if (length.style === "drawn_dash") expect(runs.some((run) => run.bridges > 0)).toBe(true);
      }
    }
  });
});
