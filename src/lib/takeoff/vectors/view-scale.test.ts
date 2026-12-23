// Numbered failures this file exists to catch, on a fictional A3 sheet whose title block prints 1/50 and whose PDF keeps
// the frames of its views as AutoCAD writes them:
//  1. a sheet no dimension verifies stays without lengths although its file says it is drawn at the printed scale, or a
//     number read as a dimension withholds them;
//  2. a sheet printed « to fit » is measured at the scale of its title block, or silently at another one;
//  3. a drawing in metres or centimetres passes for one drawn at another scale;
//  4. a detail is measured at the scale of the plan around it, or the plan at the detail's;
//  5. the frames decide over a member's calibration, on a page a tool resized since, or without a printed scale.
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";

import { extractVectorPage, type VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { vectorPageRecord, VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

const PT_PER_MM = 72 / 25.4, WIDTH = 1190.55, HEIGHT = 841.89;
const PLAN = { x0: 20, y0: 20, x1: 1170, y1: 700 }, DETAIL = { x0: 800, y0: 40, x1: 1150, y1: 260 };

/** Cold water in blue: 200 mm of paper on the plan, 50 mm in the detail at its top right, and a dimension when given. */
async function sheet(title: string[], dimension?: { text: string; mm: number }) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), page = doc.addPage([WIDTH, HEIGHT]);
  page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: { F1: font.ref } }));
  const y = (value: number) => HEIGHT - value, text = (str: string, x: number, at: number) => `BT /F1 8 Tf ${x} ${y(at)} Td (${str}) Tj ET`;
  const end = 150 + (dimension?.mm ?? 0) * PT_PER_MM, middle = (150 + end) / 2;
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream([
    "0.5 w", text("EF", 40, 62), "0 0 1 RG", `60 ${y(59)} m 100 ${y(59)} l S`,
    ...title.map((str, row) => text(str, 900, 760 + 20 * row)),
    `150 ${y(300)} m ${150 + 200 * PT_PER_MM} ${y(300)} l S`, `850 ${y(150)} m ${850 + 50 * PT_PER_MM} ${y(150)} l S`,
    ...(dimension ? ["0 0 0 RG 0.2 w", `150 ${y(500)} m ${end} ${y(500)} l S`, ...[150, end].map((x) => `${x - 2} ${y(502)} m ${x + 2} ${y(498)} l S`),
      text(dimension.text, middle - font.widthOfTextAtSize(dimension.text, 8) / 2, 497)] : []),
  ].join("\n"))));
  return extractVectorPage(await doc.save(), 1);
}

let one: VectorPageExtraction, several: VectorPageExtraction, fitted: VectorPageExtraction, misread: VectorPageExtraction;
beforeAll(async () => {
  [one, several, fitted, misread] = await Promise.all([sheet(["ECHELLE : 1/50"]), sheet(["ECHELLES : 1/50 - 1/20"]),
    // 10.20 m on 200 mm: the paper is at 1/51, which a tolerance of 2 % also calls 1/50.
    sheet(["ECHELLE : 1/50"], { text: "10.20", mm: 200 }), sheet(["ECHELLE : 1/50"], { text: "9.00", mm: 200 })]);
}, 60_000);

const read = (page: VectorPageExtraction, views?: VectorPageExtraction["views"], options: Parameters<typeof readVectorPage>[1] = {}) => {
  const reading = readVectorPage({ ...page, ...(views && { views }) }, { clock: () => 0, ...options });
  return { reading, scale: reading.scale, metres: reading.networks!.totals.map(({ length_m }) => length_m) };
};
const plan = (unitsPerMm: number) => [{ box: PLAN, unitsPerMm }];

