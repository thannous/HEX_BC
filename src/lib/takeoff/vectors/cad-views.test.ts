// Numbered failures this file exists to catch, on a fictional A3 sheet drawn here, whose title block prints 1/50 and the
// format of the page, with the views AutoCAD writes in its file (/VP):
//  1. a sheet printed « to fit », or whose title block nobody changed, is measured at the title block's scale;
//  2. a right scale is lost: a drawing in metres, a detail at another scale, the entry of the sheet itself (whatever its
//     paper is measured in), a page turned since, a drawing printed without a layout, sheets published together;
//  3. a scale is kept that the file does not confirm: an entry nobody can read, a key plan beside a drawing without an entry,
//     the sheet's own entry alone, another sheet's views, a sheet resized since, a drawing in centimetres that is a detail in millimetres;
//  4. a scale proven by a dimension, given by a member or by his frames changes; so does a page without views;
//  5. the title block's ratio comes back by the preparation that retained it unchecked, or as an offer in one gesture.
import { PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { cartoucheHandScale, planTraceScale } from "@/lib/takeoff/plan-traces/scale";
import { preparationPageScale } from "./worker-server";
import { withCadPage } from "@/lib/takeoff/vectors/cad-page";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import { vectorPageRecord, VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { readRevisionScale } from "@/lib/takeoff/vectors/scale";

const SPAWN = { timeout: 60_000 } as const, PT_PER_MM = 72 / 25.4;
const A3 = { width: 1190.55, height: 841.89 };
type View = { box: number[]; unitsPerMm: number; /** Up the sheet, when it is not the same as across. */ up?: number };
const view = (unitsPerMm: number, x0: number, y0: number, x1: number, y1: number): View => ({ box: [x0, y0, x1, y1], unitsPerMm });
const half = view(50, 20, 20, 700, 400);
/** The entry of the sheet, a plan over three quarters of it, a detail in its corner. */
const sheet = (unitsPerMm = 1) => view(unitsPerMm, 0, 0, 1190, 841), plan = (unitsPerMm: number) => view(unitsPerMm, 20, 160, 1170, 820), detail = (unitsPerMm: number) => view(unitsPerMm, 20, 20, 400, 150);

type Drawn = { views?: View[] | string; title?: string[]; dimension?: string; encrypted?: boolean };
/** 200 mm of cold water: 10 m at 1/50. The dimension, when there is one, spans it. `views`: a word instead of the entries. */
async function draw({ views, title = ["ECHELLE : 1/50", "FORMAT A3"], dimension, encrypted }: Drawn) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), page = doc.addPage([A3.width, A3.height]), { context } = doc;
  const scale = (unitsPerMm: number) => [{ Type: "NumberFormat", U: PDFString.of(" "), C: PDFNumber.of(unitsPerMm / PT_PER_MM) }];
  const end = 150 + 200 * PT_PER_MM, tick = (x: number) => `${x - 3} 497 m ${x + 3} 503 l S`;
  page.node.set(PDFName.of("Resources"), context.obj({ Font: { F1: font.ref } }));
  page.node.set(PDFName.of("Contents"), context.register(context.stream([
    "0.5 w BT /F1 8 Tf 40 780 Td (EF) Tj ET 0 0 1 RG 60 783 m 100 783 l S", `150 600 m ${end} 600 l S 0 0 0 RG`,
    ...title.map((str, row) => `BT /F1 8 Tf 900 ${60 - 20 * row} Td (${str}) Tj ET`),
    ...(dimension ? [`0.2 w 150 500 m ${end} 500 l S`, tick(150), tick(end), `BT /F1 8 Tf ${(150 + end) / 2 - 10} 503 Td (${dimension}) Tj ET`] : []),
  ].join("\n"))));
  if (typeof views === "string" || views?.length === 0) page.node.set(PDFName.of("Measure"), PDFName.of("Elsewhere"));
  if (views) page.node.set(PDFName.of("VP"), typeof views === "string" ? PDFName.of(views) : context.obj(views.map(({ box, unitsPerMm, up }) => ({ Type: "Viewport", BBox: box,
    Measure: { Type: "Measure", Subtype: "RL", R: PDFString.of(" "), X: scale(unitsPerMm), ...(up && { Y: scale(up) }) } }))));
  if (encrypted) context.trailerInfo.Encrypt = context.obj({ Filter: "Standard", V: 1, R: 2, P: -4 });
  return doc.save({ useObjectStreams: false });
}
const extract = async (drawn: Drawn) => extractVectorPage(await draw(drawn), 1);
type Options = Parameters<typeof readVectorPage>[1];
/** The stored record of a page, what it measures, and what a revision may carry over. */
async function read(drawn: Drawn, options: Options = {}) {
  const page = await extract(drawn), reading = readVectorPage(page, { clock: () => 0, ...options });
  const { scale } = VectorPageRecordSchema.parse(vectorPageRecord(reading, { level: null, zone: null, source: null }));
  return { scale, metres: reading.networks!.totals.map(({ network, length_m }) => [network, length_m]), carried: readRevisionScale(page) };
}
const kept = { scale: { status: "format", denominator: 50, cartouche: { denominator: 50 } }, metres: [["EF", 10]], carried: { denominator: 50 } };
const withdrawn = { scale: { status: "unverified", reason: "no_dimension_format_unknown", denominator: null }, metres: [["EF", null]], carried: null };

