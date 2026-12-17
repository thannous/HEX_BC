import { z } from "zod";

const code = z.enum(["PM", "NC", "HL"]);
export type QuoteNoteCode = z.infer<typeof code>;
const sourceRef = z.string().min(1).max(120);
export const quoteSection = z.object({ title: z.string().min(1), source: sourceRef });
export type QuoteSection = z.infer<typeof quoteSection>;
export const quoteScopeNote = z.object({
  code, text: z.string().min(1), source: sourceRef, section: quoteSection.optional(), attachedTo: sourceRef.optional(),
});
export type QuoteScopeNote = z.infer<typeof quoteScopeNote>;

export function quoteSourceStart(source: string) {
  return source.replace(/ · lignes (\d+) à \d+$/u, " · ligne $1");
}

export function hasBilledScopeNote(notes: QuoteScopeNote[], lines: { source: string; unit: string }[]) {
  const standalone = new Set<string>();
  const attached = new Set<string>();
  for (const note of notes) {
    if (note.attachedTo) attached.add(`${note.code}:${quoteSourceStart(note.attachedTo)}`);
    else standalone.add(quoteSourceStart(note.source));
  }
  return lines.some(({ source, unit }) => {
    const start = quoteSourceStart(source);
    return standalone.has(start) || attached.has(`${quoteNoteCode(unit)}:${start}`);
  });
}

export function groupQuoteNotes(notes: QuoteScopeNote[], lines: { source: string }[]) {
  const sources = new Map<string, number>();
  for (const { source } of lines) sources.set(source, (sources.get(source) ?? 0) + 1);
  const byPost = new Map<string, QuoteScopeNote[]>();
  const bySection = new Map<string, { title: string; notes: QuoteScopeNote[] }>();
  for (const note of notes) {
    if (note.attachedTo && sources.get(note.attachedTo) === 1) {
      const attached = byPost.get(note.attachedTo) ?? [];
      attached.push(note);
      byPost.set(note.attachedTo, attached);
    } else {
      const key = note.section?.source ?? "";
      const group = bySection.get(key) ?? { title: note.section?.title ?? "Notes générales", notes: [] };
      group.notes.push(note);
      bySection.set(key, group);
    }
  }
  return { byPost, bySection };
}

export function quoteNoteCode(value: string): QuoteNoteCode | undefined {
  const normalized = value.replace(/[.\/\s]/gu, "").toUpperCase();
  return normalized === "PM" || normalized === "NC" || normalized === "HL" ? normalized : undefined;
}

export function quoteTextNote(text: string) {
  const marked = /^\s*\(?([PNH][./\s]?[MCL]\.?)\)?\s*[:–—-]\s*\S|\(([PNH][./\s]?[MCL]\.?)\)\s*$/iu.exec(text);
  return quoteNoteCode(marked?.[1] ?? marked?.[2] ?? "");
}

// Short, recognizable headings only. A qualification about scope stays in the review.
export function isQuoteSectionTitle(text: string) {
  const title = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
  if (title.length > 85 || /\b(?:non|hors|sauf|sans|compris|exclu[a-z]*|inclu[a-z]*|option[a-z]*|fourniture|fourni[a-z]*|pose seule|uniquement|client|a (?:(?:la )?charge|prevoir|deposer|conserver|remplacer|raccorder)|sous reserve|obligatoire|condition[a-z]*|excepte)\b|[€;]/u.test(title)) return false;
  return /^(?:lot\s+[\p{L}\p{N}]+\b|(?:lt|local technique|ef[rs]?|ecs|cvc)\s+\p{L}|(?:reseaux?|distribution|blocs sanitaires|colonnes|espace|tisanerie|eaux? (?:pluviales?|usees?|vannes?|chaude|glacee)|ventilation primaire)\s+\p{L})/u.test(title)
    || /^(?:plomberie(?: sanitaire)?|chauffage|ventilation|climatisation|electricite|sanitaires|colonnes|blocs sanitaires|distribution principale|distribution terminale|evacuations|commerce|tisanerie|eau chaude|eau glacee)(?:\s*[-–—])?$/u.test(title);
}
