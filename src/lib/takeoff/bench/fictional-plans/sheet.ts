import { PDFDocument, PDFName, PDFString, StandardFonts, type PDFFont } from "pdf-lib";

// One sheet of a fictional plan (TI-747): a list of PDF operators written by hand, in paper millimetres with the
// origin at the bottom left of the sheet. Every drawing call is closed on itself (q … Q), so the order of the calls
// never changes what a later one paints. pdf-lib only wraps the content stream: the coordinates of the PDF are the
// numbers written here, rounded to a thousandth of a point (0.35 µm on paper).

export type Pt = readonly [number, number];

export const PT_PER_MM = 72 / 25.4;
export const A3_LANDSCAPE_MM = [420, 297] as const;

/** A stroke: its colour (#rrggbb), its width in points, its PDF dash pattern in points. */
export type Stroke = { color: string; width: number; dash?: readonly number[] };

export type TextOptions = { bold?: boolean; color?: string; align?: "left" | "center" | "right"; angle?: 0 | 90 };

/** The fixed dates and names every fictional PDF carries: the same bytes for the same drawing. */
const DOCUMENT_DATE = new Date(Date.UTC(2026, 11, 1));
const PRODUCER = "MergeOne · générateur de plans fictifs";

function number(value: number) {
  const text = (Math.round(value * 1000) / 1000).toFixed(3).replace(/\.?0+$/, "");
  return text === "-0" ? "0" : text;
}

function rgb(color: string) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!match) throw new Error(`Colour ${color} is not #rrggbb.`);
  return match.slice(1).map((channel) => number(Number.parseInt(channel, 16) / 255)).join(" ");
}

const point = ([x, y]: Pt) => `${number(x * PT_PER_MM)} ${number(y * PT_PER_MM)}`;

export class Sheet {
  private readonly operators: string[] = [];
  /** The names of the layers drawn on, in the order of their first use. */
  readonly layers: string[] = [];

  constructor(readonly width: number, readonly height: number, private readonly fonts: { regular: PDFFont; bold: PDFFont }) {}

  private strokeState(stroke: Stroke) {
    return `${rgb(stroke.color)} RG ${number(stroke.width)} w${stroke.dash ? ` [${stroke.dash.map(number).join(" ")}] 0 d` : ""}`;
  }

  /** One stroked path of several open polylines (each « m l l … »), painted by a single S. */
  polylines(lines: ReadonlyArray<readonly Pt[]>, stroke: Stroke) {
    const path = lines.filter((line) => line.length >= 2).map((line) => line.map((vertex, index) => `${point(vertex)} ${index === 0 ? "m" : "l"}`).join(" "));
    if (path.length > 0) this.operators.push(`q ${this.strokeState(stroke)} ${path.join(" ")} S Q`);
  }

  polyline(line: readonly Pt[], stroke: Stroke) {
    this.polylines([line], stroke);
  }

  line(from: Pt, to: Pt, stroke: Stroke) {
    this.polylines([[from, to]], stroke);
  }

  /** A closed polygon: filled (f), stroked (s), or both as two paths, the fill first, as a drawing tool exports them. */
  polygon(ring: readonly Pt[], paint: { stroke?: Stroke; fill?: string }) {
    const path = ring.map((vertex, index) => `${point(vertex)} ${index === 0 ? "m" : "l"}`).join(" ");
    if (paint.fill) this.operators.push(`q ${rgb(paint.fill)} rg ${path} h f Q`);
    if (paint.stroke) this.operators.push(`q ${this.strokeState(paint.stroke)} ${path} h S Q`);
  }

  rectangle(x: number, y: number, width: number, height: number, paint: { stroke?: Stroke; fill?: string }) {
    this.polygon([[x, y], [x + width, y], [x + width, y + height], [x, y + height]], paint);
  }

