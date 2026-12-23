// Numbered failures this file exists to catch, on fictional sheets drawn here as AutoCAD prints them (texts in a stroke
// font, one annotation each; views with their measure):
//  1. a diameter only drawn in strokes stays unread, or arrives without its place, its size or its direction;
//  2. « %%c » or « %%d » reaches the labels as it is written in the drawing;
//  3. a text the page already writes, one the drawing no longer shows, or a member's own note, is read twice or at all;
//  4. the lines of one annotation arrive as one line across them;
//  5. on a page turned or cropped, the texts and the views land beside what they name;
//  6. the sheet of paper, or a scale given by hand in a PDF reader, passes for a view of the drawing; a detail in metres or
//     centimetres passes for the sheet of paper; the views of other sheets, or of a page resized since, pass for this one's;
//  7. a file AutoCAD did not print, or one pdf-lib cannot read, no longer gives the page it gave;
//  8. a small crafted file (thousands of texts sharing one frame over dense strokes) takes the server's memory or minutes.
import { degrees, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { cadText, withCadPage } from "@/lib/takeoff/vectors/cad-page";
import { extractVectorPage, type VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";

const SPAWN = { timeout: 60_000 } as const;
type Rect = [number, number, number, number];
type Shx = { str: string; x: number; y: number; capital: number; angle?: number; lines?: string[]; title?: string; frameOnly?: boolean };

/** The strokes of a text (each character a stem and a bar, an advance of 0.8 capital) and the frame AutoCAD gives it. */
function shx({ str, x, y, capital, angle = 0, lines = [str] }: Shx) {
  const turn = (angle * Math.PI) / 180, ink: number[] = [], content: string[] = [];
  const at = (along: number, up: number) => {
    const px = x + along * Math.cos(turn) - up * Math.sin(turn), py = y + along * Math.sin(turn) + up * Math.cos(turn);
    ink.push(px, py);
    return `${px.toFixed(3)} ${py.toFixed(3)}`;
  };
  lines.forEach((line, row) => [...line].forEach((character, index) => {
    if (character === " ") return;
    const left = index * 0.8 * capital, base = -row * (5 / 3) * capital;
    content.push(`${at(left, base)} m ${at(left, base + capital)} l ${at(left + 0.6 * capital, base + capital)} l S`);
  }));
  const xs = ink.filter((_, i) => i % 2 === 0), ys = ink.filter((_, i) => i % 2 === 1);
  const rect: Rect = [Math.floor(Math.min(...xs) - 2), Math.floor(Math.min(...ys) - 2), Math.ceil(Math.max(...xs) + 2), Math.ceil(Math.max(...ys) + 2)];
  return { content: content.join("\n"), rect };
}

type Plan = { texts?: Shx[]; ordinary?: { str: string; x: number; y: number }[]; views?: { box: Rect; perPoint: number; unit?: string }[]; rotate?: number; crop?: Rect; pipe?: boolean };
async function plan({ texts = [], ordinary = [], views = [], rotate = 0, crop, pipe = true }: Plan) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), page = doc.addPage([842, 595]);
  page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: { F1: font.ref } }));
  const drawn = texts.map((text) => ({ ...text, ...shx(text) }));
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream([
    "0.3 w 0 0 0 RG", ...(pipe ? ["100 300 m 700 300 l S"] : []), ...drawn.filter(({ frameOnly }) => !frameOnly).map(({ content }) => content),
    ...ordinary.map(({ str, x, y }) => `BT /F1 8 Tf ${x} ${y} Td (${str}) Tj ET`),
  ].join("\n"))));
  if (drawn.length) page.node.set(PDFName.of("Annots"), doc.context.obj(drawn.map(({ str, rect, title = "AutoCAD SHX Text" }, id) => doc.context.register(doc.context.obj({
    Type: "Annot", Subtype: "Square", Rect: rect, T: PDFString.of(title), Contents: id % 2 ? PDFHexString.fromText(str) : PDFString.of(str) })))));
  if (views.length) page.node.set(PDFName.of("VP"), doc.context.obj(views.map(({ box, perPoint, unit = " " }) => ({ Type: "Viewport", BBox: box,
    Measure: { Type: "Measure", Subtype: "RL", R: PDFString.of(" "), X: [{ Type: "NumberFormat", C: PDFNumber.of(perPoint), U: PDFString.of(unit) }] } }))));
  if (rotate) page.setRotation(degrees(rotate));
  if (crop) page.setCropBox(crop[0], crop[1], crop[2] - crop[0], crop[3] - crop[1]);
  return doc.save({ useObjectStreams: false });
}
const found = (page: VectorPageExtraction, str: string) => page.texts.filter((text) => text.str === str);

