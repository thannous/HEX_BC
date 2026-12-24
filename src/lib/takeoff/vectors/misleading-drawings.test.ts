import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// Drawings that look like something else, as whole PDF files read from the file to the lengths: each one lost pipes, counted
// some twice or gave them a wrong size at one point of the trial of the reading's rules. Where a rule could go too far the
// other way, the drawing it must not touch follows. Every sheet is fictional; lengths are in points of the sheet.

const SPAWN = { timeout: 90_000, concurrent: true } as const;
const HEIGHT = 841.89;
const PENS = { EU: "0.55 0.27 0.07", EF: "0 0.44 0.75", ECS: "0.9 0.3 0", HW: "0.82 0.06 0.13", EP: "0.1 0.55 0.1", BLACK: "0 0 0" } as const;
type Pen = keyof typeof PENS;
const NAMES: Record<Exclude<Pen, "BLACK">, string> = { EU: "Eaux us\\351es", EF: "Eau froide", ECS: "Eau chaude sanitaire", HW: "Chauffage", EP: "Eaux pluviales" };
type Stroke = { pen: Pen; points: readonly number[]; width?: number; closed?: boolean; filled?: boolean };
/** A text by the middle of its line, or by its start. */
type Text = readonly [string, number, number, "start"?];
type Sheet = { denominator?: number; strokes: readonly Stroke[]; texts?: readonly Text[] };

const line = (pen: Pen, x0: number, y0: number, x1: number, y1: number, width?: number): Stroke => ({ pen, points: [x0, y0, x1, y1], width });
const level = (pen: Pen, x0: number, x1: number, ...ys: number[]) => ys.map((y) => line(pen, x0, y, x1, y));
const circle = (pen: Pen, x: number, y: number, radius: number): Stroke =>
  ({ pen, closed: true, points: Array.from({ length: 24 }, (_, k) => [x + radius * Math.cos((k * Math.PI) / 12), y + radius * Math.sin((k * Math.PI) / 12)]).flat() });
/** The two faces of a wall that stands across a pipe. */
const wall = (y0 = 200, y1 = 420) => [line("BLACK", 548, y0, 548, y1), line("BLACK", 560, y0, 560, y1)];
/** A wide line printed as two filled triangles, each with its outline. */
const wide = (pen: Pen, x0: number, x1: number, y: number, width: number): Stroke[] => [[x0, y - width / 2, x1, y - width / 2, x1, y + width / 2], [x0, y - width / 2, x1, y + width / 2, x0, y + width / 2]]
  .map((points) => ({ pen, points, width: 0.1, closed: true, filled: true }));

/** An A3 sheet with its legend in a frame. Ordinates go down the sheet, as in the reading. */
async function pdfOf({ strokes, texts = [] }: Sheet) {
  const doc = await PDFDocument.create(), page = doc.addPage([1190.55, HEIGHT]), font = await doc.embedFont(StandardFonts.Helvetica), content: string[] = [];
  page.node.setFontDictionary(PDFName.of("F1"), font.ref);
  const draw = ({ pen, points, width = 0.5, closed, filled }: Stroke) => content.push(`${PENS[pen]} RG ${PENS[pen]} rg ${width} w ${Array.from({ length: points.length / 2 }, (_, k) =>
    `${points[2 * k].toFixed(3)} ${(HEIGHT - points[2 * k + 1]).toFixed(3)} ${k ? "l" : "m"}`).join(" ")}${closed ? " h" : ""} ${filled ? "B" : "S"}`);
  const write = (str: string, x: number, y: number, size = 6) => content.push(`BT /F1 ${size} Tf 0 0 0 rg ${x.toFixed(3)} ${(HEIGHT - y).toFixed(3)} Td (${str.replaceAll("Ø", "\\330")}) Tj ET`);
  const legend = [...new Set([...strokes.flatMap(({ pen }) => (pen === "BLACK" ? [] : [pen])), "EU", "EF", "HW"] as const)];
  draw({ pen: "BLACK", closed: true, points: [30, 30, 170, 30, 170, 80 + 24 * legend.length, 30, 80 + 24 * legend.length] });
  write("L\\311GENDE", 60, 48, 9);
  legend.forEach((pen, k) => { draw(line(pen, 40, 70 + 24 * k, 80, 70 + 24 * k)); write(NAMES[pen], 90, 73 + 24 * k, 8); });
  strokes.forEach(draw);
  for (const [str, x, y, start] of texts) write(str, start ? x : x - font.widthOfTextAtSize(str, 6) / 2, y);
  page.node.addContentStream(doc.context.register(doc.context.flateStream(content.join("\n"))));
  return doc.save();
}

