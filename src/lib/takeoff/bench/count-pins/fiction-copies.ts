import { createHash } from "node:crypto";
import { degrees, PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { vectorPattern, vectorSymbolHits } from "../../count-marks-symbol-vector";
import { extractVectorPage } from "../../vectors/extraction";
import type { Box } from "../../vectors/geometry";

/**
 * The count bench's fictional copies: one page per rule of the copies' judgement (symbol-doubts.ts), a model framed by the
 * member and, around it, its true copies and the drawings that only look like it. Each is read as « Symboles identiques »
 * and the search across sheets read it (vectorPattern, vectorSymbolHits): a true copy counted is a true count, a lookalike
 * counted a false count; either asked as a question is not counted.
 */

/** What the reading should answer for a drawing: counted, asked, or neither (set aside, or not the symbol at all). */
export type CopyVerdict = "counted" | "question" | "none";
type Pen = "black" | "near-black" | "grey" | "blue";
type Copy = { x: number; y: number; scenario: string; truth: boolean; expected: CopyVerdict;
  scale?: number; angle?: number; pen?: Pen; lettering?: string | null; digit?: keyof typeof DIGITS | null;
  paint?: "stroke" | "fill+stroke" | "fill-then-stroke" };
type Family = { id: string; rule: string; drawing: "bubble" | "box" | "valve" | "square" | "triangle"; copies: Copy[] };

const WIDTH = 480;
const HEIGHT = 420;
const PENS: Record<Pen, RGB> = {
  black: rgb(0, 0, 0), "near-black": rgb(26 / 255, 26 / 255, 26 / 255), grey: rgb(0.5, 0.5, 0.5), blue: rgb(0, 0.35, 0.9),
};
/** Digits drawn in strokes inside a bubble of radius 8, as segments in the bubble's frame (y down). */
const DIGITS = {
  "1": [[0, -5, 0, 5]],
  "4": [[0, -5, 0, 5], [0, -5, -4, 2], [-4, 2, 3, 2]],
  "2": [[-3, -3, 0, -5], [0, -5, 3, -3], [3, -3, -3, 5], [-3, 5, 3, 5]],
} as const;
const VALVE = [[-6, -4, -6, 4], [-6, 4, 6, -4], [6, -4, 6, 4], [6, 4, -6, -4], [0, 0, 0, -7], [-3, -7, 3, -7]];

const row = (y: number, ...copies: Omit<Copy, "y">[]) => copies.map((copy) => ({ ...copy, y }));
export const COPY_FAMILIES: Family[] = [
  { id: "bulle-texte", rule: "texte", drawing: "bubble", copies: [
    ...row(80, { x: 60, scenario: "modèle « 1 »", truth: true, expected: "counted", lettering: "1" },
      { x: 160, scenario: "même texte", truth: true, expected: "counted", lettering: "1" },
      { x: 260, scenario: "même texte, un peu plus grande", truth: true, expected: "counted", lettering: "1", scale: 1.1 },
      { x: 360, scenario: "même texte", truth: true, expected: "counted", lettering: "1" }),
    ...row(220, { x: 60, scenario: "autre texte « 2 »", truth: false, expected: "none", lettering: "2" },
      { x: 160, scenario: "autre texte « 2 »", truth: false, expected: "none", lettering: "2" },
      { x: 260, scenario: "autre texte « 12 »", truth: false, expected: "none", lettering: "12" },
      { x: 360, scenario: "bulle vide", truth: false, expected: "question", lettering: null }),
  ] },
  { id: "boite-texte", rule: "texte", drawing: "box", copies: [
    ...row(80, { x: 60, scenario: "modèle « VMC »", truth: true, expected: "counted", lettering: "VMC" },
      { x: 160, scenario: "même texte", truth: true, expected: "counted", lettering: "VMC" },
      { x: 260, scenario: "même texte espacé « V M C »", truth: true, expected: "counted", lettering: "V M C" },
      { x: 360, scenario: "même texte en minuscules", truth: true, expected: "counted", lettering: "vmc" }),
    ...row(220, { x: 60, scenario: "même texte, tournée d'un quart", truth: true, expected: "counted", lettering: "VMC", angle: -90 },
      { x: 160, scenario: "autre texte « VMR »", truth: false, expected: "none", lettering: "VMR" },
      { x: 260, scenario: "autre texte « EXT »", truth: false, expected: "none", lettering: "EXT" },
      { x: 360, scenario: "boîte vide", truth: false, expected: "question", lettering: null }),
  ] },
  { id: "bulle-traits", rule: "chiffre en traits", drawing: "bubble", copies: [
    ...row(80, { x: 60, scenario: "modèle « 1 » en traits", truth: true, expected: "counted", digit: "1" },
      { x: 160, scenario: "même chiffre", truth: true, expected: "counted", digit: "1" },
      { x: 260, scenario: "même chiffre, tournée d'un quart", truth: true, expected: "counted", digit: "1", angle: 90 },
      { x: 360, scenario: "même chiffre", truth: true, expected: "counted", digit: "1" }),
    ...row(220, { x: 60, scenario: "« 4 » qui partage le jambage", truth: false, expected: "none", digit: "4" },
      { x: 160, scenario: "« 4 » qui partage le jambage", truth: false, expected: "none", digit: "4" },
      { x: 260, scenario: "autre chiffre « 2 »", truth: false, expected: "none", digit: "2" },
      { x: 360, scenario: "bulle vide, sans le chiffre du modèle", truth: false, expected: "none", digit: null }),
  ] },
  { id: "plume", rule: "plume", drawing: "valve", copies: [
    ...row(80, { x: 60, scenario: "modèle noir", truth: true, expected: "counted" },
      { x: 160, scenario: "même plume", truth: true, expected: "counted", angle: 90 },
      { x: 260, scenario: "noir d'export (#1a1a1a)", truth: true, expected: "counted", pen: "near-black" },
      { x: 360, scenario: "même plume", truth: true, expected: "counted" }),
    ...row(220, { x: 60, scenario: "gris (existant)", truth: false, expected: "question", pen: "grey" },
      { x: 160, scenario: "gris (existant)", truth: false, expected: "question", pen: "grey", angle: 180 },
      { x: 260, scenario: "bleu (autre réseau)", truth: false, expected: "question", pen: "blue" }),
  ] },
  { id: "taille", rule: "taille", drawing: "valve", copies: [
    ...row(80, { x: 60, scenario: "modèle", truth: true, expected: "counted" },
      { x: 140, scenario: "même taille", truth: true, expected: "counted" },
      { x: 220, scenario: "0,9 fois", truth: true, expected: "counted", scale: 0.9 },
      { x: 300, scenario: "1,12 fois", truth: true, expected: "counted", scale: 1.12 },
      { x: 380, scenario: "même taille", truth: true, expected: "counted", angle: 270 }),
    ...row(220, { x: 60, scenario: "0,75 fois", truth: false, expected: "question", scale: 0.75 },
      { x: 160, scenario: "1,35 fois", truth: false, expected: "question", scale: 1.35 },
      { x: 260, scenario: "1,6 fois", truth: false, expected: "question", scale: 1.6 },
      { x: 360, scenario: "deux fois", truth: false, expected: "question", scale: 2 }),
  ] },
  { id: "plein", rule: "remplissage", drawing: "square", copies: [
    ...row(80, { x: 60, scenario: "modèle plein", truth: true, expected: "counted", paint: "fill+stroke" },
      { x: 160, scenario: "plein", truth: true, expected: "counted", paint: "fill+stroke" },
      { x: 260, scenario: "plein, contour tracé à part", truth: true, expected: "counted", paint: "fill-then-stroke" }),
    ...row(220, { x: 60, scenario: "creux", truth: false, expected: "question", paint: "stroke" },
      { x: 160, scenario: "creux", truth: false, expected: "question", paint: "stroke" }),
  ] },
  { id: "creux", rule: "remplissage", drawing: "triangle", copies: [
    ...row(80, { x: 60, scenario: "modèle creux", truth: true, expected: "counted", paint: "stroke" },
      { x: 160, scenario: "creux", truth: true, expected: "counted", paint: "stroke", angle: 180 },
      { x: 260, scenario: "creux", truth: true, expected: "counted", paint: "stroke" }),
    ...row(220, { x: 60, scenario: "plein", truth: false, expected: "question", paint: "fill+stroke" },
      { x: 160, scenario: "plein, contour tracé à part", truth: false, expected: "question", paint: "fill-then-stroke" }),
  ] },
];

/** The box the member frames around a family's model (its first copy), in the page's points. */
function modelBox(family: Family): Box {
  const { x, y } = family.copies[0];
  const r = family.drawing === "box" ? 15 : 10;
  return { x0: x - r, y0: y - r, x1: x + r, y1: y + r };
}

function drawCopy(page: PDFPage, font: PDFFont, family: Family, copy: Copy) {
  const s = copy.scale ?? 1, angle = ((copy.angle ?? 0) * Math.PI) / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  // The copy's frame, y down as the extraction reads the page, to the PDF's.
  const at = (a: number, b: number) => ({ x: copy.x + s * (a * cos - b * sin), y: HEIGHT - (copy.y + s * (a * sin + b * cos)) });
  const pen = PENS[copy.pen ?? "black"];
  const line = (a: number, b: number, u: number, v: number) =>
    page.drawLine({ start: at(a, b), end: at(u, v), color: pen, thickness: 0.6 });
  const polygon = (corners: number[][], paint: Copy["paint"] = "stroke") => {
    const d = corners.map(([a, b], k) => { const p = at(a, b); return (k ? "L" : "M") + p.x + " " + (HEIGHT - p.y); }).join(" ") + " Z";
    const outline = { borderColor: pen, borderWidth: 0.6 };
    if (paint === "fill+stroke") page.drawSvgPath(d, { x: 0, y: HEIGHT, color: pen, ...outline });
    else if (paint === "fill-then-stroke") {
      page.drawSvgPath(d, { x: 0, y: HEIGHT, color: pen });
      page.drawSvgPath(d, { x: 0, y: HEIGHT, ...outline });
    } else page.drawSvgPath(d, { x: 0, y: HEIGHT, ...outline });
  };
  const text = (str: string, size: number) => {
    const width = font.widthOfTextAtSize(str, size * s);
    const origin = at(-width / s / 2, 0.36 * size);
    page.drawText(str, { ...origin, size: size * s, font, color: pen, rotate: degrees(-(copy.angle ?? 0)) });
  };
  if (family.drawing === "bubble" && copy.digit !== undefined) {
    // A bubble of a block: its circle's four curves turn with it, not closed, as many exports draw them.
    const k = 8 * 0.5523;
    const curves = [[-8, 0], [-8, -k, -k, -8, 0, -8], [k, -8, 8, -k, 8, 0], [8, k, k, 8, 0, 8], [-k, 8, -8, k, -8, 0]];
    const d = curves.map((c, n) => (n ? "C" : "M") + Array.from({ length: c.length / 2 }, (_, j) => {
      const p = at(c[2 * j], c[2 * j + 1]);
      return p.x + " " + (HEIGHT - p.y);
    }).join(" ")).join(" ");
    page.drawSvgPath(d, { x: 0, y: HEIGHT, borderColor: pen, borderWidth: 0.6 });
    for (const [a, b, u, v] of copy.digit ? DIGITS[copy.digit] : []) line(a, b, u, v);
  } else if (family.drawing === "bubble") {
    page.drawCircle({ x: copy.x, y: HEIGHT - copy.y, size: 8 * s, borderColor: pen, borderWidth: 0.6 });
    if (copy.lettering) text(copy.lettering, 8);
  } else if (family.drawing === "box") {
    polygon([[-12, -5], [12, -5], [12, 5], [-12, 5]]);
    if (copy.lettering) text(copy.lettering, 6);
  } else if (family.drawing === "valve") {
    for (const [a, b, u, v] of VALVE) line(a, b, u, v);
  } else if (family.drawing === "square") {
    polygon([[-5, -5], [5, -5], [5, 5], [-5, 5]], copy.paint);
  } else {
    polygon([[-6, 5], [0, -6], [6, 5]], copy.paint);
  }
}

/** The fictional copies' PDF, one page per family, in COPY_FAMILIES' order. */
export async function fictionalCopySheets() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setCreationDate(new Date(0));
  pdf.setModificationDate(new Date(0));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const family of COPY_FAMILIES) {
    const page = pdf.addPage([WIDTH, HEIGHT]);
    for (const copy of family.copies) drawCopy(page, font, family, copy);
  }
  return pdf.save();
}