describe("the texts AutoCAD writes beside its strokes", () => {
  it("reads each one where it is drawn, in its size and its direction, once", SPAWN, async () => {
    const page = await extractVectorPage(await plan({ texts: [
      { str: "EF %%c20", x: 150, y: 310, capital: 6 },
      { str: "EC cuivre 16/18", x: 400, y: 100, capital: 5, angle: 90 },
      { str: "EU PVC 100", x: 500, y: 400, capital: 6, angle: 45 },
      { str: "EP PVC DN 125 PENTE 1% VERS REGARD", lines: ["EP PVC DN 125", "PENTE 1% VERS", "REGARD"], x: 600, y: 200, capital: 5 },
      { str: "LOCAL VELOS", x: 40, y: 500, capital: 6 }, { str: "LOCAL VELOS", x: 40, y: 500, capital: 6 },
      { str: "CHAUFFERIE", x: 200, y: 500, capital: 6 },
      { str: "EFFACE", x: 300, y: 500, capital: 6, frameOnly: true },
      { str: "A revoir", x: 420, y: 500, capital: 6, title: "Conducteur de travaux" },
    ], ordinary: [{ str: "CHAUFFERIE", x: 201, y: 500 }] }), 1);

    const [label] = found(page, "EF Ø20");
    expect(label.x).toBeCloseTo(150, 1);
    expect(label.y).toBeCloseTo(595 - 310, 1);
    expect(label.height).toBeCloseTo(6 / 0.72, 1);
    expect(label.angle).toBe(0);
    expect(parsePipeLabel(label.str)).toMatchObject({ network: "EF", dn: 20 });

    const [upright] = found(page, "EC cuivre 16/18");
    expect(upright.angle).toBeCloseTo(-Math.PI / 2, 5);
    expect(upright).toMatchObject({ x: expect.closeTo(400, 0), y: expect.closeTo(595 - 100, 0) });

    const [oblique] = found(page, "EU PVC 100");
    expect(oblique.angle).toBeCloseTo(-Math.PI / 4, 1);
    expect(Math.abs(oblique.x - 500)).toBeLessThan(3);
    expect(Math.abs(oblique.y - (595 - 400))).toBeLessThan(3);

    const lines = ["EP PVC DN 125", "PENTE 1% VERS", "REGARD"].map((line) => found(page, line)[0]);
    expect(lines.map(({ y }) => Math.round(y))).toEqual([395, 403, 412]);
    for (const line of lines) expect(line).toMatchObject({ x: expect.closeTo(600, 0), height: expect.closeTo(5 / 0.72, 0), angle: 0 });

    expect(["LOCAL VELOS", "CHAUFFERIE", "EFFACE", "A revoir"].map((str) => found(page, str).length)).toEqual([1, 1, 0, 0]);
  });

  it.each([
    // The label on the sheet as it is seen: 50 pt right of the pipe's start and 10 pt above it, whatever the page's turn.
    { rotate: 0, crop: undefined, x: 150, y: 285, angle: 0, view: { x0: 90, y0: 95, x1: 710, y1: 495 } },
    { rotate: 0, crop: [50, 20, 800, 560] as Rect, x: 100, y: 250, angle: 0, view: { x0: 40, y0: 60, x1: 660, y1: 460 } },
    { rotate: 90, crop: undefined, x: 310, y: 150, angle: Math.PI / 2, view: { x0: 100, y0: 90, x1: 500, y1: 710 } },
    { rotate: 180, crop: undefined, x: 692, y: 310, angle: Math.PI, view: { x0: 132, y0: 100, x1: 752, y1: 500 } },
    { rotate: 270, crop: undefined, x: 285, y: 692, angle: -Math.PI / 2, view: { x0: 95, y0: 132, x1: 495, y1: 752 } },
  ])("places the texts and the views of a page turned by $rotate and cropped to $crop", SPAWN, async ({ rotate, crop, x, y, view }) => {
    const page = await extractVectorPage(await plan({ rotate, crop, texts: [{ str: "EF cuivre 14/16", x: 150, y: 310, capital: 6 }],
      views: [{ box: [90, 100, 710, 500], perPoint: 50 * 0.352778 }] }), 1);
    const [label] = found(page, "EF cuivre 14/16"), ink = page.paths.slice(1).flatMap((path) => Array.from({ length: path.count }, (_, i) => ({ x: page.points[2 * (path.start + i)], y: page.points[2 * (path.start + i) + 1] })));
    expect(Math.min(...ink.map((point) => Math.hypot(point.x - x, point.y - y)))).toBeLessThan(0.1);
    // Whatever side it is read from, the text covers its own strokes.
    const across = label.angle === 0;
    expect({ x0: label.x - (across ? 0 : label.height), x1: label.x + (across ? label.width : 1) }).toEqual({
      x0: expect.closeTo(Math.min(...ink.map((point) => point.x)) - (across ? 0 : label.height - 6), 0), x1: expect.closeTo(Math.max(...ink.map((point) => point.x)) + (across ? 0 : 1), 0) });
    expect(page.views).toHaveLength(1);
    for (const side of ["x0", "y0", "x1", "y1"] as const) expect(page.views![0].box[side]).toBeCloseTo(view[side], 3);
    expect(page.views![0].unitsPerMm).toBeCloseTo(50, 3);
  });

  it("writes the signs a stroke font has no key for", () => {
    expect(cadText("%%C32 - 45%%d")).toBe("Ø32 - 45°");
    expect(cadText("%%uECS%%u  %%p0.00")).toBe("ECS ±0.00");
    expect(cadText("pente 2 %%%")).toBe("pente 2 %");
    expect(cadText("EF \\U+00D8 20")).toBe("EF Ø 20");
    expect(cadText("%%065EP")).toBe("AEP");
  });
});