/** The lengths of a sheet, by network and size, to 5 points; « ? » those left to be checked. */
async function lengths(sheet: Sheet) {
  const extraction = await extractVectorPage(new Uint8Array(await pdfOf(sheet)), 1, { timeoutMs: 60_000 });
  const { networks } = readVectorPage(extraction, { calibration: { page: 1, denominator: sheet.denominator ?? 50, source: "test" } });
  const found = new Map<string, number>();
  for (const { network, dn, length_pt, reviewExtent } of networks?.runs ?? []) {
    const key = `${network ?? "-"} ${dn ?? "-"}${reviewExtent ? " ?" : ""}`;
    found.set(key, (found.get(key) ?? 0) + length_pt);
  }
  return Object.fromEntries([...found].map(([key, length]) => [key, 5 * Math.round(length / 5)]).sort());
}

/** The outer width of a pipe on the sheet. */
const drawn = (mm: number, denominator: number) => (mm * 72) / 25.4 / denominator;
const ROOMS = ["Cuisine", "Salle de bains", "WC", "Buanderie", "Garage"];

describe("two pipes, or one", () => {
  /** Two pairs of lines: the second of each stops short and turns away. */
  const pair = (pen: Pen, gap: number, x1: number, width?: number) => [300, 500].flatMap((y) => [line(pen, 200, y, 900, y, width), line(pen, 200, y + gap, x1, y + gap, width), line(pen, x1, y + gap, x1, y + 120, width)]);
  const between = (outer: number, ends: (y: number) => Stroke[], pen: Pen) => [300, 500].flatMap((y) => [...level(pen, 200, 900, y - outer / 2, y + outer / 2), ...ends(y)]);

  it("reads a supply and its return as far apart as their printed size", SPAWN, async () => {
    expect(await lengths({ strokes: pair("HW", 3.4, 860, 0.7), texts: [["DN 50", 500, 296], ["DN 50", 500, 496]] })).toEqual({ "HW 50": 2955 });
  });
  it("reads two drains 1 mm apart on paper", SPAWN, async () => {
    expect(await lengths({ denominator: 100, strokes: pair("EU", 2.83, 850), texts: [["Ø100", 500, 296], ["Ø100", 500, 496]] })).toEqual({ "EU 100": 2935 });
  });
  it("reads two drains on either side of a partition", SPAWN, async () => {
    expect(await lengths({ strokes: [...level("EU", 200, 900, 300, 306.5), line("BLACK", 200, 303.25, 900, 303.25, 0.3)], texts: [["EU", 260, 296], ["EU", 820, 315]] })).toEqual({ "EU -": 1400 });
  });
  it("gives each of two neighbours its own size", SPAWN, async () => {
    expect(await lengths({ strokes: level("EU", 200, 900, 300, 309), texts: [["Ø100", 500, 296], ["Ø50", 500, 318]] })).toEqual({ "EU 100": 700, "EU 50": 700 });
  });
  it("counts once a drain drawn by its two edges, capped or between two chambers", SPAWN, async () => {
    const thin = drawn(100, 50), broad = drawn(250, 200);
    const caps = (y: number) => [200, 900].map((x) => line("EU", x, y - thin / 2, x, y + thin / 2)), chambers = (y: number) => [194.5, 905.5].map((x) => circle("EP", x, y, 6));
    expect(await lengths({ strokes: between(thin, caps, "EU"), texts: [["Ø100", 500, 294], ["Ø100", 500, 494]] })).toEqual({ "EU 100": 1400 });
    expect(await lengths({ denominator: 200, strokes: between(broad, chambers, "EP"), texts: [["Ø250 PVC CR8", 500, 295], ["Ø250 PVC CR8", 500, 495]] })).toEqual({ "EP 250": 1400 });
  });
  it("counts once a pipe between the two faces of its wall, and a wide line filled in two halves", SPAWN, async () => {
    expect(await lengths({ strokes: [...level("EF", 200, 900, 300), ...level("BLACK", 200, 900, 297.2, 302.8)], texts: [["EF", 300, 293], ["Cloison 100", 560, 292]] })).toEqual({ "EF -": 700 });
    expect(await lengths({ strokes: [...wide("EF", 200, 900, 300, 4.4), ...wide("EF", 200, 600, 400, 4.4)], texts: [["EF Ø20", 500, 292]] })).toMatchObject({ "EF 20": 700, "EF -": 400 });
  });
});