describe("a printed scale that only the format confirms", () => {
  it.each<[string, View[]]>([
    ["in millimetres", [sheet(), plan(50)]],
    ["in metres", [sheet(), plan(0.05)]],
    ["beside a detail at another scale", [detail(20), sheet(), plan(49.95)]],
    ["on a paper in centimetres", [sheet(0.1), plan(0.05), detail(0.02)]],
    ["on a paper in inches", [sheet(1 / 25.4), plan(50)]],
    ["on a page turned since", [view(1, 0, 0, 841, 1190), view(50, 20, 20, 700, 1170)]],
    ["among sheets at the same scale", [sheet(), plan(50), sheet(), detail(50)]],
  ])("is used when the main view has it, %s", SPAWN, async (_, views) => {
    expect(await read({ views })).toMatchObject(kept);
  });

  it.each<[string, View[] | string]>([
    ["at another scale in millimetres", [sheet(), plan(77)]],
    ["at another scale in metres", [sheet(), plan(0.1)]],
    ["a little smaller than printed, « to fit »", [sheet(), plan(51)]],
    ["at another scale, beside a detail at the printed one", [sheet(), plan(100), detail(50)]],
    ["at the printed scale for one half, at another for the other", [sheet(), view(50, 20, 160, 600, 820), view(100, 610, 160, 1100, 820)]],
    ["on a paper in centimetres, which is no plan at 1/100", [sheet(0.1), plan(0.02)]],
    ["at 1/5 in millimetres, or at 1/50 in centimetres", [sheet(), plan(5)]],
    ["without a scale", [sheet(), { ...plan(77), unitsPerMm: 0 }, half]],
    ["without a frame", [sheet(), { ...plan(77), box: [20, 160] }, half]],
    ["stretched one way", [sheet(), { ...plan(50), up: 77 }, half]],
    ["not even in a list", "Broken"],
    ["without an entry, a key plan having the printed scale", [sheet(), view(50, 900, 20, 1170, 150)]],
    ["without an entry, but for the sheet", [sheet()]],
    ["at a scale its sheet shares with none of the others", [sheet(), plan(50), sheet(), detail(20)]],
    ["on a sheet reduced since", [view(1, 0, 0, 1684, 1190), view(50, 20, 200, 1660, 1170)]],
    ["on a sheet enlarged since", [view(1, 0, 0, 595, 421), view(50, 10, 40, 585, 410)]],
  ])("is not used when the main view is %s", SPAWN, async (_, views) => {
    expect(await read({ views })).toMatchObject(withdrawn);
  });

  it("is denied in a file that holds views nobody can read, and checked in one that is protected", SPAWN, async () => {
    const views = [sheet(), plan(77)], page = await extract({});
    expect((await withCadPage(Buffer.from("%PDF-1.7 /VP /Measure"), page)).viewScales).toEqual([]);
    // A measuring annotation is no view.
    expect(await withCadPage(Buffer.from("%PDF-1.7 /Measure"), page)).toBe(page);
    expect((await withCadPage(await draw({ views, encrypted: true }), page)).viewScales).toEqual([expect.closeTo(77, 6)]);
  });

  it("is used on a drawing printed without a layout, unless it may be the sheet of a paper in centimetres", SPAWN, async () => {
    expect(await read({ views: [view(0.05, 5, 5, 1185, 836)] })).toMatchObject(kept);
    expect(await read({ views: [sheet(0.1)], title: ["ECHELLE : 1/100", "FORMAT A3"] })).toMatchObject(withdrawn);
  });

  it("changes nothing without views", SPAWN, async () => {
    for (const views of [undefined, []]) {
      expect(await extract({ views })).not.toHaveProperty("viewScales");
      expect(await read({ views })).toMatchObject(kept);
    }
  });

  it("waits for a dimension posed by hand, without offering the title block's ratio", SPAWN, async () => {
    const { scale } = await read({ views: [sheet(), plan(100)] }), points = [{ x: 0.2, y: 0.3 }, { x: 0.4, y: 0.3 }];
    const shape = { kind: "length" as const, points }, hand = { from: points[0], to: points[1], length: (0.2 * A3.width) / PT_PER_MM / 10, unit: "m" as const };
    expect(planTraceScale({ scale, hand: null, size: A3, shape })).toMatchObject({ usable: false, sentence: "Échelle non vérifiée : posez-la sur une cote connue." });
    expect(planTraceScale({ scale, hand, size: A3, shape })).toMatchObject({ usable: true, denominator: expect.closeTo(100, 6), provenance: { kind: "hand" } });
    expect(cartoucheHandScale(scale, A3)).toBeNull();
  });

  it("is not used either once the preparation retained it unchecked", SPAWN, async () => {
    const calibration = { page: 1, denominator: 50, source: "Rapport fictif", printed: true as const };
    expect(await read({ views: [sheet(), plan(77)] }, { calibration })).toMatchObject(withdrawn);
    expect(await read({ views: [sheet(), plan(50)] }, { calibration })).toMatchObject({ scale: { status: "calibrated", denominator: 50 }, metres: [["EF", 10]] });
  });
});