describe("the views AutoCAD frames", () => {
  it("leaves out the sheet of paper and a scale given by hand in a PDF reader", SPAWN, async () => {
    const page = await extractVectorPage(await plan({ views: [
      { box: [0, 0, 842, 595], perPoint: 0.352778 },
      { box: [20, 20, 500, 500], perPoint: 0.1 * 0.352778 },
      { box: [520, 20, 800, 500], perPoint: 17.6, unit: "m" },
    ] }), 1);
    expect(page.views).toEqual([{ box: { x0: 20, y0: 95, x1: 500, y1: 575 }, unitsPerMm: expect.closeTo(0.1, 5) }]);
  });
});

describe("whose views these are", () => {
  const MM = 25.4 / 72, PAPER = [0, 0, 842, 595] as Rect;
  const extraction = { page: 1, pages: 1, width: 842, height: 595, rotate: 0, userUnit: 1, texts: [], paths: [], points: new Float32Array() } as unknown as VectorPageExtraction;
  const viewsOf = async (views: [Rect, number][]) => (await withCadPage(await plan({ views: views.map(([box, unitsPerMm]) => ({ box, perPoint: unitsPerMm * MM })) }), extraction)).views
    ?.map(({ box, unitsPerMm }) => [box.x0, Math.round(unitsPerMm * 100) / 100]);
  const PLAN = [20, 20, 600, 500] as Rect, DETAIL = [620, 20, 800, 200] as Rect;

  it("keeps a detail drawn in centimetres or metres, which stands for as much as the sheet of paper", async () => {
    expect(await viewsOf([[PAPER, 1], [PLAN, 5], [DETAIL, 1]])).toEqual([[20, 5], [620, 1]]);
    expect(await viewsOf([[PLAN, 5], [DETAIL, 1]])).toEqual([[20, 5], [620, 1]]);
  });

  it("reads none on a page that holds the views of several sheets", async () => {
    expect(await viewsOf([[PAPER, 1], [PLAN, 50], [PAPER, 1], [DETAIL, 20]])).toBeUndefined();
    // A smaller sheet beside a larger one.
    expect(await viewsOf([[PAPER, 1], [PLAN, 50], [[0, 0, 420, 297], 1], [[20, 20, 300, 200], 20]])).toBeUndefined();
  });

  it("reads none on a page a tool resized without its frames, and knows the paper of a sheet printed « to fit »", async () => {
    expect(await viewsOf([[[0, 0, 1684, 1191], 1], [PLAN, 50]])).toBeUndefined();
    expect(await viewsOf([[PAPER, 1.03], [PLAN, 51.5]])).toEqual([[20, 51.5]]);
  });
});

