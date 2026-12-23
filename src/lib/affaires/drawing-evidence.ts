import { z } from "zod";
import { detectDrawingKind, drawingPurpose, type DrawingKind, type DrawingView } from "../takeoff/drawing-view.ts";
import { withoutCurrency } from "../takeoff/trade-keys.ts";

export const drawingNoteSchema = z.strictObject({
  page: z.int().positive().max(100000),
  text: z.string().trim().min(1).max(180),
});
type Note = z.infer<typeof drawingNoteSchema>;
export const drawingNotesSchema = z.array(drawingNoteSchema).max(80);

type Page = { page: number; text: string; textTruncated: boolean };
const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().replace(/\s+/g, " ").trim();

const equipment = /\b(VANNE|CLAPET|POMPE|COMPTEUR|BALLON|SURPRESSEUR|ADOUCISSEUR|FILTRE|DISCONNECTEUR|REDUCTEUR|PURGEUR|ECHANGEUR|SOUPAPE|COLLECTEUR|MITIGEUR|ROBINET|REGULATEUR|RESERVOIR|MANOMETRE|GROUPE|CIRCULATEUR|CHAUDIERE|BAC|PRESSOSTAT|EVACUATION|SIPHON|RADIATEUR|VENTILATEUR)S?\b/;
const network = /\b(EFS|ECS|AEP|EF|EC|RECS|ECSB|EU|EV|EP|EUG|EUH|EUR|RIA|EFC|ECG|CHAUFFAGE)\b/;
const tag = /\b([A-Z]{1,6})[-_.]?(\d{1,5}[A-Z]?)\b/g;
const excludedPrefix = /^(DN|PN|DIAM|DE|MM|NF|EN|SS|R|PAGE|FIG|LOT|ISO|QTE|NIVEAU)$/;

export function readDrawingMark(text: string) {
  const line = normalize(text);
  const family = equipment.exec(line)?.[1];
  const dn = line.match(/\bDN\s*[:=]?\s*(\d{1,4})\b/)?.[1];
  const circuit = network.exec(withoutCurrency(line))?.[1];
  const quantity = line.match(/\b(?:QTE|QUANTITE|NB|NOMBRE)\s*[:=]?\s*(\d{1,4})\b/)?.[1]
    ?? line.match(/^(\d{1,4})\s*[X×]\s*(?=[A-Z])/)?.[1]
    ?? (family ? line.match(new RegExp("^(\\d{1,4})\\s+" + family + "S?\\b"))?.[1] : undefined);
  // Two tags on a line are not one object. Keep a second only for a stated connection.
  const parts = line.split(/\s*(?:→|->|\bVERS\b)\s*/);
  const tags = (s: string) => [...s.matchAll(tag)].filter(m => !excludedPrefix.test(m[1]) && !network.test(m[1]));
  const identifiers = tags(parts[0]);
  if (identifiers.length > 1 || parts.length > 2) return null;
  const name = identifiers[0];
  const id = name && name[1] + name[2];
  const target = parts.length === 2 ? tags(parts[1]) : [];
  const to = target.length === 1 ? target[0][1] + target[0][2] : undefined;
  if (!id && !(family && (quantity || (circuit && dn)))) return null;
  if (!family && !dn && !circuit && !to && !/\bREP(?:ERE)?\b/.test(line) && !/^(?:V|VA|P|CL|CP|PR|F|B|EV|SV|C|VE|ECV|PMP|V3V)$/.test(name?.[1] ?? "")) return null;
  return { id, label: name?.[0] ?? family!, family, dn, circuit, quantity, to };
}

/** Only headings, never a reference in the body of a note. */
export function drawingTitleKind(lines: string[]) {
  const titles = lines.map(line => line.trim()).filter(line => line.length <= 130 &&
    /^(?:(?:titre|objet|intitulé)\s*[:–-]\s*)?(?:synoptique|schéma|schema|d[ée]tail|agrandissement|plan |implantation|coupe |vue en plan)/i.test(line));
  return detectDrawingKind(titles.join(" "));
}

