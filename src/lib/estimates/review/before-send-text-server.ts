import "server-only";

import { createHash } from "node:crypto";
import { loadAffaireDocument } from "@/lib/assistant/affaire-reading-server";
import { AssistantToolError } from "@/lib/assistant/loop";
import { createSourceReferenceDeadline } from "@/lib/estimates/source-reference-http";
import { readSourceReferenceContent } from "@/lib/estimates/source-reference-orchestration";
import { readSourceReferenceReview } from "@/lib/estimates/source-reference-review";
import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { foldWords } from "@/lib/text/fold";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { documentDemands, type Dossier } from "./before-send-documents";

export const pieceLabel = (piece: TakeoffPreparationSource) =>
  piece.document_name + (piece.revision ? " · indice " + piece.revision : " · indice non renseigné");

type Source = { kind: "CCTP" | "Additif"; name: string; copy?: string; document?: string; selected?: number[]; hash?: string | null };
const pages = 200, maxChars = 360_000, maxDemands = 500;
class ChangedSource extends AssistantToolError {}

/** The text layer is read in the existing bounded process. No OCR request or model invocation. */
async function readText(projectId: string, versionId: string, source: Source, signal: AbortSignal) {
  const part = source.document ? await loadAffaireDocument({ projectId, documentId: source.document, signal }) : null;
  let bytes: Uint8Array;
  if (part) bytes = part.bytes;
  else {
    const budget = createSourceReferenceDeadline({ signal }, 12_000);
    try {
      const result = await readSourceReferenceContent(versionId, source.copy!, budget);
      bytes = new Uint8Array(result.bytes);
    } finally { budget.dispose(); }
  }
  signal.throwIfAborted();
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (source.hash && source.hash.toLowerCase() !== hash) throw new ChangedSource("Le CCTP confirmé a changé. Relancez la revue.");
  const transcription = part?.transcription?.sourceSha256 === hash ? part.transcription.pages : [];
  if (part?.mimeType.startsWith("text/")) {
    const text = new TextDecoder(part.charset || "utf-8", { fatal: true }).decode(bytes.slice(0, maxChars));
    return { hash, pages: [{ text, page: 1 }], incomplete: bytes.length > maxChars, transcribed: false };
  }
  if (part && part.mimeType !== "application/pdf") {
    return { hash, pages: transcription, incomplete: !transcription.length, transcribed: true };
  }
  const numbers = source.selected?.length ? source.selected : Array.from({ length: pages }, (_, i) => i + 1);
  const pdf = await renderPdfPages(bytes, { pages: numbers.slice(0, pages), maxTotalTextChars: maxChars,
    textItemOverflow: "truncate", limits: { timeoutMs: 8_000 }, signal });
  const expected = source.selected?.length || pdf.pageCount;
  let transcribed = false;
  const rows = pdf.pages.map(row => {
    const text = row.text.trim();
    const fallback = !text && transcription.find(t => t.page === row.page);
    if (fallback) transcribed = true;
    return { page: row.page, text: fallback ? fallback.text : text };
  });
  return { hash, pages: rows, transcribed, incomplete: pdf.timedOut || expected !== rows.length ||
    pdf.pages.some(p => p.textTruncated || p.failed) || rows.some(row => !row.text) };
}

