import "server-only";

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { PT_PER_MM, renderSheetPdf, type Pt, type Sheet, type Stroke } from "./sheet";
import type { ObjectTruthFile } from "@/lib/takeoff/bench/schemas";
import { OBJECT_KINDS } from "@/lib/takeoff/object-reading/kinds";
import { sha256Hex } from "@/lib/takeoff/sha256";

// The fictional sheet of takeoff:bench:objects: an A1 at 1:50 of an invented building, with 60 objects of 6 kinds and
// the reference of each, and a small sheet of examples. It holds what a cut sheet can get wrong: an object on the
// border of two zones and one on the corner of four, a hot and a cold valve 12 cm apart, a water heater under a sink,
// symbols that are not objects (legend, title block), and valves the rule excludes.

export const FICTION_ID = "objets-fictifs";
const EXAMPLES_ID = "objets-exemples";
const SCALE = 50;
const A1_MM = [841, 594] as const;
const EXAMPLES_MM = [420, 297] as const;
/** Paper millimetres of a real metre. */
const MM = 1000 / SCALE;
/** A zone's width and height, in metres: the sheet makes 6 by 4 of them. */
const ZONE = { width: A1_MM[0] / MM / 6, height: A1_MM[1] / MM / 4 } as const;

const WALL: Stroke = { color: "#8a8a8a", width: 0.9 };
const FIXTURE: Stroke = { color: "#1c1c1c", width: 0.5 };
const COLD: Stroke = { color: "#1f5fd0", width: 0.9 };
const HOT: Stroke = { color: "#d02a2a", width: 0.9 };

const KINDS = { wc: 0.3, lavabo: 0.25, evier: 0.35, "chauffe-eau": 0.25, vanne: 0.1, "siphon-de-sol": 0.15 } as const;
type Kind = keyof typeof KINDS;
type Placed = { kind: Kind; at: Pt };

/** Draws in metres from the sheet's top left, y down, as a reader sees it. */
class Plan {
  constructor(private readonly sheet: Sheet) {}
  private at = ([x, y]: Pt): Pt => [x * MM, this.sheet.height - y * MM];
  line = (stroke: Stroke, ...points: Pt[]) => this.sheet.polyline(points.map(this.at), stroke);
  box = ([x, y]: Pt, width: number, height: number, stroke: Stroke, fill?: string) =>
    this.sheet.polygon([[x - width / 2, y - height / 2], [x + width / 2, y - height / 2], [x + width / 2, y + height / 2], [x - width / 2, y + height / 2]]
      .map(([px, py]) => this.at([px, py])), { stroke, fill });
  circle = (centre: Pt, radius: number, stroke: Stroke) => this.sheet.circle(this.at(centre), radius * MM, stroke);
  text = (value: string, at: Pt, size: number, bold = false) => this.sheet.text(value, this.at(at), size, { bold });

  object({ kind, at: [x, y] }: Placed) {
    if (kind === "wc") {
      this.box([x, y - 0.22], 0.4, 0.16, FIXTURE);
      this.circle([x, y + 0.08], 0.19, FIXTURE);
      this.circle([x, y + 0.08], 0.13, FIXTURE);
    } else if (kind === "lavabo") {
      this.box([x, y], 0.55, 0.42, FIXTURE);
      this.circle([x, y + 0.03], 0.15, FIXTURE);
      this.line(FIXTURE, [x, y - 0.21], [x, y - 0.1]);
    } else if (kind === "evier") {
      this.box([x, y], 1.2, 0.6, FIXTURE);
      this.box([x - 0.25, y], 0.45, 0.4, FIXTURE);
      for (const step of [0.15, 0.27, 0.39]) this.line(FIXTURE, [x + step, y - 0.2], [x + step, y + 0.2]);
    } else if (kind === "chauffe-eau") {
      this.circle([x, y], 0.22, HOT);
      this.line(HOT, [x - 0.155, y - 0.155], [x + 0.155, y + 0.155]);
    } else if (kind === "vanne") {
      this.line(FIXTURE, [x - 0.07, y - 0.04], [x + 0.07, y + 0.04], [x + 0.07, y - 0.04], [x - 0.07, y + 0.04], [x - 0.07, y - 0.04]);
      this.line(FIXTURE, [x, y], [x, y - 0.05]);
    } else {
      this.box([x, y], 0.16, 0.16, FIXTURE);
      this.line(FIXTURE, [x - 0.08, y - 0.08], [x + 0.08, y + 0.08]);
      this.line(FIXTURE, [x - 0.08, y + 0.08], [x + 0.08, y - 0.08]);
    }
  }
}