describe("the size of a pipe, or of something else", () => {
  it("is not that of the hole in its wall", SPAWN, async () => {
    expect(await lengths({ strokes: [...level("EU", 200, 900, 300), ...wall(), circle("BLACK", 554, 300, 3.6)], texts: [["EU Ø100", 300, 296], ["EU Ø100", 800, 296], ["Ø125", 575, 296]] })).toEqual({ "EU 100": 700 });
  });
  it("changes at a tee, and where its stroke stops for another", SPAWN, async () => {
    expect(await lengths({ strokes: [...level("EU", 200, 900, 300), line("EU", 550, 300, 550, 150)], texts: [["Ø100", 350, 296], ["Ø125", 750, 296]] })).toEqual({ "EU 100": 500, "EU 125": 350 });
    expect(await lengths({ strokes: [...level("EU", 200, 550, 300), ...level("EU", 550, 900, 300)], texts: [["EU Ø100", 350, 296], ["Ø80", 750, 296]] })).toEqual({ "EU 100": 350, "EU 80": 350 });
    // A drain grows where another network's drain reaches it; a cold water pipe changes nothing where a heating pipe ends on it.
    expect(await lengths({ strokes: [...level("EU", 200, 900, 300), line("EP", 550, 300, 550, 150)], texts: [["EU Ø100", 350, 296], ["Ø125", 750, 296]] })).toMatchObject({ "EU 100": 350, "EU 125": 350 });
    expect(await lengths({ strokes: [...level("EF", 200, 900, 300), line("HW", 550, 300, 550, 150)], texts: [["EF Ø20", 350, 296], ["Ø32", 750, 296]] })).toMatchObject({ "EF 20": 700 });
  });
  it("is not that of a branch, printed at its foot over the main", SPAWN, async () => {
    const main = level("EU", 200, 900, 300), branches = (pen: "EP" | "EU") => [400, 550, 700].map((x) => line(pen, x, 300, x, 150));
    for (const up of [292, 298]) {
      expect(await lengths({ strokes: [...main, line("EP", 550, 300, 550, 150)], texts: [["EU Ø200", 300, 296], ["Ø100", 566, up]] })).toEqual({ "EP -": 150, "EU 200": 700 });
      expect(await lengths({ strokes: [...main, ...branches("EP")], texts: [["EU Ø200", 250, 296], ...[416, 566, 716].map((x) => ["Ø100", x, up] as [string, number, number])] })).toEqual({ "EP -": 450, "EU 200": 700 });
      const same = await lengths({ strokes: [...main, ...branches("EU")], texts: [["EU Ø200", 250, 296], ...[416, 566, 716].map((x) => ["Ø100", x, up] as [string, number, number])] });
      expect(same["EU 200"]).toBeGreaterThanOrEqual(700);
      expect(same["EU 100"] ?? 0).toBeLessThanOrEqual(450);
      // The main may print its size alone too; it grows after the branch, and a pressure pipe shrinks there.
      expect(await lengths({ strokes: [...main, line("EP", 550, 300, 550, 150)], texts: [["Ø200", 300, 296], ["Ø100", 566, up]] })).toEqual({ "EP -": 150, "EU 200": 700 });
      expect((await lengths({ strokes: [...main, line("EP", 550, 300, 550, 150)], texts: [["EU Ø100", 300, 296], ["Ø125", 566, up]] }))["EU 125"]).toBeGreaterThanOrEqual(350);
    }
    const pressure = await lengths({ strokes: [...level("EF", 200, 900, 300), line("EF", 550, 300, 550, 150)], texts: [["Ø32", 300, 296], ["Ø20", 566, 296]] });
    // Both sizes are the main's; the cut lies between the two texts.
    expect(pressure["EF 32"]).toBeGreaterThanOrEqual(230);
    expect(pressure["EF 20"]).toBeGreaterThanOrEqual(330);
  });
  it("is not that of the pipe it crosses, nor of the one its leader leaves behind", SPAWN, async () => {
    expect(await lengths({ strokes: [...level("EU", 200, 900, 300), line("EF", 500, 150, 500, 600)], texts: [["Ø50", 512, 296]] })).toEqual({ "EF -": 450, "EU 50": 700 });
    const led = await lengths({ strokes: [...level("EU", 200, 900, 300, 340), line("BLACK", 512, 293, 520, 293), line("BLACK", 520, 293, 530, 340)], texts: [["Ø40", 500, 295]] });
    expect(Object.values<number>(led).reduce((sum, length) => sum + length, 0)).toBe(1400);
    expect(led["EU -"]).toBeGreaterThanOrEqual(700);
  });
  it("is not that of a door, nor of a slab", SPAWN, async () => {
    expect(await lengths({ strokes: level("EF", 200, 900, 300), texts: [["PP 60 x 60", 400, 296], ["Dalle EP 20 cm", 700, 296]] })).toEqual({ "EF -": 700 });
  });
});

describe("the stubs of a storey, or a legend", () => {
  it("reads stubs one under the other, each named by its room", SPAWN, async () => {
    const strokes = ROOMS.flatMap((_, k) => [...level("EF", 300, 420, 300 + 24 * k), circle("BLACK", 298, 300 + 24 * k, 2)]);
    expect(await lengths({ strokes, texts: ROOMS.map((room, k) => [room, 430, 302 + 24 * k, "start"] as const) })).toEqual({ "EF -": 600 });
  });
  it("does not read the samples of a legend without a title, each in its own pen", SPAWN, async () => {
    const pens = ["EF", "ECS", "EU"] as const, words = ["Instalacja zimnej", "Instalacja cieplej", "Kanalizacja"];
    const strokes = [...level("EF", 300, 800, 200), ...pens.flatMap((pen, k) => level(pen, 620, 680, 400 + 20 * k))];
    expect(await lengths({ strokes, texts: words.map((word, k) => [word, 700, 402 + 20 * k, "start"] as const) })).toEqual({ "EF -": 500 });
  });
});
