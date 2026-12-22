import type { PdfRenderedPage } from "@/lib/pdf/page-render-server";
import { foldText } from "@/lib/text/fold";
import { readPlanTitleBlock } from "@/lib/takeoff/plan-revision-identity";
import { readIntakeCover } from "./intake-cover";
import { readLabelledTitleBlock } from "./intake-title-block";
import { drawingReference, isContactLine, readIssue } from "./dce-plan-stamp";
import { identify, type Signal } from "./dce-triage";
import type { SampleSheet } from "./dce-workbook";

export type DocumentHeading = {
  source: "Cartouche" | "En-tête" | "Feuille";
  page?: number;
  sheet?: string;
  title?: string;
  number?: string;
  revision?: string;
  issueDate?: string;
  datedIndex?: boolean;
  phase?: string;
  singleSheet?: boolean;
  discipline?: string;
  building?: string;
  level?: string;
  conflict?: boolean;
};

const fold = (s: string) => foldText(s).trim();
const titleField = /^(?:(?:drawing|sheet|document|plan)\s+title|title|titre(?:\s+(?:du |de la )?(?:plan|dessin|document|feuille))?|intitulé|désignation du plan)\s*(?:[:=]\s*|\s+|$)(.*)$/i;
const nextField = /\s+(?:scale|échelle|echelle|revision|révision|indice|discipline|drawing (?:no|number)|n°\s*(?:de )?plan|date|format|project|projet|drawn by)\s*[:=]/i;
const ignore = /^(?:voir|suivant|selon|see|refer to|cf\.?|extrait|annexe a|liste des plans|fond de plan|sommaire|nota|general notes|index of drawings|drawing list|reference drawings)\b/;
const drawing = /^(?:plans? (?:de |des |d['’]|general|masse|reseaux|niveau)|synoptique|schema |implantation|general (?:arrangement|layout)|site plan|overall |(?:water services|drainage|rainwater|plumbing|electrical|hvac|fire protection) .*(?:schematic|layout)|single line diagram)/;
const heading = /^(?:c\.?c\.?t\.?p\.?|d\.?p\.?g\.?f\.?|d\.?q\.?e\.?|b\.?p\.?u\.?|boq|cahier des clauses techniques particulieres|decomposition du prix global et forfaitaire|bordereau des prix unitaires|detail quantitatif estimatif|bill of quantities|matrice des interfaces|limites? de prestations?|interface matrix|responsibility matrix|additif|addendum|avenant|modificatif|nomenclature des equipements|(?:[\w ]{1,40} )?(?:technical|particular) specifications?)(?:$|\s*[-–—:/]|\s+(?:lot|n°|and data sheets|\d+)\b)/;
const lines = (text: string) => text.split(/[\r\n]+/).map(line => line.replace(/\s+/g, " ").trim()).filter(Boolean);
// A paragraph mentioning a specification is not a title. Keep abbreviations
// (e.g. D.P.G.F.) and decimal references, reject runs of prose.
const readable = (s: string) => s.length >= 3 && s.length <= 160 && /\p{L}/u.test(s)
  && !/\p{Ll}{2,}[.!?]\s+\p{L}/u.test(s) && !ignore.test(fold(s)) && !isContactLine(s);
const list = /(?:^|\n)(?:sommaire|table des matieres|liste des pieces|liste des plans|fond de plan|plans? de reference|drawing list|index of drawings|reference drawings|table of contents)\b/;
function titleIn(text: string, block: boolean) {
  const values = lines(text).slice(0, block ? 40 : 10);
  if (list.test(fold(values.join("\n")))) return;
  const labels = new Map<string, string>();
  for (const [i, line] of values.entries()) {
    const field = titleField.exec(line);
    if (!field) continue;
    const value = (field[1] || values[i + 1] || "").split(nextField)[0].trim();
    if (readable(value) && !/^(?:date|scale|echelle|revision|indice|discipline|drawing no|numero de plan)\b/.test(fold(value)))
      labels.set(fold(value), value);
  }
  if (labels.size) return labels.size === 1 ? [...labels.values()][0] : undefined;
  const candidates = values.filter(line =>
    readable(line) && (block ? drawing : heading).test(fold(line)));
  return new Set(candidates.map(fold)).size === 1 ? candidates[0] : undefined;
}

export function textHeading(text: string): DocumentHeading | undefined {
  const title = titleIn(text.slice(0, 2000), false);
  return title ? { title, source: "En-tête" } : undefined;
}

export function workbookHeading(sheets: SampleSheet[]): DocumentHeading | undefined {
  for (const sheet of sheets) {
    if (sheet.state !== "read") continue;
    const header = sheet.rows.slice(0, 6).map(row =>
      Object.values(row.cells).slice(0, 5).join(" ").slice(0, 160)).join("\n");
    const title = titleIn(sheet.name, false) ?? textHeading(header)?.title;
    if (title) return { title, source: "Feuille", sheet: sheet.name.slice(0, 80) };
  }
}

// Work exclusively from the two already sampled pages. Region excerpts have
// their own budgets, so a long legend cannot crowd out the lower-right title.
export function pdfHeading(pages: PdfRenderedPage[], total: number | null): DocumentHeading | undefined {
  for (const page of pages) {
    if (page.failed) continue;
    const top = page.alternateRegionText ?? "";
    const corner = page.regionText ?? "";
    const wide = page.textItems;
    const block = !wide || wide.truncated ? corner : wide.items.filter(i => i.leftToRight)
      .map(i => i.str + (i.eol ? "\n" : " ")).join("");
    const english = (text: string) => text
      .replace(/\b(?:drawing|sheet|plan)\s+(?:number|no\.?|ref\.?)\s*[:=]?\s+/gi, "N° plan : ")
      .replace(/\b(?:floor|level)\s*[:=]/gi, "Niveau :").replace(/\bbuilding\s*[:=]/gi, "Bâtiment :");
    const lower = readLabelledTitleBlock(wide) ?? readPlanTitleBlock(english(corner));
    const upper = readPlanTitleBlock(english(top));
    const identity = lower?.number ? lower : upper?.number ? upper : lower;
    // Key plans above the title block may cite neighbouring drawings.
    const stamp = corner.split(/(?:Drawing Title|Titre du plan|Document No)\s*:/i).at(-1)!;
    const code = drawingReference(stamp);
    const labelled = identity?.number && /\d/.test(identity.number) ? identity.number.toUpperCase() : undefined;
    if (labelled && code && labelled !== code.number) continue;
    const number = labelled ?? code?.number;
    const competing = lower?.number && upper?.number && lower.number !== upper.number;
    if (competing || list.test(fold(block)) || list.test(fold(top))) continue;
    const named = titleIn(block, true) ?? titleIn(corner, true);
    const cover = readIntakeCover(page, total, !!number);
    if (cover === "commercial_quote") return;
    const candidate = named ?? titleIn(top, !!number) ?? (cover === "plans" ? titleIn(top, true) : undefined);
    const title = candidate && !/^(?:project|projet)\s*[:.]/i.test(candidate)
      ? candidate : undefined;
    if (number || named) {
      return {
        source: "Cartouche", page: page.page, title, number,
        ...(number && { singleSheet: total === 1,
          ...readIssue(upper?.number && !lower?.number ? top : code ? stamp : corner, page.text, identity?.revision) }),
        discipline: identity?.discipline ?? undefined,
        building: identity?.building ?? code?.building, level: identity?.level ?? code?.level,
      };
    }
    if (page.page === 1 && title) return { title, source: "En-tête", page: page.page };
  }
}

export function withHeading(path: string, signal: Signal, header?: DocumentHeading): Signal {
  if (!header) return signal;
  if (signal.study?.kind === "excel") return { ...signal, heading: header };
  const explicit = identify(path);
  const title = identify([header.title, header.discipline].filter(Boolean).join(" "));
  const conflict = !!(title.number && explicit.number && title.number !== explicit.number)
    || !!(title.found.length && explicit.found.length && !title.found.some(item => explicit.found.includes(item)));
  return {
    ...signal,
    number: explicit.number ?? title.number ?? signal.number,
    common: signal.common || title.common,
    reading: header.title && signal.reading === "empty" ? "excerpt" : signal.reading,
    found: explicit.found.length ? explicit.found : title.found.length ? title.found : signal.found,
    heading: conflict ? { ...header, conflict: true } : header,
  };
}
