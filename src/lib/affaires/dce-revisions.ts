import type { DceFile } from "./dce";
import type { DocumentHeading } from "./dce-heading";
import { drawingReference } from "./dce-plan-stamp";

type Source = {
  index: number;
  file: DceFile;
  heading?: DocumentHeading;
  number?: string;
  copy?: number;
};

export type RevisionMatch = {
  kind: "current" | "previous" | "check" | "distinct" | "companion";
  members: number[];
  latest?: number;
  reason: string;
};

const normal = (s: string) => s.normalize("NFC").trim().toUpperCase();
const indexToken = /(?:^|[-_ .])(?:(?:IND(?:ICE)?|R[EÉ]V(?:ISION)?)[-_ .]*([A-Z]\d{0,3}|\d{1,3})|([PC]\d{2,3}))(?=[-_ .]|$)/;
const suffix = /(?:[-_ .])(?:\d{4}[-.]\d\d[-.]\d\d|\d\d[-.]\d\d[-.]\d{4})$/;
const unknown = /^(?:Z+|X+|ALL)$/;

export function filenameIndex(name: string, reference?: string) {
  const stem = normal(name).replace(/\.(PDF|DWG)$/, "");
  const ref = reference && normal(reference);
  // Do not mistake a reference such as P123 for a revision.
  const token = indexToken.exec(ref && stem.startsWith(ref) ? stem.slice(ref.length) : stem);
  return token?.[1] ?? token?.[2];
}

function describe(row: Source) {
  const name = normal(row.file.path.split("/").at(-1)!);
  const pdf = name.endsWith(".PDF");
  const stem = name.slice(0, -4);
  const block = row.heading?.source === "Cartouche" ? row.heading : undefined;
  const printed = block?.number && normal(block.number);
  const code = drawingReference(stem);
  const ref = printed || code?.number;
  const structured = drawingReference(ref ?? "");
  const named = filenameIndex(name, ref);
  const index = block?.revision?.toUpperCase() ?? named;
  const bare = stem.replace(suffix, "").replace(indexToken, "").replace(/[-_ .]+/g, " ").trim();
  const scope = [block?.building, block?.level, block?.discipline, block?.phase].map(s => normal(s ?? ""));
  const conflict = block?.conflict || (printed && code && printed !== code.number)
    || (named && block?.revision && index !== named);
  return { row, pdf, block, printed, structured, ref, index, bare, scope, conflict };
}
type Sheet = ReturnType<typeof describe>;

function series(value?: string) {
  const m = value?.match(/^([A-Z]?)(\d{1,3})$/);
  if (m) return { prefix: m[1], rank: Number(m[2]) };
  if (value?.match(/^[A-Z]$/)) return { prefix: "letters", rank: value.charCodeAt(0) };
}

// Automatic supersession is confined to positively identified single sheets.
// A filename, file time, folder name or larger letter alone is never sufficient.
function latestPdf(pdfs: Sheet[]) {
  const first = pdfs[0];
  const lots = new Set(pdfs.map(p => p.row.number).filter(Boolean));
  if (lots.size > 1 || !first.printed) return;
  const order = pdfs.map(p => ({ p, seq: series(p.index) }));
  if (order.some(({ p, seq }) => p.conflict || !p.block?.singleSheet || !p.block.revision ||
    !p.block.datedIndex || !p.block.issueDate || !seq || seq.prefix !== order[0].seq?.prefix ||
    p.printed !== first.printed || p.scope.some((s, i) => s !== first.scope[i]))) return;
  // A short, unqualified number needs more context than an encoded sheet ID.
  if (!first.structured && (!first.block?.level || !first.block.building ||
    !first.block.discipline || pdfs.some(p => p.bare !== first.bare))) return;
  order.sort((a,b) => a.seq!.rank - b.seq!.rank);
  for (let i = 1; i < order.length; i++) {
    if (order[i - 1].seq!.rank === order[i].seq!.rank ||
        order[i - 1].p.block!.issueDate! >= order[i].p.block!.issueDate!) return;
  }
  return order.at(-1)!.p;
}

function append(map: Map<string, Sheet[]>, key: string, value: Sheet) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function matchRevisions(rows: Source[]) {
  const groups = new Map<string, Sheet[]>();
  const related = new Map<string, Sheet[]>();
  const result = new Map<number, RevisionMatch>();
  for (const row of rows) {
    if (row.copy !== undefined || !/\.(pdf|dwg)$/i.test(row.file.path)) continue;
    const sheet = describe(row);
    if (!sheet.ref && !sheet.bare) continue;
    const folder = normal(row.file.path.slice(0, row.file.path.lastIndexOf("/") + 1));
    const key = sheet.ref ? ["ref", sheet.ref] : ["name", folder, sheet.bare];
    append(groups, JSON.stringify(key), sheet);
    const code = sheet.structured;
    if (code) {
      // A shared short number is only a comparison hint, never a replacement.
      const project = code.project.replace(/(?<!\d)0+(?=\d)/g, "");
      append(related, [project, code.type === "SD" ? "schema" : "plan", code.sheet].join("/"), sheet);
    }
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const members = group.map(s => s.row.index);
    const pdfs = group.filter(s => s.pdf);
    const differingScope = [0, 1, 2].some(i => new Set(pdfs.map(s => s.scope[i]).filter(Boolean)).size > 1)
      || new Set(group.map(s => s.row.number).filter(Boolean)).size > 1;
    if (differingScope) {
      for (const s of group) result.set(s.row.index, { members, kind: "distinct", reason: "Périmètres distincts" });
      continue;
    }
    const latest = pdfs.length > 1 ? latestPdf(pdfs) : undefined;
    const conflict = group.some(s => s.conflict);
    const formats = group.length === 2 && pdfs.length === 1;
    if (formats && !conflict && group[0].index === group[1].index) continue;
    if (formats && !group[0].ref) continue;
    if (!group[0].ref && !group.some(s => s.index)) continue;
    for (const s of group) {
      if (s.pdf && latest) {
        const current = s === latest;
        result.set(s.row.index, { members, latest: latest.row.index, kind: current ? "current" : "previous",
          reason: current ? "Dernier indice vérifié · " + s.index : "Remplacé par l’indice " + latest.index });
      } else if (s.pdf && formats && !conflict && s.block?.revision) {
        result.set(s.row.index, { members, kind: "companion", reason: "Indice du DWG à contrôler" });
      } else {
        result.set(s.row.index, { members, kind: "check", reason: conflict
          ? "Repères contradictoires" : s.pdf ? "Révisions à confirmer" : "Indice du DWG à contrôler" });
      }
    }
  }
  for (const group of related.values()) {
    const pdfs = group.filter(s => s.pdf);
    if (pdfs.length !== 2) continue;
    const [a,b] = pdfs.map(s => s.structured!);
    if (a.issuer === b.issuer) continue;
    const different = (x: string, y: string) => x !== y && !unknown.test(x) && !unknown.test(y);
    const distinct = different(a.level, b.level) || different(a.building, b.building)
      || new Set(pdfs.map(s => s.row.number).filter(Boolean)).size > 1;
    const pair = group.filter(s => s.ref === a.number || s.ref === b.number);
    const members = pair.map(s => s.row.index);
    for (const s of pair) {
      if (distinct && result.has(s.row.index)) continue;
      result.set(s.row.index, { members, kind: distinct ? "distinct" : "check",
        reason: distinct ? "Périmètres distincts" : "Émetteurs différents · remplacement à confirmer" });
    }
  }
  return result;
}