describe("a sheet and the views of its file", () => {
  it("is verified by a view at the printed scale, whatever the unit of the drawing or a number misread", () => {
    expect(read(one)).toMatchObject({ scale: { status: "unverified", denominator: null }, metres: [null] });
    for (const unitsPerMm of [49.9985, 5, 0.05]) {
      expect(read(one, plan(unitsPerMm))).toMatchObject({ scale: { status: "verified", reason: null, denominator: 50, view: { denominator: 50 } }, metres: [12.5] });
    }
    expect(read(misread).scale.reason).toBe("dimension_mismatch");
    expect(read(misread, plan(50))).toMatchObject({ scale: { status: "verified", denominator: 50 }, metres: [12.5] });
  });

  it("gives no length when the view is drawn at another scale, and says both", () => {
    const { reading, scale, metres } = read(one, plan(50.9986));
    expect(scale).toMatchObject({ status: "unverified", reason: "view_scale_differs", denominator: null, cartouche: { denominator: 50 }, view: { denominator: 51 } });
    expect(metres).toEqual([null]);
    expect(VectorPageRecordSchema.parse(vectorPageRecord(reading, { level: null, zone: null, source: null })).scale).toMatchObject({ reason: "view_scale_differs", view: { denominator: 51 } });
  });

  it("follows the dimensions of the page to the scale they are nearest to", () => {
    expect(read(fitted).scale).toMatchObject({ status: "verified", denominator: 50 });
    expect(read(fitted, plan(50.9986)).scale).toMatchObject({ status: "verified", denominator: 51, cartouche: { denominator: 50 } });
    expect(read(fitted, plan(49)).scale).toMatchObject({ status: "verified", denominator: 50, view: { denominator: 49 } });
  });

  it("measures each view at its own scale", () => {
    const views = [{ box: PLAN, unitsPerMm: 50 }, { box: DETAIL, unitsPerMm: 20 }];
    for (const page of [one, several]) {
      const { scale, metres } = read(page, views);
      expect(scale).toMatchObject({ status: "zoned", zones: [{ bounds_pt: null, denominator: 50, status: "verified" }, { bounds_pt: DETAIL, denominator: 20, status: "verified" }] });
      expect(metres.map(Number).sort((left, right) => left - right)).toEqual([1, 10]);
    }
    expect(read(several, plan(50))).toMatchObject({ scale: { status: "verified", denominator: 50 }, metres: [12.5] });
    // A key plan in a corner takes nothing from the page's one scale.
    const keyPlan = { box: { x0: 30, y0: 600, x1: 200, y1: 690 }, unitsPerMm: 1000 };
    for (const page of [one, several]) expect(read(page, [views[0], keyPlan])).toMatchObject({ scale: { status: "verified", denominator: 50 }, metres: [12.5] });
    // A view under another one, or two details on each other: nothing says which one a line belongs to.
    expect(read(one, [{ box: DETAIL, unitsPerMm: 50 }, { box: PLAN, unitsPerMm: 20 }]).scale).toMatchObject({ reason: "view_scale_differs", view: { denominator: 20 } });
    expect(read(several, [...views, { box: { ...DETAIL, x0: 700 }, unitsPerMm: 10 }]).scale.reason).toBe("ambiguous_scale");
  });

  it("leaves alone a calibration, a resized page, a small view and a page without a printed scale", async () => {
    const calibration = { page: 1, denominator: 48, source: "Cote fictive" };
    expect(read(one, plan(51), { calibration }).scale.view).toBeUndefined();
    const before = read(one).scale;
    expect(read(one, [{ box: { ...PLAN, x1: 2300 }, unitsPerMm: 50 }]).scale).toEqual(before);
    const small = { x0: 20, y0: 20, x1: 200, y1: 200 };
    for (const unitsPerMm of [50, 25]) expect(read(one, [{ box: small, unitsPerMm }]).scale).toEqual(before);
    // Unless it shows the whole sheet was printed « to fit ».
    expect(read(one, [{ box: small, unitsPerMm: 51 }]).scale).toMatchObject({ reason: "view_scale_differs", view: { denominator: 51 } });
    expect(read(await sheet([]), plan(50)).scale).toMatchObject({ status: "unverified", reason: "no_scale" });
  });
});