/** Within this distance of a drawing's centre, in points, a copy found is that drawing. */
const SAME_PLACE = 3;

type Tally = { truth: number; trueCounts: number; falseCounts: number; questionsOnTruth: number; questionsElsewhere: number;
  missed: number; setAside: number };
const tally = (): Tally => ({ truth: 0, trueCounts: 0, falseCounts: 0, questionsOnTruth: 0, questionsElsewhere: 0, missed: 0, setAside: 0 });

/**
 * Each family read as the product reads it, each drawing's verdict against the expected one, and the tallies: true counts
 * (true copies counted), false counts (anything else counted), questions on a true copy or elsewhere, true copies missed
 * (neither counted nor asked), copies set aside (their lettering differs). A reader without doubts counts every copy.
 */
export async function measureCopies() {
  const bytes = await fictionalCopySheets();
  const total = tally();
  const families = [];
  for (const [index, family] of COPY_FAMILIES.entries()) {
    const page = await extractVectorPage(bytes, index + 1, { includeFilledSymbols: true });
    const box = modelBox(family);
    const pattern = vectorPattern(page, { x0: box.x0 / page.width, y0: box.y0 / page.height, x1: box.x1 / page.width, y1: box.y1 / page.height });
    if (!pattern) throw new Error("No pattern for " + family.id);
    const found: { hits: { x: number; y: number; doubts?: readonly string[] }[]; setAside?: number } =
      vectorSymbolHits(page, pattern, performance.now() + 10_000);
    const counts = tally();
    counts.setAside = found.setAside ?? 0;
    const claimed = new Set<number>();
    const drawings = family.copies.map((copy) => {
      const hit = found.hits.findIndex((h, k) => !claimed.has(k) && Math.hypot(h.x - copy.x, h.y - copy.y) <= SAME_PLACE);
      if (hit >= 0) claimed.add(hit);
      const doubts = hit >= 0 ? [...found.hits[hit].doubts ?? []] : [];
      const verdict: CopyVerdict = hit < 0 ? "none" : doubts.length ? "question" : "counted";
      return { scenario: copy.scenario, truth: copy.truth, expected: copy.expected, verdict, doubts };
    });
    for (const { truth, verdict } of drawings) {
      if (truth) counts.truth++;
      if (verdict === "counted") counts[truth ? "trueCounts" : "falseCounts"]++;
      else if (verdict === "question") counts[truth ? "questionsOnTruth" : "questionsElsewhere"]++;
      else if (truth) counts.missed++;
    }
    // A copy found away from every drawing of the family is no copy of it.
    found.hits.forEach((hit, k) => {
      if (claimed.has(k)) return;
      if (hit.doubts?.length) counts.questionsElsewhere++;
      else counts.falseCounts++;
    });
    for (const key of Object.keys(total) as (keyof Tally)[]) total[key] += counts[key];
    families.push({ id: family.id, rule: family.rule, ...counts, drawings });
  }
  return { corpus: "fictional-copies", pdfSha256: createHash("sha256").update(bytes).digest("hex"), total, families };
}
