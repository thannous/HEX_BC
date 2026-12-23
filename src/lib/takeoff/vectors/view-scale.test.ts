// Numbered failures this file exists to catch, on a fictional A3 sheet whose title block prints 1/50 and whose PDF keeps
// the frames of its views as AutoCAD writes them:
//  1. a sheet no dimension verifies stays without lengths although its file says it is drawn at the printed scale, or a
//     number read as a dimension withholds them;
//  2. a sheet printed « to fit » is measured at the scale of its title block, or silently at another one;
//  3. a drawing in metres or centimetres passes for one drawn at another scale;
//  4. a detail is measured at the scale of the plan around it, or counts pipes the plan already counts: a small one, one
//     under another, one of too many, or a principle diagram fitted to its frame;
//  5. the frames decide over a member's calibration, on a page a tool resized since, or without a printed scale;
//  6. the ratio the preparation took from the title block, or a revision takes from it, passes for a member's measure;
//  7. dimensions that agree with one another on another scale, ten times the printed one included, pass for misread numbers.
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";

import { extractVectorPage, type VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { vectorPageRecord, VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { otherViewScale } from "@/lib/takeoff/vectors/scale";
import { readRevisionScale } from "@/lib/takeoff/vectors/view-scale";

const PT_PER_MM = 72 / 25.4, WIDTH = 1190.55, HEIGHT = 841.89;
const PLAN = { x0: 20, y0: 20, x1: 1170, y1: 700 }, DETAIL = { x0: 800, y0: 40, x1: 1150, y1: 260 };

/** Cold water in blue: 200 mm of paper on the plan, 50 mm in the detail at its top right, and dimensions when given. */
async function sheet(title: string[], ...dimensions: { text: string; mm: number }[]) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), page = doc.addPage([WIDTH, HEIGHT]);
  page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: { F1: font.ref } }));
  const y = (value: number) => HEIGHT - value, text = (str: string, x: number, at: number) => `BT /F1 8 Tf ${x} ${y(at)} Td (${str}) Tj ET`;
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream([
    "0.5 w", text("EF", 40, 62), "0 0 1 RG", `60 ${y(59)} m 100 ${y(59)} l S`,
    ...title.map((str, row) => text(str, 900, 760 + 20 * row)),
    `150 ${y(300)} m ${150 + 200 * PT_PER_MM} ${y(300)} l S`, `850 ${y(150)} m ${850 + 50 * PT_PER_MM} ${y(150)} l S`,
    ...dimensions.flatMap((dimension, row) => {
      const at = 500 + 40 * row, end = 150 + dimension.mm * PT_PER_MM, middle = (150 + end) / 2;
      return ["0 0 0 RG 0.2 w", `150 ${y(at)} m ${end} ${y(at)} l S`, ...[150, end].map((x) => `${x - 2} ${y(at + 2)} m ${x + 2} ${y(at - 2)} l S`),
        text(dimension.text, middle - font.widthOfTextAtSize(dimension.text, 8) / 2, at - 3)];
    }),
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

  it("measures the plan, and names what a view at another scale holds without measuring it", () => {
    const views = [{ box: PLAN, unitsPerMm: 50 }, { box: DETAIL, unitsPerMm: 20 }];
    for (const page of [one, several]) {
      const { scale, metres } = read(page, views);
      expect(scale).toMatchObject({ status: "zoned", zones: [{ bounds_pt: null, denominator: 50, status: "verified" }, { title: "Vue 2, 1/20", bounds_pt: DETAIL, denominator: 20, status: "no_dimension", unmeasured_networks: ["EF"] }] });
      expect(scale.view).toEqual({ denominator: 50, aside: [DETAIL] });
      expect(metres).toEqual([10, null]);
    }
    expect(read(several, plan(50))).toMatchObject({ scale: { status: "verified", denominator: 50 }, metres: [12.5] });
    // A key plan without a pipe takes nothing from the page's one scale.
    const keyPlan = { box: { x0: 30, y0: 600, x1: 200, y1: 690 }, unitsPerMm: 1000 };
    for (const page of [one, several]) expect(read(page, [views[0], keyPlan])).toMatchObject({ scale: { status: "verified", denominator: 50 }, metres: [12.5] });
  });

  it("gives no length when nothing says which view a pipe belongs to", () => {
    const views = [{ box: PLAN, unitsPerMm: 50 }, { box: DETAIL, unitsPerMm: 20 }], none = { scale: { status: "unverified", reason: "ambiguous_scale", denominator: null }, metres: [null] };
    // The plan on a wider view at another scale.
    expect(read(one, [{ box: DETAIL, unitsPerMm: 50 }, { box: PLAN, unitsPerMm: 20 }])).toMatchObject(none);
    // Two details on each other: neither is measured, the plan is.
    for (const page of [one, several]) expect(read(page, [...views, { box: { ...DETAIL, x0: 700 }, unitsPerMm: 10 }]).metres).toEqual([10, null]);
    // More details than a page keeps apart, a short pipe in each.
    const short = Array.from({ length: 12 }, (_, id) => ({ x0: 100 + 60 * id, x1: 120 + 60 * id, y: 650 })), pipe = one.paths.at(-1)!, end = one.points.length / 2;
    const crowded = { ...one, paths: [...one.paths, ...short.map((_, id) => ({ ...pipe, start: end + 2 * id, count: 2 }))], points: Float32Array.from([...one.points, ...short.flatMap(({ x0, x1, y }) => [x0, y, x1, y])]) };
    const details = short.map(({ x0, x1, y }) => ({ box: { x0: x0 - 5, y0: y - 5, x1: x1 + 5, y1: y + 5 }, unitsPerMm: 20 }));
    expect(read(crowded, [views[0], ...details])).toMatchObject(none);
    expect(read(crowded, [views[0], ...details.slice(1)]).scale.zones).toHaveLength(12);
    // One without a pipe hides nothing.
    expect(read(one, [...views, { box: { x0: 700, y0: 200, x1: 840, y1: 290 }, unitsPerMm: 10 }]).scale.zones).toHaveLength(2);
  });

  it("never gives the plan's scale to a pipe that only crosses a view at another one", () => {
    // From 150 to 717 pt across a view that holds neither its ends nor its middle.
    const crossed = { x0: 200, y0: 280, x1: 380, y1: 320 };
    const { scale, metres } = read(one, [{ box: PLAN, unitsPerMm: 50 }, { box: crossed, unitsPerMm: 20 }]);
    expect(scale).toMatchObject({ status: "zoned", zones: [{ denominator: 50 }, { denominator: 20 }] });
    expect(metres).not.toContain(12.5);
    expect(metres.reduce<number>((sum, value) => sum + (value ?? 0), 0)).toBeLessThanOrEqual(2.5);
  });

  it("reads the dimensions of a detail at the detail's scale, never as proof against the plan", async () => {
    // 2.00, 1.00 and 1.60 m at 1/20 in the lower left corner of the sheet.
    const page = await sheet(["ECHELLE : 1/50"], { text: "2.00", mm: 100 }, { text: "1.00", mm: 50 }, { text: "1.60", mm: 80 });
    const views = [{ box: PLAN, unitsPerMm: 50 }, { box: { x0: 130, y0: 460, x1: 480, y1: 600 }, unitsPerMm: 20 }];
    expect(read(page, [views[0]]).scale.reason).toBe("dimension_mismatch");
    expect(read(page, views)).toMatchObject({ scale: { status: "verified", denominator: 50, view: { denominator: 50, aside: [views[1].box] } }, metres: [12.5] });
  });

  it("leaves a small view out, at a usual scale or not", () => {
    const small = { x0: 840, y0: 100, x1: 1090, y1: 400 };
    const plan = read(one, [{ box: PLAN, unitsPerMm: 50 }, { box: small, unitsPerMm: 100 }]);
    expect(plan.metres).toEqual([10, null]);
    const { scale, metres } = read(one, [{ box: PLAN, unitsPerMm: 50 }, { box: small, unitsPerMm: 125.6 * 0.88 }]);
    expect(scale.zones).toMatchObject([{ denominator: 50, status: "verified" }, { title: "Vue 2, échelle inhabituelle", denominator: 110.53, status: "no_dimension", unmeasured_networks: ["EF"] }]);
    expect(metres).toEqual([10, null]);
  });

  it("keeps the page unverified when its dimensions agree with one another on another scale", async () => {
    const double = await sheet(["ECHELLE : 1/50"], { text: "20.00", mm: 200 }, { text: "10.00", mm: 100 }, { text: "16.00", mm: 160 });
    const tenth = await sheet(["ECHELLE : 1/50"], { text: "1.00", mm: 200 }, { text: "0.50", mm: 100 }, { text: "0.80", mm: 160 });
    // A sheet drawn in millimetres at 1/5: five units a millimetre is also 1/50 in centimetres.
    for (const [page, unitsPerMm] of [[double, 50], [tenth, 5]] as const) expect(read(page, plan(unitsPerMm))).toMatchObject({ scale: { status: "unverified", reason: "dimension_mismatch", denominator: null }, metres: [null] });
    // Numbers that agree on nothing, or one number read three times, are no dimensions.
    const scattered = await sheet(["ECHELLE : 1/50"], { text: "20.00", mm: 200 }, { text: "7.00", mm: 100 }, { text: "25.00", mm: 160 });
    const repeated = await sheet(["ECHELLE : 1/50"], ...[1, 2, 3].map(() => ({ text: "20.00", mm: 200 })));
    for (const page of [scattered, repeated]) expect(read(page, plan(50))).toMatchObject({ scale: { status: "verified", denominator: 50 }, metres: [12.5] });
  });

  it("checks the ratio the preparation or a revision takes from the title block, and only shows its own beside a member's", async () => {
    const page = await sheet(["ECHELLE : 1/50", "FORMAT A3"]), views = plan(50.9986);
    const calibration = { page: 1, denominator: 50, source: "Rapport fictif", basis: "title_block" as const };
    expect(read(page, undefined, { calibration })).toMatchObject({ scale: { status: "calibrated", denominator: 50 }, metres: [12.5] });
    expect(read(page, views, { calibration })).toMatchObject({ scale: { status: "unverified", reason: "view_scale_differs", denominator: null, calibration: null }, metres: [null] });
    expect(read(page, plan(50), { calibration })).toMatchObject({ scale: { denominator: 50 }, metres: [12.5] });
    expect(readRevisionScale(page)).toEqual({ denominator: 50, scaleStatus: "format" });
    expect(readRevisionScale({ ...page, views })).toBeNull();
    const member = read(page, views, { calibration: { page: 1, denominator: 50, source: "Échelle confirmée" } }).scale;
    expect(member).toMatchObject({ status: "calibrated", denominator: 50, view: { denominator: 51 } });
    expect(otherViewScale(member)).toBe(51);
    // A ruler set on a dimension of the drawing is within its own tolerance.
    expect(otherViewScale(read(page, views, { calibration: { page: 1, denominator: 50.6, span_pt: 300, source: "Cote fictive" } }).scale)).toBeNull();
  });

  it("leaves alone a calibration, a resized page, a small view and a page without a printed scale", async () => {
    const calibration = { page: 1, denominator: 48, source: "Cote fictive" };
    expect(read(one, plan(51), { calibration })).toMatchObject({ scale: { status: "calibrated", denominator: 48 }, metres: [12] });
    const before = read(one).scale;
    expect(read(one, [{ box: { ...PLAN, x1: 2300 }, unitsPerMm: 50 }]).scale).toEqual(before);
    const small = { x0: 20, y0: 20, x1: 200, y1: 200 };
    for (const unitsPerMm of [50, 25]) expect(read(one, [{ box: small, unitsPerMm }]).scale).toEqual(before);
    // Unless it shows the whole sheet was printed « to fit ».
    expect(read(one, [{ box: small, unitsPerMm: 51 }]).scale).toMatchObject({ reason: "view_scale_differs", view: { denominator: 51 } });
    expect(read(await sheet([]), plan(50)).scale).toMatchObject({ status: "unverified", reason: "no_scale" });
  });
});
