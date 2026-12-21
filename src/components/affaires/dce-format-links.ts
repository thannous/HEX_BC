import { usable } from "@/lib/affaires/dce";
import { previewKind } from "@/lib/affaires/dce-preview";
import { revisionName } from "@/lib/affaires/dce-revision-name";
import { drawingReference } from "@/lib/affaires/dce-plan-stamp";
import type { Decision } from "@/lib/affaires/dce-triage";
import { searchText, type PresentedRow } from "./dce-presentation";

const fold = (s: string) => searchText(s)
  .replace(/(^|[\s_-])((?:rdc|r)?)-(?=\d)/g, "$1$2−").replace(/[\s_-]+/g, " ").trim();
const formatFolder = /^(?:pdf|dwg|docs?|docx|word|excel|xlsx?|sources?|impressions?|prints?)$/;
const source = / (?:version )?(?:source|original|editable|modifiable)$/;
const print = / (?:version )?(?:impression|imprimee?|print|printed|export pdf)$/;

function describe(row: PresentedRow) {
  const format = previewKind(row.name);
  if (!["pdf", "word", "dwg", "excel"].includes(format ?? "") || row.copy !== undefined || !usable(row.file)) return;
  const path = row.folder ? row.folder.split("/").map(fold) : [];
  const folder = path.at(-1) ?? "";
  if (formatFolder.test(folder)) path.pop();
  const stem = fold(row.name.slice(0, row.name.lastIndexOf(".")));
  const editable = format !== "pdf" || source.test(stem) || /^sources?$/.test(folder);
  const title = stem.replace(editable ? source : print, "");
  const reference = drawingReference(row.name)?.number;
  const heading = row.heading;
  const named = revisionName(row.name, reference ?? heading?.number);
  const index = heading?.revision?.toUpperCase() ?? named.index;
  const conflict = row.revision || heading?.conflict || (row.match && row.match.kind !== "distinct") ||
    named.conflict || (named.index && index !== named.index) ||
    (reference && heading?.number && reference !== heading.number.toUpperCase());

  // A numbered print may have a long, otherwise identical document name
  // with an unnumbered Word source. This is a hint, never a proof of identity.
  const alternative = !editable && title.replace(/^(.+) \d{3,8} [pcr]\d{1,3} (?=\p{L}\S* \S+ \S+)/u, "$1 ");
  // Only ignore a delivery wrapper. Never drop a building, phase or zone.
  const wrapper = /^(recu|received|livraison|delivery|import)(?: |$)/.exec(path[0] ?? "")?.[1];
  const scope = JSON.stringify([wrapper ? [wrapper, ...path.slice(1)] : path, [...row.lots].sort()]);
  return { row, title, path, wrapper, scope, editable, format, index, conflict, alternative };
}
type File = NonNullable<ReturnType<typeof describe>>;
export type FormatLink = { pdf: number; source: number; uncertain: boolean; index?: string };

function pair(pdf: File, original: File): FormatLink | undefined {
  if (pdf.conflict || original.conflict || !pdf.title) return;
  const exact = pdf.title === original.title;
  if (!exact && (original.format !== "word" || pdf.alternative !== original.title)) return;
  const a = pdf.row, b = original.row;
  const sameFolder = pdf.path.join("/") === original.path.join("/");
  // Two imports can have differently named roots. Require the complete
  // subpath and a long shared name for such a tentative match.
  if (!sameFolder) {
    if (!pdf.wrapper || pdf.path.length < 4 || !a.lots.length || original.title.length < 24 ||
        (pdf.path[0] !== pdf.wrapper && original.path[0] !== pdf.wrapper)) return;
    const root = pdf.path[0] === pdf.wrapper ? original.path[0] : pdf.path[0];
    if (/\b(zone|batiment|building|niveau|level|phase|tranche|aile|secteur|etage|lot|rev|indice)\b/.test(root)) return;
  }
  if (pdf.index && original.index && pdf.index !== original.index) return;
  for (const field of ["number", "revision", "issueDate", "phase", "building", "level", "discipline"] as const) {
    const left = a.heading?.[field], right = b.heading?.[field];
    if (left && right && fold(left) !== fold(right)) return;
  }
  return { pdf: a.index, source: b.index, uncertain: !exact || !pdf.index || !original.index, index: pdf.index };
}

// Resolve uniqueness over the whole inventory before applying a view or search.
// A filter must never turn two competing sources into a unique match.
export function formatLinks(rows: PresentedRow[]) {
  const byName = new Map<string, File[]>();
  const entries = rows.map(describe);
  for (const file of entries) {
    if (!file) continue;
    const add = (name: string) => {
      const key = file.scope + name;
      const bucket = byName.get(key);
      if (bucket) bucket.push(file);
      else byName.set(key, [file]);
    };
    add(file.title);
    if (file.alternative && file.alternative !== file.title) add(file.alternative);
  }
  const links: FormatLink[] = [];
  for (const original of entries) {
    if (!original?.editable) continue;
    const bucket = byName.get(original.scope + original.title)!;
    if (bucket.length !== 2) continue;
    const pdf = bucket.find(file => !file.editable);
    if (!pdf) continue;
    const link = pair(pdf, original);
    if (link) links.push(link);
  }
  const seen = new Set<number>(), ambiguous = new Set<number>();
  for (const { pdf } of links) {
    if (seen.has(pdf)) ambiguous.add(pdf);
    seen.add(pdf);
  }
  return links.filter(link => !ambiguous.has(link.pdf));
}

export type FormatLine = { primary: PresentedRow; other?: PresentedRow; link?: FormatLink };

export function formatLines(rows: PresentedRow[], links: FormatLink[], decisions: Decision[]) {
  const visible = new Map(rows.map(row => [row.index, row]));
  const paired = new Map<number, FormatLine>();
  for (const link of links) {
    const pdf = visible.get(link.pdf), source = visible.get(link.source);
    const value = decisions[link.pdf];
    if (!pdf || !source || pdf.group !== source.group || value !== decisions[link.source] ||
        (value !== "keep" && value !== "reference")) continue;
    const line = source.selectedSheets.length
      ? { primary: source, other: pdf, link } : { primary: pdf, other: source, link };
    paired.set(link.pdf, line);
    paired.set(link.source, line);
  }
  const lines: FormatLine[] = [];
  for (const row of rows) {
    const line = paired.get(row.index);
    if (!line) lines.push({ primary: row });
    else if (line.primary === row) lines.push(line);
  }
  return lines;
}