export async function inspectTexts(dossier: Dossier, input: {
  projectId: string; versionId: string; sources: TakeoffPreparationSource[]; confirmed: TakeoffPreparationSource[];
  reference?: { copy: string | null; revision: number }; addenda: Set<string>; signal: AbortSignal;
}) {
  const { projectId, versionId, sources, confirmed, reference, addenda, signal } = input;
  const texts: Source[] = [];
  if (reference?.copy) {
    const review = await readSourceReferenceReview({ versionId, limit: 1 }, { signal });
    if (review.projectId !== projectId || review.activeReference?.copyId !== reference.copy || review.revision !== reference.revision)
      throw new AssistantToolError("Le CCTP a changé. Relancez la revue.");
    texts.push({ kind: "CCTP", name: review.activeReference.fileName + " · référence " + reference.revision, copy: reference.copy });
  }
  const isAddendum = (s: TakeoffPreparationSource) => addenda.has(s.document_id) ||
    /\b(additifs?|addenda|addendum|modificatifs?)\b/.test(foldWords(s.document_name));
  const cctp = sources.filter(s => s.kind === "cctp" && !isAddendum(s));
  if (!reference?.copy) {
    const chosen = confirmed.filter(s => s.kind === "cctp" && !isAddendum(s));
    const valid = chosen.length ? chosen.filter(piece => cctp.some(s => s.document_id === piece.document_id &&
      s.source_version === piece.source_version)) : cctp.length === 1 ? cctp : [];
    for (const piece of valid) texts.push({ kind: "CCTP", name: pieceLabel(piece), document: piece.document_id,
      selected: piece.pages, hash: piece.content_hash });
    if (valid.length && !chosen.length) dossier.notes.push("CCTP du dossier sans référence confirmée. Vérifiez son indice.");
    if (!valid.length || valid.length < chosen.length) dossier.notes.push(cctp.length
      ? "La référence du CCTP est ambiguë ou remplacée. Impossible de vérifier toute la prescription."
      : "CCTP absent. Impossible de contrôler les obligations du lot.");
  }
  for (const piece of sources.filter(s => s.kind !== "plan" && isAddendum(s))) {
    texts.push({ kind: "Additif", name: pieceLabel(piece), document: piece.document_id });
  }
  const selected = new Set(texts.map(s => s.document));
  for (const piece of cctp) {
    if (!selected.has(piece.document_id)) dossier.coverage.excluded.push("CCTP · " + pieceLabel(piece) + " · hors référence");
  }
  for (const piece of sources.filter(s => s.kind === "other" && !isAddendum(s))) {
    dossier.coverage.excluded.push(pieceLabel(piece) + " · hors contrôle des textes");
  }
  for (const source of texts.slice(6)) dossier.coverage.unread.push(source.kind + " · " + source.name + " · limite de lecture");
  const limit = AbortSignal.any([signal, AbortSignal.timeout(18_000)]);
  if (texts.length > 6) dossier.notes.push("Lecture des textes limitée aux six premières pièces sur " + texts.length + ".");
  const known = dossier.demands.filter(d => d.kind === "CCTP").map(d => [d.title, d.detail].filter(Boolean).map(s => foldWords(s!)));
  let count = 0;
  for (const source of texts.slice(0, 6)) {
    signal.throwIfAborted();
    const name = source.kind + " · " + source.name;
    try {
      limit.throwIfAborted();
      const read = await readText(projectId, versionId, source, limit);
      const readable = read.pages.filter(p => p.text.trim());
      dossier.revisions.push([source.document ?? source.copy, read.hash, read.transcribed]);
      if (!readable.length) {
        dossier.coverage.unread.push(name + " · texte illisible");
        dossier.notes.push(name + " · texte illisible, contrôle impossible.");
        continue;
      }
      dossier.pieces.push(name + " · " + readable.length + " page(s) lue(s)" +
        (source.selected?.length ? " · sélection p. " + source.selected.join(", ") : ""));
      if (read.incomplete) {
        dossier.coverage.unread.push(name + " · texte tronqué ou pages manquantes");
        dossier.notes.push(name + " · lecture partielle, texte tronqué ou pages manquantes.");
      }
      if (read.transcribed) dossier.notes.push(name + " · transcription existante à vérifier sur l’original.");
      let hits = 0;
      for (const { page, text } of readable) {
        const access = { page, piece: source.document, copie: source.copy };
        for (const d of documentDemands(source.kind, source.name, access, text)) {
          hits++;
          const key = foldWords(d.title);
          if (source.kind === "CCTP" && known.some(parts => parts.some(part => part === key || part.startsWith(key + " ")))) continue;
          if (count === maxDemands) break;
          dossier.demands.push(d);
          count++;
        }
        if (count === maxDemands) break;
      }
      if (!hits) dossier.notes.push(name + " · aucune prescription explicite isolée. Vérifiez la pièce.");
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ChangedSource) throw error;
      dossier.coverage.unread.push(name + " · pièce illisible ou indisponible");
      dossier.notes.push(name + " · pièce illisible ou indisponible. Contenu non contrôlé.");
    }
  }
  if (count === maxDemands) dossier.notes.push("Lecture limitée aux 500 premières prescriptions repérées dans les fichiers.");
  if (count) dossier.checks.push(count + " passages à vérifier dans les textes. Les tableaux et schémas nécessitent une lecture de l’original.");
}