  /** A circle as four Bézier arcs (the reading flattens them into chords). */
  circle(centre: Pt, radius: number, stroke: Stroke) {
    const k = 0.5522847498 * radius;
    const [cx, cy] = centre;
    const curve = (a: Pt, b: Pt, c: Pt) => `${point(a)} ${point(b)} ${point(c)} c`;
    this.operators.push(`q ${this.strokeState(stroke)} ${point([cx + radius, cy])} m `
      + `${curve([cx + radius, cy + k], [cx + k, cy + radius], [cx, cy + radius])} ${curve([cx - k, cy + radius], [cx - radius, cy + k], [cx - radius, cy])} `
      + `${curve([cx - radius, cy - k], [cx - k, cy - radius], [cx, cy - radius])} ${curve([cx + k, cy - radius], [cx + radius, cy - k], [cx + radius, cy])} h S Q`);
  }

  /** Width in millimetres of a text at a size in points. */
  textWidth(text: string, size: number, bold = false) {
    return (bold ? this.fonts.bold : this.fonts.regular).widthOfTextAtSize(text, size) / PT_PER_MM;
  }

  /** A text whose baseline starts, is centred or ends at `at`; at 90° it reads from the bottom of the sheet to its top. */
  text(text: string, at: Pt, size: number, options: TextOptions = {}) {
    const font = options.bold ? this.fonts.bold : this.fonts.regular;
    const width = this.textWidth(text, size, options.bold);
    const shift = options.align === "center" ? -width / 2 : options.align === "right" ? -width : 0;
    const vertical = options.angle === 90;
    const origin: Pt = vertical ? [at[0], at[1] + shift] : [at[0] + shift, at[1]];
    const matrix = vertical ? "0 1 -1 0" : "1 0 0 1";
    this.operators.push(`q BT /${options.bold ? "F2" : "F1"} ${number(size)} Tf ${rgb(options.color ?? "#1c1c1c")} rg ${matrix} ${point(origin)} Tm `
      + `${font.encodeText(text).toString()} Tj ET Q`);
  }

  /** What `draw` paints goes to a layer (an optional content group), as a drawing tool exports its own. */
  layer(name: string, draw: () => void) {
    if (!this.layers.includes(name)) this.layers.push(name);
    this.operators.push(`/OC /L${this.layers.indexOf(name)} BDC`);
    draw();
    this.operators.push("EMC");
  }

  content() {
    return this.operators.join("\n");
  }
}

/**
 * A one-page PDF drawn by `draw`. Its bytes depend on the drawing alone: fixed dates and names, no object stream
 * (the page and its content stream stay plain objects any reader finds), a deflated content stream.
 */
export async function renderSheetPdf(input: { title: string; subject: string; size?: readonly [number, number]; draw: (sheet: Sheet) => void }) {
  const [width, height] = input.size ?? A3_LANDSCAPE_MM;
  const document = await PDFDocument.create({ updateMetadata: false });
  document.setTitle(input.title);
  document.setSubject(input.subject);
  document.setAuthor(PRODUCER);
  document.setCreator(PRODUCER);
  document.setProducer(PRODUCER);
  document.setCreationDate(DOCUMENT_DATE);
  document.setModificationDate(DOCUMENT_DATE);
  const regular = document.embedStandardFont(StandardFonts.Helvetica);
  const bold = document.embedStandardFont(StandardFonts.HelveticaBold);
  const sheet = new Sheet(width, height, { regular, bold });
  input.draw(sheet);
  const page = document.addPage([width * PT_PER_MM, height * PT_PER_MM]);
  const { context } = document;
  const layers = sheet.layers.map((name) => context.register(context.obj({ Type: "OCG", Name: PDFString.of(name) })));
  if (layers.length > 0) document.catalog.set(PDFName.of("OCProperties"), context.obj({ OCGs: layers, D: context.obj({ Order: layers }) }));
  page.node.set(PDFName.of("Resources"), context.obj({
    Font: context.obj({ F1: regular.ref, F2: bold.ref }),
    ...(layers.length > 0 ? { Properties: context.obj(Object.fromEntries(layers.map((layer, index) => [`L${index}`, layer]))) } : {}),
  }));
  page.node.set(PDFName.of("Contents"), document.context.register(document.context.flateStream(sheet.content())));
  return document.save({ useObjectStreams: false });
}
