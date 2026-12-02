import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";

// A fictional vector plan for the TI-662 journeys (TKW08, TKW09), built here so
// that its expected reading is known exactly: one A3 landscape page labelled
// « Echelle 1/50 » and « Format A3 » (no cote: the scale is « format »), an EF
// layer with a 100 mm pipe (5.00 m at 1/50) labelled « EF - PER DN 16 », an
// EU/EV layer with a 60 mm pipe (3.00 m) labelled « EU/EV - PVC DN 40 », and a
// MURS layer with a closed 80 × 70 mm room (4.00 × 3.50 m = 14.00 m²) printed
// « Local fictif 13.80 m2 »: its measure is the polygon's area, the printed
// surface its control. No frame encloses the pipes (a dark rectangle around
// networks alone is a detail frame and is not measured), and the room holds
// none. Without its printed scale (TKW09), only a confirmed calibration gives
// the page a scale. Codes are generic; nothing comes from a real plan.

export const VECTOR_PLAN = {
  pageSize: [1190.55, 841.89] as [number, number],
  denominator: 50,
  networks: [
    { layer: "RES_EF", network: "EF", designation: "EF PER DN 16", length_m: 5, sheet_mm: 100, y: 500, label: "EF - PER DN 16" },
    { layer: "RES_EU-EV", network: "EUV", designation: "EU/EV PVC DN 40", length_m: 3, sheet_mm: 60, y: 300, label: "EU/EV - PVC DN 40" },
  ],
  /** Lower-left corner (x, y) in PDF points, y up; the label inside, away from the walls. */
  room: { layer: "MURS", room: "Local fictif", designation: "Surface « Local fictif »", area_m2: 14, printed_m2: 13.8, x: 650, y: 400,
    width_mm: 80, height_mm: 70, label: "Local fictif 13.80 m2" },
} as const;

const POINTS_PER_MM = 72 / 25.4;

export const CALIBRATION_DIMENSIONS = [
  { x: 140, y: 120, metres: 4.8768, label: "Reference - 4876,8 mm" },
  { x: 140, y: 175, metres: 2.4638, label: "Controle A - 2438,4 mm" },
  { x: 140, y: 230, metres: 2.5146, label: "Controle B - 2438,4 mm" },
] as const;

export function calibrationDimensionEnd(mark: typeof CALIBRATION_DIMENSIONS[number]) {
  return mark.x + mark.metres * 1000 / VECTOR_PLAN.denominator * POINTS_PER_MM;
}

/** `titleBlock`: lines printed in the lower-right corner, where a title block is read (absent: the historical bytes). */
export async function buildVectorPlanPdf({ printedScale = true, titleBlock = [], calibrationDimensions = false }: {
  printedScale?: boolean; titleBlock?: string[]; calibrationDimensions?: boolean;
} = {}) {
  const doc = await PDFDocument.create();
  doc.setTitle("ARMY fictional vector plan");
  doc.setCreationDate(new Date("2026-01-01T00:00:00Z"));
  doc.setModificationDate(new Date("2026-01-01T00:00:00Z"));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const layers = [...VECTOR_PLAN.networks.map((entry) => entry.layer), VECTOR_PLAN.room.layer]
    .map((name) => doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of(name) })));
  doc.catalog.set(PDFName.of("OCProperties"), doc.context.obj({ OCGs: layers, D: { Order: layers, ON: layers } }));
  const text = (str: string, x: number, y: number, size: number) => `BT /F1 ${size} Tf ${x} ${y} Td (${str}) Tj ET`;
  const content = ["0 g"];
  VECTOR_PLAN.networks.forEach((entry, index) => {
    const x0 = 200;
    const x1 = x0 + entry.sheet_mm * POINTS_PER_MM;
    content.push(`/OC /oc${index} BDC`, "0 0 1 RG 1 w", `${x0} ${entry.y} m ${x1.toFixed(3)} ${entry.y} l S`, text(entry.label, x0 + 30, entry.y + 3, 6), "EMC");
  });
  const { room } = VECTOR_PLAN;
  const width = room.width_mm * POINTS_PER_MM;
  const height = room.height_mm * POINTS_PER_MM;
  content.push(`/OC /oc${VECTOR_PLAN.networks.length} BDC`, "0 G 0.5 w");
  if (calibrationDimensions) {
    // The same floor with one densely sampled edge, beyond the viewer's contour limit.
    const subdivisions = 2100;
    content.push(`${room.x} ${room.y} m`,
      ...Array.from({ length: subdivisions }, (_, index) => `${(room.x + width * (index + 1) / subdivisions).toFixed(3)} ${room.y} l`),
      `${(room.x + width).toFixed(3)} ${(room.y + height).toFixed(3)} l ${room.x} ${(room.y + height).toFixed(3)} l h S`);
  } else {
    content.push(`${room.x} ${room.y} ${width.toFixed(3)} ${height.toFixed(3)} re S`);
  }
  content.push(text(room.label, room.x + 40, room.y + 100, 8), "EMC");
  if (calibrationDimensions) {
    // The operator checks a portion of one calibrated drawing. Each network and the room have known dimensions at 1/50.
    content.push(text("Echelle 1:50", 75, 750, 9));
    for (const mark of CALIBRATION_DIMENSIONS) {
      const y = VECTOR_PLAN.pageSize[1] - mark.y;
      const end = calibrationDimensionEnd(mark);
      content.push("0 G 0.25 w", `${mark.x} ${y} m ${end} ${y} l S`, text(mark.label, mark.x, y + 8, 8));
    }
  }
  if (printedScale) content.push(text("Echelle 1/50", 950, 80, 10));
  content.push(text("Format A3", 950, 62, 10));
  // WinAnsi octal escapes keep « Â » and « É » printable by the standard font.
  titleBlock.forEach((line, index) => content.push(text(line.replaceAll("Â", "\\302").replaceAll("É", "\\311"), 980, 160 - index * 14, 9)));
  const page = doc.addPage(VECTOR_PLAN.pageSize);
  page.node.set(PDFName.of("Resources"), doc.context.obj({
    Font: doc.context.obj({ F1: font.ref }),
    Properties: doc.context.obj(Object.fromEntries(layers.map((layer, index) => [`oc${index}`, layer]))),
  }));
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(content.join("\n"))));
  if (calibrationDimensions) {
    const otherSheet = doc.addPage(VECTOR_PLAN.pageSize);
    otherSheet.drawText("Feuille 2 - cote independante 6,00 m", { x: 100, y: 400, font, size: 12 });
  }
  return doc.save({ useObjectStreams: false });
}
