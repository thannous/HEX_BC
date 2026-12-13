import { detectDrawingKind, drawingLabels, type DrawingKind } from "../takeoff/drawing-view";
import { sheetScaleDenominator } from "../takeoff/sheet-scale-input";
import type { WorkbookStudy } from "./workbook-analysis";

type Page = { page: number; text: string; textTruncated: boolean };
export type PageStudy = {
  page: number;
  view?: DrawingKind;
  scales: number[];
  unscaled: boolean;
  truncated: boolean;
  empty: boolean;
};
export type DocumentStudy =
  | WorkbookStudy
  | {
      kind: "pdf";
      total: number | null;
      pages: PageStudy[];
      title?: DrawingKind;
    }
  | { kind: "unavailable"; reason: "size" | "workbook" | "pdf" };

const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[_–-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function drawingTitle(title: string): DrawingKind | undefined {
  const name = normalize(title);
  const french = detectDrawingKind(title);
  const kinds = new Set<DrawingKind>();
  if (french) kinds.add(french);
  if (/\b(?:schematics?|sld|single line diagram|riser diagram|plans? de principe)\b/.test(name))
    kinds.add("synoptique");
  if (/\b(?:cross section|sections?|elevations?)\b/.test(name)) kinds.add("coupe");
  if (
    /\b(?:details?|enlarged view)\b/.test(name) &&
    !/\bdetail (?:quantitatif|estimatif|des prix)\b/.test(name)
  )
    kinds.add("detail");
  if (
    /\b(?:implantations?|layouts?|floor plans?|site plans?|general arrangement|plans? (?:de masse|d.ensemble|general|par niveau))\b/.test(
      name,
    )
  )
    kinds.add("implantation");
  return kinds.size > 1 ? "mixte" : [...kinds][0];
}

// A printed ratio is a clue, never calibration. Exclude dates, slopes, drawing
// numbers and pipe sizes. Retain multiple values on a page without pairing them
// with individual views until their areas have been checked.
export function studyPage(page: Page): PageStudy {
  const scales = new Set<number>();
  const kinds = new Set<DrawingKind>();
  let unscaled = false,
    previousLabel = false,
    overflow = false;
  for (const raw of page.text.split(/[\n\r]+/)) {
    const line = normalize(raw);
    if (!line) continue;
    const candidate =
      line.length <= 150 &&
      /^(?:titre|objet|intitule|vue |plan |niveau |schema|synoptique|coupe |detail|implantation|agrandissement|level |section |floor plan|general |site plan|schematic|elevation|riser |single line |drainage |water services )/.test(
        line,
      );
    const kind = candidate ? drawingTitle(raw) : undefined;
    if (kind) kinds.add(kind);
    const label = /\b(?:ech(?:elle)?s?|scales?)\b/.test(line);
    if (/\b(?:sans echelle|hors echelle|non a l.echelle|not to scale|n\.?t\.?s|s\.e)\b/.test(line))
      unscaled = true;
    const scaleText = label ? line.slice(line.search(/\b(?:ech(?:elle)?s?|scales?)\b/)) : line;
    if ((label || previousLabel) && !/\b(?:pente|slope|gradient|fall|inclinaison|dn)\b/.test(scaleText)) {
      for (const match of scaleText.matchAll(
        /(?<![\d./:,])1\s*[:/]\s*\d+(?:[.,]\d+)?(?:eme|e)?(?![\w./:,]\d|\w)/g,
      )) {
        const value = sheetScaleDenominator(match[0]);
        if (value === null || value < 2) continue;
        if (scales.size >= 8 && !scales.has(value)) {
          overflow = true;
          break;
        }
        scales.add(value);
      }
    }
    previousLabel = /(?:ech(?:elle)?s?|scales?)[. :]*$/.test(line);
  }
  return {
    page: page.page,
    view: kinds.size > 1 ? "mixte" : [...kinds][0],
    scales: [...scales],
    unscaled,
    truncated: page.textTruncated || overflow,
    empty: !page.text.trim(),
  };
}

export function studyPdf(name: string, pages: Page[], total: number | null): DocumentStudy {
  return { kind: "pdf", title: drawingTitle(name), total, pages: pages.map(studyPage) };
}

export function pageSource(p: PageStudy) {
  return [
    "p. " + p.page,
    p.view && drawingLabels[p.view],
    p.scales.map((s) => "1/" + s.toLocaleString("fr")).join(" et "),
    p.unscaled && "hors échelle",
    p.empty && "sans texte",
    p.truncated && "texte partiel",
  ]
    .filter(Boolean)
    .join(" · ");
}