const row = (count: number, from: Pt, step: number, kind: Kind): Placed[] => Array.from({ length: count }, (_, i) => ({ kind, at: [from[0] + i * step, from[1]] }));

/** Hot and cold, 12 cm apart on two parallel tubes. */
const VALVE_PAIRS: readonly Pt[] = [[3.2, 10], [10.6, 10], [17.8, 10], [24.4, 10], [31.2, 10]];
const SINKS: readonly Pt[] = [[2.6, 18], [6.0, 18], [12.2, 18], [16.4, 18], [23.6, 18]];

export const FICTION_OBJECTS: readonly Placed[] = [
  ...row(9, [1.6, 2.2], 2.6, "wc"), ...row(9, [1.6, 4.6], 2.6, "lavabo"),
  // On the border of two zones, on the corner of four.
  { kind: "wc", at: [ZONE.width * 2, 13] }, { kind: "lavabo", at: [ZONE.width * 3, ZONE.height * 2] },
  ...VALVE_PAIRS.flatMap(([x, y]): Placed[] => [{ kind: "vanne", at: [x, y] }, { kind: "vanne", at: [x, y + 0.12] }]),
  ...row(5, [4.8, 21.2], 5.1, "vanne"),
  ...SINKS.map((at): Placed => ({ kind: "evier", at })),
  // Under three of the sinks, then standing alone.
  ...SINKS.slice(0, 3).map(([x, y]): Placed => ({ kind: "chauffe-eau", at: [x + 0.03, y + 0.02] })), ...row(4, [28.2, 18], 1.7, "chauffe-eau"),
  ...row(13, [1.9, 25.6], 2.35, "siphon-de-sol"),
];

/** The legend and the title block, in metres: what a person masks before anything leaves. */
const LEGEND = [35.4, 0.6, 41.6, 7.2] as const;
const TITLE_BLOCK = [32.8, 26.4, 41.8, 29.4] as const;

function drawFiction(sheet: Sheet) {
  const plan = new Plan(sheet);
  const [right, bottom] = [34.6, 26];
  plan.line(WALL, [0.8, 0.8], [right, 0.8], [right, bottom], [0.8, bottom], [0.8, 0.8]);
  for (const y of [6.2, 8.8, 15.8, 23.4]) plan.line(WALL, [0.8, y], [right, y]);
  for (let x = 2.9; x < 24; x += 2.6) plan.line(WALL, [x, 0.8], [x, 6.2]);
  plan.line(COLD, [0.8, 10.12], [right, 10.12]);
  plan.line(HOT, [0.8, 10], [right, 10]);
  plan.line(COLD, [0.8, 21.2], [right, 21.2]);
  for (const object of FICTION_OBJECTS) plan.object(object);
  for (const { kind, at: [x, y] } of FICTION_OBJECTS) if (kind === "siphon-de-sol") plan.text("SS", [x + 0.14, y - 0.12], 6);
  // Not objects by the rule: a non-return valve, and the name of a heater nobody drew.
  for (const x of [7.4, 21.4]) {
    plan.line(FIXTURE, [x - 0.07, 21.15], [x + 0.07, 21.2], [x - 0.07, 21.25], [x - 0.07, 21.15]);
    plan.line(FIXTURE, [x + 0.07, 21.15], [x + 0.07, 21.25]);
  }
  plan.text("Chauffe-eau : voir lot 09", [29.4, 13.2], 7);
  plan.box([(LEGEND[0] + LEGEND[2]) / 2, (LEGEND[1] + LEGEND[3]) / 2], LEGEND[2] - LEGEND[0], LEGEND[3] - LEGEND[1], FIXTURE);
  plan.text("LÉGENDE", [35.8, 1.3], 10, true);
  (Object.keys(KINDS) as Kind[]).forEach((kind, i) => {
    plan.object({ kind, at: [36.6, 2 + i * 0.9] });
    plan.text(labelOf(kind), [37.6, 2.05 + i * 0.9], 8);
  });
  plan.box([(TITLE_BLOCK[0] + TITLE_BLOCK[2]) / 2, (TITLE_BLOCK[1] + TITLE_BLOCK[3]) / 2], TITLE_BLOCK[2] - TITLE_BLOCK[0], TITLE_BLOCK[3] - TITLE_BLOCK[1], FIXTURE);
  plan.text("BUREAU D’ÉTUDES FICTIF", [33.2, 27.3], 14, true);
  plan.text("Résidence des Exemples, plomberie, niveau 1, échelle 1/50", [33.2, 28.4], 8);
}