describe("any other scale", () => {
  const against = [sheet(), plan(77), detail(5)];
  const zones = [{ ratio: 100, include: true, bounds: { x0: 100, y0: 100, x1: 900, y1: 500 }, reference: { from: { x: 150, y: 242 }, to: { x: 350, y: 242 }, metres: (200 / PT_PER_MM) / 10 } }];
  it.each<[string, Drawn, Options, object]>([
    ["proven by a dimension", { dimension: "10.00" }, {}, { status: "verified", denominator: 50 }],
    ["contradicted by a dimension", { dimension: "9.00" }, {}, { status: "unverified", reason: "dimension_mismatch" }],
    ["given by a member", {}, { calibration: { page: 1, denominator: 25, source: "Cote fictive", span_pt: 150 } }, { status: "calibrated", denominator: 25 }],
    ["given by a member's frames", {}, { sheet: { page: 1, ...A3, zones } }, { status: "zoned" }],
    ["printed on a page that names no format", { title: ["ECHELLE : 1/50"] }, {}, { status: "unverified", reason: "no_dimension_format_unknown", cartouche: { denominator: 50 } }],
    ["not printed", { title: [] }, {}, { status: "unverified", reason: "no_scale" }],
  ])("is left as it is: %s", SPAWN, async (_, drawn, options, scale) => {
    const before = await read(drawn, options), after = await read({ ...drawn, views: against }, options);
    expect(before.scale).toMatchObject(scale);
    expect([after.scale, after.metres]).toEqual([before.scale, before.metres]);
  });
});

it.each([
  [77, "cartouche_format", null],
  [50, "cartouche_format", 50],
  [77, "confirmed", 50],
] as const)("checks the original image scale for a 1/%i drawing (%s)", async (ratio, basis, expected) => {
  const bytes = await draw({ views: [sheet(), plan(ratio)] });
  const snapshot = { preparation: { conventions: { measurement_basis: "dimensioned" }, sources: [{
    active: true, confirmed: true, document_id: "plan", content_hash: "a", document_name: "Plan.pdf",
    sheet_scales: { sha256: "a", pages: [{ page: 1, denominator: 50, basis }] },
  }] } };
  expect(await preparationPageScale(snapshot as never, "plan", 1, bytes)).toBe(expected);
});
