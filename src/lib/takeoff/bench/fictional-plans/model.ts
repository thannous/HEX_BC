import type { AirNetworkCode, MaterialCode, NetworkCode } from "@/lib/takeoff/trade-keys";
import { PT_PER_MM, type Pt, type Sheet, type Stroke } from "@/lib/takeoff/bench/fictional-plans/sheet";

// The model of a fictional plumbing plan (TI-747) and how it is drawn. A pipe is its axis, in metres on site, inside
// a view that has one scale; the reference length of a truth key is the sum of its axis segments, computed here
// from the model and never from the drawing. The drawing then puts that axis on paper in one of the ways a drawing
// tool exports a pipe: one stroke, a dash pattern, dashes drawn one by one, a stroke over a stroke, two edges
// around a tinted core, or a closed outline over a filled polygon.

/** A part of the sheet drawn at one scale: `origin` is where the point (0, 0) of its metres lies on paper. */
export type PlanView = { name: string; scale: number; origin: Pt; frame: readonly [number, number, number, number] };

export const PIPE_STYLES = ["solid", "pdf_dash", "drawn_dash", "cased", "edges_and_core", "outline_and_fill", "insulated_five_strokes",
  "edges_and_joints", "edges_and_axis"] as const;
export type PipeStyle = (typeof PIPE_STYLES)[number];

/** A label of a pipe: along its run, above or below it (to its left or right on a vertical run), or at the end of a leader. */
export type PipeTag =
  | { kind: "inline"; at: Pt; side: 1 | -1; vertical?: boolean }
  | { kind: "leader"; to: Pt; text: Pt };

export type TruthKey = { network: NetworkCode; material: MaterialCode; dn: number };

/**
 * An air duct (lot 1 of the air ducts): no truth key, its length is evidence only, checked against the control file
 * (dataset.ts `ducts`). Its section as a label prints it (« 400x200 », « Ø 250 »).
 */
export type DuctKey = { network: AirNetworkCode; section: string };

export type Pipe = {
  /** What the sheet prints on its labels (« EF - cuivre DN 22 »). */
  label: string;
  /** Its truth key; null when the pipe is no line of the truth (a network outside the list, an existing pipe). */
  key: TruthKey | null;
  /** Said in the control file of a pipe without key: what the reading should do with it. */
  expected?: string;
  /** An air duct's network and section: its length goes to the control file's ducts, never to the truth. */
  duct?: DuctKey;
  /** Metres left undrawn at the start of the first run: a branch drawn from the main's edge, measured from its axis. */
  drawnFrom?: number;
  /** Its row of the legend: the code and what it means. Pipes of one code share a row. */
  legend: { code: string; description: string };
  /** Labels of the pipes of another network it is meant to start on (a return loop on the end of its main). */
  connects?: string[];
  color: string;
  /** Stroke width in points; for a band (edges or outline), the width of the band. */
  width: number;
  style: PipeStyle;
  view: string;
  /** Axis polylines, in metres. */
  runs: Pt[][];
  tags: PipeTag[];
};

export const TAG_SIZE = 7;
const INK = "#1c1c1c";
const LEADER: Stroke = { color: INK, width: 0.4 };
/** Dashes of a hidden line as a drawing tool plots them: 3.175 mm drawn, 1.5875 mm left blank. */
export const DASH_MM = { dash: 3.175, gap: 1.5875 } as const;

