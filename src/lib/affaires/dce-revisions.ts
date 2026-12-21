import { usable, type DceFile } from "./dce";
import type { DocumentHeading } from "./dce-heading";
import { drawingReference } from "./dce-plan-stamp";
import { revisionName } from "./dce-revision-name";
import { intakeDrawingNumber } from "./intake-plan-revisions";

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
const unknown = /^(?:Z+|X+|ALL)$/;

function describe(row: Source) {
  const name = normal(row.file.path.split("/").at(-1)!);
  const pdf = name.endsWith(".PDF");
  const block = pdf && row.heading?.source === "Cartouche" ? row.heading : undefined;
  const printed = block?.number && normal(block.number);
  const code = /\.(PDF|DWG)$/.test(name) ? drawingReference(name) : undefined;
  const ref = printed || code?.number;
  const structured = drawingReference(ref ?? "");
  const { index: named, bare, number, format, conflict: contradictoryName } = revisionName(name, ref);
  const index = block?.revision?.toUpperCase() ?? named;
  const key = ref ? intakeDrawingNumber(ref) : pdf ? number : undefined;
  const scope = [block?.building ?? structured?.building, block?.level ?? structured?.level,
    block?.discipline, block?.phase].map(s => normal(s ?? ""));
  const conflict = contradictoryName || block?.conflict || (printed && code && printed !== code.number)
    || (printed && number && number !== key)
    || (named && block?.revision && index !== named);
  const folder = normal(row.file.path.slice(0, row.file.path.lastIndexOf("/") + 1));
  const location = folder.match(/(?:^|[ /_.-])(?:ZONE|SECTEUR|AILE|TRANCHE|FEUILLE|SHEET)[ _.-]+[\p{L}\d]+/gu)?.join("/") ?? "";
  const local = JSON.stringify([folder, format, bare]);
  return { row, pdf, block, printed, structured, ref, index, bare, scope, conflict, key, format, local, location };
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
  if (!first.structured) {
    const titles = pdfs.map(p => {
      const title = normal(p.block?.title ?? "");
      // Some title labels are followed immediately by the revision cell.
      return title === p.index || title === p.printed ? "" : title;
    });
    const knownTitles = new Set(titles.filter(Boolean));
    if (first.scope.slice(0, 3).some(s => !s || unknown.test(s)) || knownTitles.size > 1) return;
    if (pdfs.some(p => p.bare !== first.bare || p.location !== first.location)) return;
  }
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

// Split only on conflicting known fields. A DWG without a level can accompany
// one known level, but must never bridge two different floors. Between issuers
// the discipline code can change, so use the lot and location for comparison.
function* byScope(families: Map<string, Sheet[]>, result: Map<number, RevisionMatch>, acrossIssuers = false) {
  for (const family of families.values()) {
    if (family.length < 2) continue;
    if (acrossIssuers && new Set(family.filter(s => s.pdf).map(s => s.structured!.issuer)).size < 2) continue;
    const fields = family.map(({ scope, row }) => [
      unknown.test(scope[0]) ? "" : scope[0], unknown.test(scope[1]) ? "" : scope[1],
      acrossIssuers ? "" : scope[2], row.number ?? "",
    ]);
    const split = fields[0].map((_, i) => new Set(fields.map(f => f[i]).filter(Boolean)).size > 1);
    if (!split.some(Boolean)) {
      yield family;
      continue;
    }
    const members = family.map(s => s.row.index);
    const buckets = new Map<string, Sheet[]>();
    for (const [i, sheet] of family.entries()) {
      if (!result.has(sheet.row.index))
        result.set(sheet.row.index, { members, kind: "distinct", reason: "Périmètres distincts" });
      append(buckets, JSON.stringify(fields[i].filter((_, j) => split[j])), sheet);
    }
    for (const bucket of buckets.values()) if (bucket.length > 1) yield bucket;
  }
}

export function matchRevisions(rows: Source[]) {
  const groups = new Map<string, Sheet[]>();
  const related = new Map<string, Sheet[]>();
  const result = new Map<number, RevisionMatch>();
  const sheets: Sheet[] = [];
  const hints = new Map<string, string | null>();
  const indexedNames = new Set<string>();
  for (const row of rows) {
    if (row.copy !== undefined || !usable(row.file)) continue;
    const sheet = describe(row);
    if (!sheet.ref && !sheet.bare) continue;
    sheets.push(sheet);
    // A missing cartouche can join one local, explicitly indexed family for
    // review. A homonym must never bridge two different printed references.
    if (sheet.index) indexedNames.add(sheet.local);
    if (sheet.key && sheet.bare) {
      const prior = hints.get(sheet.local);
      hints.set(sheet.local, prior === undefined || prior === sheet.key ? sheet.key : null);
    }
    const code = sheet.structured;
    if (code) {
      // A shared short number is only a comparison hint, never a replacement.
      const project = code.project.replace(/(?<!\d)0+(?=\d)/g, "");
      append(related, [project, code.type === "SD" ? "schema" : "plan", code.sheet].join("/"), sheet);
    }
  }
  for (const sheet of sheets) {
    const key = sheet.key ?? (indexedNames.has(sheet.local) && hints.get(sheet.local));
    append(groups, key ? "ref:" + key : sheet.local, sheet);
  }
  for (const group of byScope(groups, result)) {
    const members = group.map(s => s.row.index);
    const pdfs = group.filter(s => s.pdf);
    const latest = pdfs.length > 1 ? latestPdf(pdfs) : undefined;
    const conflict = group.some(s => s.conflict);
    const formats = group.length === 2 && pdfs.length === 1;
    if (formats && !conflict && group[0].index === group[1].index) continue;
    if (formats && !group[0].ref) continue;
    if (!group.some(s => s.ref || s.index)) continue;
    for (const s of group) {
      if (s.pdf && latest) {
        const current = s === latest;
        result.set(s.row.index, { members, latest: latest.row.index, kind: current ? "current" : "previous",
          reason: current ? "Dernier indice vérifié · " + s.index : "Remplacé par l’indice " + latest.index });
      } else if (s.pdf && formats && !conflict && s.block?.revision) {
        result.set(s.row.index, { members, kind: "companion", reason: "Indice du DWG à contrôler" });
      } else {
        result.set(s.row.index, { members, kind: "check", reason: conflict
          ? "Repères contradictoires" : s.format === "DWG" ? "Indice du DWG à contrôler" : "Révisions à confirmer" });
      }
    }
  }
  for (const group of byScope(related, result, true)) {
    const pdfs = group.filter(s => s.pdf);
    if (new Set(pdfs.map(s => s.structured!.issuer)).size < 2) continue;
    const refs = new Set(pdfs.map(s => s.ref));
    const members = group.filter(s => refs.has(s.ref)).map(s => s.row.index);
    for (const index of members) result.set(index, { members, kind: "check",
      reason: "Émetteurs différents · remplacement à confirmer" });
  }
  return result;
}