describe("a page whose unit is not a point", () => {
  it("counts the views in millimetres of the paper", async () => {
    const doc = await PDFDocument.create(), sheet = doc.addPage([842, 595]);
    sheet.node.set(PDFName.of("VP"), doc.context.obj([{ BBox: [20, 20, 500, 500], Measure: { X: [{ C: PDFNumber.of((50 * 25.4) / 72) }] } }]));
    const page = { page: 1, pages: 1, width: 1684, height: 1190, rotate: 0, userUnit: 2, texts: [], paths: [], points: new Float32Array() } as unknown as VectorPageExtraction;
    expect((await withCadPage(await doc.save(), page)).views).toEqual([{ box: { x0: 40, y0: 190, x1: 1000, y1: 1150 }, unitsPerMm: expect.closeTo(25, 5) }]);
  });
});

describe("any other file", () => {
  const extraction = { page: 1, pages: 1, width: 842, height: 595, rotate: 0, userUnit: 1, texts: [], paths: [], points: new Float32Array() } as unknown as VectorPageExtraction;
  it("gives back the very same extraction", async () => {
    const plain = await plan({ ordinary: [{ str: "EF DN 20", x: 100, y: 100 }] });
    const annotated = await plan({ texts: [{ str: "EF DN 20", x: 100, y: 100, capital: 6 }] });
    const broken = annotated.slice(0, annotated.length / 3);
    for (const bytes of [plain, broken, new TextEncoder().encode("AutoCAD SHX Text /Measure")]) expect(await withCadPage(bytes, extraction)).toBe(extraction);
    expect(await withCadPage(annotated, { ...extraction, page: 3 })).toMatchObject({ page: 3, texts: [] });
  });

  it("gives the page as it was extracted when its hidden texts ask too much, its views read all the same", async () => {
    const doc = await PDFDocument.create(), sheet = doc.addPage([842, 595]), texts = 4_000, count = 10_000;
    sheet.node.set(PDFName.of("Annots"), doc.context.obj(Array.from({ length: texts }, (_, id) => doc.context.register(doc.context.obj({
      Type: "Annot", Subtype: "Square", Rect: [100, 100, 300, 300], T: PDFString.of("AutoCAD SHX Text"), Contents: PDFString.of(`t${id} ${"ab cd ".repeat(80)}`) })))));
    const dense = { ...extraction, paths: [{ group: 0, start: 0, count }],
      points: Float32Array.from({ length: 2 * count }, (_, i) => (i % 2 ? 320 + ((i * 13) % 150) : 120 + ((i * 7) % 150))) } as unknown as VectorPageExtraction;
    expect(await withCadPage(await doc.save(), dense)).toBe(dense);
    sheet.node.set(PDFName.of("VP"), doc.context.obj([{ BBox: [20, 20, 500, 500], Measure: { X: [{ C: PDFNumber.of(17.6389) }] } }]));
    const viewed = await withCadPage(await doc.save(), dense);
    expect(viewed.texts).toBe(dense.texts);
    expect(viewed.views).toEqual([{ box: { x0: 20, y0: 95, x1: 500, y1: 575 }, unitsPerMm: expect.closeTo(50, 2) }]);
  }, 15_000);
});