/** One of each kind, 3 metres apart, on the sheet of examples. */
const EXAMPLE_AT = (index: number): Pt => [2 + (index % 3) * 3.2, 2.4 + Math.floor(index / 3) * 3.4];
const EXAMPLE_HALF: Record<Kind, number> = { wc: 0.38, lavabo: 0.36, evier: 0.68, "chauffe-eau": 0.3, vanne: 0.14, "siphon-de-sol": 0.16 };
const SENTENCES: Record<Kind, string> = {
  wc: "réservoir en rectangle contre le mur et cuvette en deux ronds ; un par cuvette",
  lavabo: "rectangle avec un rond et un trait vers le mur ; un par cuve",
  evier: "meuble long, cuve carrée d'un côté et trois traits d'égouttoir de l'autre ; un par meuble",
  "chauffe-eau": "rond rouge barré, parfois sous un évier ; il compte en plus de l'évier",
  vanne: "deux triangles pointe contre pointe sur un tube, avec un petit trait de manette ; une par paire de triangles",
  "siphon-de-sol": "petit carré barré d'une croix, « SS » écrit à côté ; viser le carré",
};

const kindOf = (key: Kind) => OBJECT_KINDS.find((kind) => kind.key === key)!;
const labelOf = (key: Kind) => kindOf(key).label;
const toPoints = (metres: number) => metres * MM * PT_PER_MM;
const boxInPoints = (box: readonly [number, number, number, number]) => box.map(toPoints) as [number, number, number, number];

export async function fictionalObjectSheet() {
  const subject = "Plan fictif du banc de lecture des objets";
  const pdf = await renderSheetPdf({ title: "Plan fictif, objets", subject, size: A1_MM, draw: drawFiction });
  const kinds = Object.keys(KINDS) as Kind[];
  const examples = await renderSheetPdf({ title: "Plan fictif, exemples", subject, size: EXAMPLES_MM, draw: (sheet) => {
    const plan = new Plan(sheet);
    kinds.forEach((kind, index) => plan.object({ kind, at: EXAMPLE_AT(index) }));
  } });
  const truth: ObjectTruthFile = {
    schema_version: 1, document: FICTION_ID, sha256: sha256Hex(pdf), page: 1, scale: `1/${SCALE}`, method: "Fictif : la position de chaque symbole dessiné.",
    kinds: Object.fromEntries(kinds.map((key) => {
      const { label, counts, excludes } = kindOf(key);
      return [key, { label, counts, excludes, tolerance_m: KINDS[key] }];
    })),
    objects: FICTION_OBJECTS.map(({ kind, at }) => ({ kind, point: [toPoints(at[0]), toPoints(at[1])], drawn: "yes" })),
    neutral: [],
    book: kinds.map((kind, index) => {
      const [x, y] = EXAMPLE_AT(index), half = EXAMPLE_HALF[kind];
      return { kind, document: EXAMPLES_ID, sha256: sha256Hex(examples), page: 1, box: boxInPoints([x - half, y - half, x + half, y + half]), sentence: SENTENCES[kind] };
    }),
    masks: [boxInPoints(LEGEND), boxInPoints(TITLE_BLOCK)],
  };
  return { truth, pdfs: { [FICTION_ID]: pdf, [EXAMPLES_ID]: examples }, page: { width: A1_MM[0] * PT_PER_MM, height: A1_MM[1] * PT_PER_MM } };
}

/** Writes the fictional sheet as a dataset of the bench. */
export async function writeFictionalObjectSheet(root: string) {
  const { truth, pdfs } = await fictionalObjectSheet();
  await mkdir(path.join(root, "raw"), { recursive: true });
  await mkdir(path.join(root, "truth", "objects"), { recursive: true });
  for (const [id, bytes] of Object.entries(pdfs)) await writeFile(path.join(root, "raw", `${id}.pdf`), bytes);
  await writeFile(path.join(root, "truth", "objects", `${FICTION_ID}.json`), `${JSON.stringify(truth, null, 1)}\n`);
}