export function distance(a: Pt, b: Pt) {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** Length of axis polylines, in their own unit. */
export function axisLength(runs: ReadonlyArray<readonly Pt[]>) {
  let total = 0;
  for (const run of runs) for (let index = 1; index < run.length; index += 1) total += distance(run[index - 1], run[index]);
  return total;
}

/** A point of a view, from metres to paper millimetres. */
export function toPaper(view: PlanView, [x, y]: Pt): Pt {
  return [view.origin[0] + (x * 1000) / view.scale, view.origin[1] + (y * 1000) / view.scale];
}

/** A colour mixed with white: `share` of white, 0 to 1. */
export function tint(color: string, share: number) {
  const channels = [1, 3, 5].map((start) => Number.parseInt(color.slice(start, start + 2), 16));
  return `#${channels.map((channel) => Math.round(channel + (255 - channel) * share).toString(16).padStart(2, "0")).join("")}`;
}

/** The polyline at `offset` millimetres to the left of a polyline, its corners mitred. */
function offsetPolyline(line: readonly Pt[], offset: number): Pt[] {
  const normals = line.slice(1).map((vertex, index): Pt => {
    const length = distance(line[index], vertex);
    return [-(vertex[1] - line[index][1]) / length, (vertex[0] - line[index][0]) / length];
  });
  return line.map(([x, y], index) => {
    const before = normals[Math.max(0, index - 1)], after = normals[Math.min(normals.length - 1, index)];
    const reach = offset / (1 + before[0] * after[0] + before[1] * after[1]);
    return [x + (before[0] + after[0]) * reach, y + (before[1] + after[1]) * reach];
  });
}

/** A duct's joints (its sections' flanges), one every JOINT_PT points of paper along each segment, away from its corners. */
const JOINT_PT = 15;

function ductJoints(line: readonly Pt[], band: number): Array<[Pt, Pt]> {
  const joints: Array<[Pt, Pt]> = [];
  for (let index = 1; index < line.length; index += 1) {
    const from = line[index - 1], to = line[index], length = distance(from, to);
    const ux = (to[0] - from[0]) / length, uy = (to[1] - from[1]) / length;
    for (let along = JOINT_PT; along < length - band; along += JOINT_PT) {
      const [x, y] = [from[0] + ux * along, from[1] + uy * along];
      joints.push([[x - uy * band / 2, y + ux * band / 2], [x + uy * band / 2, y - ux * band / 2]]);
    }
  }
  return joints;
}

/** The two ends of a band across its axis polyline. */
function bandCaps(line: readonly Pt[], band: number): Array<[Pt, Pt]> {
  const left = offsetPolyline(line, band / 2), right = offsetPolyline(line, -band / 2);
  return [[left[0], right[0]], [left[left.length - 1], right[right.length - 1]]];
}

/** Dashes along one segment, a dash at each end: `count` dashes of the nominal length fill it with the nominal gaps. */
function dashes(from: Pt, to: Pt): Array<[Pt, Pt]> {
  const length = distance(from, to);
  const count = Math.max(1, Math.round((length + DASH_MM.gap) / (DASH_MM.dash + DASH_MM.gap)));
  const dash = (length - (count - 1) * DASH_MM.gap) / count;
  const at = (along: number): Pt => [from[0] + ((to[0] - from[0]) * along) / length, from[1] + ((to[1] - from[1]) * along) / length];
  return Array.from({ length: count }, (_, index) => [at(index * (dash + DASH_MM.gap)), at(index * (dash + DASH_MM.gap) + dash)]);
}

/** One axis polyline, in paper millimetres, drawn in the pipe's style. */
export function drawAxis(sheet: Sheet, line: readonly Pt[], pipe: Pick<Pipe, "color" | "width" | "style">) {
  const stroke: Stroke = { color: pipe.color, width: pipe.width };
  const band = pipe.width / PT_PER_MM;
  switch (pipe.style) {
    case "solid":
      sheet.polyline(line, stroke);
      break;
    case "pdf_dash":
      sheet.polyline(line, { ...stroke, dash: [DASH_MM.dash * PT_PER_MM, DASH_MM.gap * PT_PER_MM] });
      break;
    case "drawn_dash":
      for (let index = 1; index < line.length; index += 1) sheet.polylines(dashes(line[index - 1], line[index]), stroke);
      break;
    case "cased":
      sheet.polyline(line, stroke);
      sheet.polyline(line, { color: tint(pipe.color, 0.6), width: pipe.width / 2 });
      break;
    case "edges_and_core":
      sheet.polyline(line, { color: tint(pipe.color, 0.6), width: pipe.width });
      sheet.polyline(offsetPolyline(line, band / 2), { color: pipe.color, width: 0.5 });
      sheet.polyline(offsetPolyline(line, -band / 2), { color: pipe.color, width: 0.5 });
      break;
    case "insulated_five_strokes": {
      // At 1:50 the 30 mm jacket on each side occupies 0.6 mm on paper.
      sheet.polyline(line, { color: pipe.color, width: 0.45 });
      for (const side of [-1, 1]) {
        sheet.polyline(offsetPolyline(line, side * band / 2), { color: pipe.color, width: 0.35 });
        sheet.polyline(offsetPolyline(line, side * (band / 2 + 0.6)), { color: pipe.color, width: 0.22 });
      }
      break;
    }
    case "outline_and_fill":
      sheet.polygon([...offsetPolyline(line, band / 2), ...offsetPolyline(line, -band / 2).reverse()],
        { fill: tint(pipe.color, 0.6), stroke: { color: pipe.color, width: 0.5 } });
      break;
    case "edges_and_joints":
      // An air duct seen from above: its two edges, its ends and a joint at each flange.
      sheet.polylines([offsetPolyline(line, band / 2), offsetPolyline(line, -band / 2), ...bandCaps(line, band), ...ductJoints(line, band)],
        { color: pipe.color, width: 0.5 });
      break;
    case "edges_and_axis":
      // A round duct: its two edges and its axis, dash-dotted in a finer pen.
      sheet.polylines([offsetPolyline(line, band / 2), offsetPolyline(line, -band / 2)], { color: pipe.color, width: 0.5 });
      sheet.polyline(line, { color: pipe.color, width: 0.25, dash: [6, 2, 1, 2] });
      break;
  }
}

function drawTag(sheet: Sheet, view: PlanView, pipe: Pipe, tag: PipeTag) {
  const gap = 1.1 + pipe.width / PT_PER_MM / 2;
  // The height of the capitals, which is what stands between a baseline under a pipe and that pipe.
  const capitals = (0.72 * TAG_SIZE) / PT_PER_MM;
  if (tag.kind === "inline") {
    const [x, y] = toPaper(view, tag.at);
    if (tag.vertical) sheet.text(pipe.label, [tag.side > 0 ? x + gap + capitals : x - gap, y], TAG_SIZE, { align: "center", angle: 90 });
    else sheet.text(pipe.label, [x, tag.side > 0 ? y + gap : y - gap - capitals], TAG_SIZE, { align: "center" });
    return;
  }
  const tip = toPaper(view, tag.to), text = toPaper(view, tag.text);
  const width = sheet.textWidth(pipe.label, TAG_SIZE);
  sheet.text(pipe.label, text, TAG_SIZE);
  const start: Pt = [tip[0] < text[0] ? text[0] - 0.8 : text[0] + width + 0.8, text[1] + capitals / 2];
  sheet.line(start, tip, LEADER);
}

export function drawPipe(sheet: Sheet, view: PlanView, pipe: Pipe) {
  pipe.runs.forEach((run, index) => {
    let drawn = run;
    if (index === 0 && pipe.drawnFrom) {
      const [from, to] = run, share = pipe.drawnFrom / distance(from, to);
      drawn = [[from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share], ...run.slice(1)];
    }
    drawAxis(sheet, drawn.map((vertex) => toPaper(view, vertex)), pipe);
  });
}

export function drawPipeTags(sheet: Sheet, view: PlanView, pipe: Pipe) {
  for (const tag of pipe.tags) drawTag(sheet, view, pipe, tag);
}

/** A seeded generator (mulberry32): the same seed draws the same plans. */
export function seededRandom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return {
    /** A value of [min, max] on a grid of `step` from min. */
    between(min: number, max: number, step = 0.05) {
      const steps = Math.round((max - min) / step);
      return Math.round((min + Math.floor(next() * (steps + 1)) * step) * 1000) / 1000;
    },
  };
}
export type Random = ReturnType<typeof seededRandom>;
