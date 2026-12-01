import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";

type Point = readonly [number, number];
type Run = {
  sheet: "both" | "overview" | "detail";
  status: "shared" | "missing_from_detail" | "outside_detail" | "legend_sample";
  from: Point;
  to: Point;
  length_m: number;
  dashed?: true;
};

/** TI-699. Coordinates and lengths in building metres, independent of the PDF reader and D14. */
export const OVERVIEW_DETAIL_PLANS = {
  level: "R+1",
  pageSize_pt: [1190.55, 841.89] as [number, number],
  designation: "EF Inox 316L DN 22",
  sheets: {
    overview: { fileName: "plan-ensemble-R+1-Z1.pdf", denominator: 100, offset: [70, 125] },
    detail: { fileName: "plan-detail-R+1-Z2.pdf", denominator: 50, offset: [90, 75] },
  },
  footprint: [[1, 1], [13, 1], [13, 5], [5, 5], [5, 13], [1, 13]] as readonly Point[],
  runs: {
    common: { sheet: "both", status: "shared", from: [2, 2], to: [12, 2], length_m: 10 },
    return: { sheet: "both", status: "shared", from: [2, 4], to: [12, 4], length_m: 10 },
    riser: { sheet: "both", status: "shared", from: [2, 4], to: [2, 12], length_m: 8 },
    dashed: { sheet: "both", status: "shared", from: [4, 4], to: [4, 12], length_m: 8, dashed: true },
    missing: { sheet: "overview", status: "missing_from_detail", from: [7, 3], to: [10, 3], length_m: 3 },
    notch: { sheet: "overview", status: "outside_detail", from: [7, 8], to: [11, 8], length_m: 4 },
    beyondDetail: { sheet: "overview", status: "outside_detail", from: [13.5, 10], to: [16.5, 10], length_m: 3 },
    legend: { sheet: "detail", status: "legend_sample", from: [14, 12.5], to: [17, 12.5], length_m: 3 },
  } satisfies Record<string, Run>,
  expected: {
    overview_m: 46,
    detail_m: 36,
    uncovered_m: 3,
    shared_m: 36,
    overview_after_removal_m: 7,
    estimate_after_removal_m: 43,
    estimate_after_acceptance_m: 46,
  },
} as const;

export type OverviewDetailSheet = keyof typeof OVERVIEW_DETAIL_PLANS.sheets;

const POINTS_PER_MM = 72 / 25.4;

export async function buildOverviewDetailPdf(sheet: OverviewDetailSheet) {
  const { denominator, offset } = OVERVIEW_DETAIL_PLANS.sheets[sheet];
  const doc = await PDFDocument.create();
  doc.setTitle(`ARMY fictional ${sheet} plan`);
  doc.setCreationDate(new Date("2026-01-01T00:00:00Z"));
  doc.setModificationDate(new Date("2026-01-01T00:00:00Z"));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const layers = ["RES_EF", "MURS"].map((name) =>
    doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of(name) })));
  doc.catalog.set(PDFName.of("OCProperties"), doc.context.obj({ OCGs: layers, D: { Order: layers, ON: layers } }));
  const pointsPerMetre = (1000 / denominator) * POINTS_PER_MM;
  const point = ([x, y]: Point) => `${(offset[0] + x * pointsPerMetre).toFixed(3)} ${(offset[1] + y * pointsPerMetre).toFixed(3)}`;
  const text = (value: string, at: Point, size = 6) => `BT /F1 ${size} Tf ${point(at)} Td (${value}) Tj ET`;
  const line = (start: Point, end: Point) => `${point(start)} m ${point(end)} l S`;
  const content = ["0 g", "/OC /oc0 BDC", "0 0 1 RG 1 w"];
  for (const [name, run] of Object.entries(OVERVIEW_DETAIL_PLANS.runs) as Array<[string, Run]>) {
    if (run.sheet !== "both" && run.sheet !== sheet) continue;
    if (run.dashed) {
      // One axis of 8 m, printed as 16 marks of 0.4 m at 0.5 m pitch.
      content.push(`[${(0.4 * pointsPerMetre).toFixed(3)} ${(0.1 * pointsPerMetre).toFixed(3)}] 0 d`,
        line(run.from, run.to), "[] 0 d");
      continue;
    } else {
      content.push(line(run.from, run.to));
    }
    const labelAt: Point = [run.from[0] + 0.12, run.from[1] + 0.12];
    content.push(text(name === "legend" ? "EF - Inox 316L DN 28" : "EF - Inox 316L DN 22", labelAt, name === "legend" ? 6 : 5));
  }
  content.push("EMC", "/OC /oc1 BDC", "0.5 G 0.5 w");
  const footprint = sheet === "detail" ? OVERVIEW_DETAIL_PLANS.footprint : [[1, 1], [17.5, 1], [17.5, 13], [1, 13]] as const;
  content.push(footprint.map((vertex, index) => `${point(vertex)} ${index === 0 ? "m" : "l"}`).join(" ") + " h S");
  // Non-repeating walls and room labels shared by the two sheets register the drawing, independent of the network.
  for (let index = 0; index < 24; index += 1) {
    const x = 1.25 + (index % 3) * 0.15;
    const y = 1.2 + index * 0.43;
    content.push(line([x, y], [x + 1 + (index % 6) * 0.32, y]));
  }
  content.push(text("Bureau fictif 101", [2.4, 5.2]), text("Salle de reunion", [2.7, 6.6]),
    text("Local technique", [2.3, 8.3]), text("Archives fictives", [2.6, 10.1]), "EMC");
  if (sheet === "detail") content.push(text("Legende EF", [14, 12.8], 8));
  content.push(
    `BT /F1 10 Tf 950 65 Td (Echelle 1/${denominator}) Tj ET`,
    "BT /F1 10 Tf 950 48 Td (Format A3) Tj ET",
    `BT /F1 10 Tf 950 31 Td (Plan R+1 ${sheet === "overview" ? "Z1" : "Z2"}) Tj ET`,
  );
  const page = doc.addPage(OVERVIEW_DETAIL_PLANS.pageSize_pt);
  page.node.set(PDFName.of("Resources"), doc.context.obj({
    Font: doc.context.obj({ F1: font.ref }),
    Properties: doc.context.obj({ oc0: layers[0], oc1: layers[1] }),
  }));
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(content.join("\n"))));
  return doc.save({ useObjectStreams: false });
}