export function inspectDrawing(input: {
  fileName: string; nature?: string | null; pages: Page[]; pageCount?: number | null;
  notes?: Note[]; manual?: DrawingView;
}) {
  const byPage: NonNullable<DrawingView["pages"]> = [];
  const notes: Note[] = [];
  const seen = new Set<string>();
  let partial = !input.pageCount || input.pages.length < input.pageCount;
  function collect(page: number, text: string) {
    const key = page + "|" + normalize(text);
    if (seen.has(key) || !readDrawingMark(text)) return;
    if (notes.length >= 80) { partial = true; return; }
    seen.add(key);
    notes.push({ page, text });
  }
  for (const page of input.pages) {
    const lines = page.text.split(/[\n\r]+/).map(line => line.trim()).filter(Boolean);
    const kind = drawingTitleKind(lines);
    if (kind) byPage.push({ page: page.page, kind });
    if (page.textTruncated || !lines.length) partial = true;
    for (const line of lines) if (line.length <= 180) collect(page.page, line);
  }
  for (const note of input.notes ?? []) if (input.pageCount && note.page <= input.pageCount) collect(note.page, note.text);
  const kinds = new Set(byPage.map(row => row.kind));
  const fallback = detectDrawingKind(input.nature ?? "") ?? detectDrawingKind(input.fileName);
  if (fallback && (byPage.length < (input.pageCount ?? input.pages.length) || fallback === "mixte")) kinds.add(fallback);
  const suggested = kinds.size > 1 ? "mixte" : byPage[0]?.kind ?? fallback;
  const view: DrawingView = {
    kind: input.manual?.manual ? input.manual.kind : suggested ?? "autre",
    ...(input.manual?.scaleSheets && { scaleSheets: input.manual.scaleSheets }),
    ...(input.manual?.manual && { manual: true }),
    ...(byPage.length && { pages: byPage }),
  };
  return { drawingView: view, drawingNotes: notes, drawingPartial: partial };
}

type Piece = {
  documentId: string; fileName: string;
  extractedMetadata: { drawingView?: DrawingView; drawingNotes?: Note[]; drawingPartial?: boolean };
};
type Evidence = Note & { documentId: string; fileName: string; kind: DrawingKind; mark: NonNullable<ReturnType<typeof readDrawingMark>> };
export type DrawingCheck = {
  title: string; evidence: Evidence[]; state: "difference" | "check" | "shared"; message: string;
};

const fields = { family: "Équipement", dn: "DN", circuit: "Réseau", quantity: "Quantité", to: "Raccordement" } as const;
function compareMarks(evidence: Evidence[], hasBoth: boolean): DrawingCheck {
  const title = evidence[0].mark.label;
  const roles = new Set(evidence.map(row => row.kind));
  const differences: string[] = [];
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    const values = new Set(evidence.flatMap(row => row.mark[key] ?? []));
    if (values.size > 1) differences.push(fields[key] + " · " + [...values].join(" / "));
  }
  const both = roles.has("implantation") && roles.has("synoptique");
  if (roles.size > 1 && differences.length && evidence[0].mark.id) {
    return { title, evidence, state: "difference", message: differences.join(" · ") };
  }
  if (!both || differences.length || !evidence[0].mark.id) {
    const missing = !roles.has("implantation") ? "sur l’implantation" : "sur le synoptique";
    const message = !evidence[0].mark.id ? ["Sans repère commun. Vérifier le périmètre des quantités.", ...differences].join(" ")
      : differences.length ? "Plusieurs indications dans une même vue. Vérifier le périmètre."
      : hasBoth ? "Non repéré " + missing + ". Vérifier la correspondance." : "Vue complémentaire à vérifier.";
    return { title, evidence, state: "check", message };
  }
  return { title, evidence, state: "shared", message: "Repère commun · une seule occurrence à vérifier." };
}

/** A check, not a bill of quantities: never add occurrences or infer equipment from a missing label. */
export function compareDrawings(documents: Piece[]) {
  const groups = new Map<string, Evidence[]>();
  const roles = new Set<DrawingKind>();
  let partial = false;
  for (const { documentId, fileName, extractedMetadata: metadata } of documents) {
    const view = metadata.drawingView;
    if (!view) continue;
    const plan = { document_name: fileName, drawing_view: view };
    roles.add(view.kind);
    for (const page of view.pages ?? []) roles.add(drawingPurpose(plan, page.page)!);
    partial ||= metadata.drawingPartial !== false;
    for (const note of metadata.drawingNotes ?? []) {
      const kind = drawingPurpose(plan, note.page);
      if (!kind || kind === "autre" || kind === "mixte") continue;
      const mark = readDrawingMark(note.text);
      if (!mark) continue;
      const key = mark.id ? "tag-" + mark.id : "family-" + mark.family + "-" + (mark.circuit ?? "");
      const matches = groups.get(key) ?? [];
      matches.push({ ...note, mark, kind, fileName, documentId });
      groups.set(key, matches);
    }
  }
  const hasBoth = roles.has("implantation") && roles.has("synoptique");
  const checks = [...groups.values()].map(group => compareMarks(group, hasBoth));
  return { checks, partial, applicable: [...roles].filter(kind => kind !== "mixte" && kind !== "autre").length >= 2 };
}
