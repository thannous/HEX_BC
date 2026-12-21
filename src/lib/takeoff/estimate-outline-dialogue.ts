import { suggestDecision } from "./outline-decision";
import type { OutlineDraft } from "./estimate-outline-draft";
import { outlineMatch, type OutlineLine, type OutlineObservation, type OutlineSection } from "./estimate-outline";
import { promptLine } from "./prompt-text";
import { sha256Hex } from "./sha256";
import { decisionLines } from "./outline-decision-lines";
import type { OutlineDecision } from "./outline-decision";

type Query = {
  job: string; key: string; question: string; zone?: string; work: string; page: number | null;
  file: string | null; source: string | null;
};
type Note = { text: string; delivered: boolean };
export type BranchDialogue = {
  pending: number;
  instruction?: Note;
  questions: (Query & { match?: string; answer?: Note & {
    reviewed?: "retained" | "dismissed"; lineKey?: string; decision?: OutlineDecision; conflict?: boolean;
  } })[];
};
export type OutlineDialogue = {
  questions: (Query & { match: string; suggestion?: string | null })[];
  delivered: string[];
  zones?: Record<string, string | null>;
  receipts: { match: string; fileId?: string | null; page: number | null; tokens: string[] }[];
};

// Classification metadata stays in the private dialogue. A question alone cannot
// supply a zone for a measurement, nor can two different zones be collapsed into one.
const zoneKey = (row: OutlineObservation) => JSON.stringify([row.fileId, row.page, outlineMatch(row)]);
export function publishedZone(row: OutlineObservation, dialogue?: OutlineDialogue) {
  return dialogue?.zones?.[zoneKey(row)];
}

function measuredZones(rows: OutlineObservation[]) {
  const zones = new Map<string, string | null>();
  for (const row of rows) {
    if (row.questionOnly) continue;
    const key = zoneKey(row);
    const zone = promptLine(row.zone, 140);
    zones.set(key, zones.has(key) && zones.get(key) !== zone ? null : zone);
  }
  const known = [...zones].filter(([, zone]) => zone !== "");
  return known.length ? Object.fromEntries(known) : undefined;
}

// A control and a retry of the same evidence ask the same question only once. No measurement is copied.
export function dialogueSnapshot(job: string, rows: OutlineObservation[], delivered: string[]): OutlineDialogue | undefined {
  const questions = new Map<string, OutlineDialogue["questions"][number]>();
  for (const row of rows) {
    const question = promptLine(row.question, 500);
    if (!question) continue;
    const zone = promptLine(row.zone, 140);
    const match = outlineMatch(row);
    const key = sha256Hex(JSON.stringify([row.fileId ?? job, row.page, match, row.category, zone, question])).slice(0, 24);
    questions.set(key, { job, key, match, question, zone, work: promptLine(row.label, 150), page: row.page,
      file: row.fileId, source: row.fileId ? null : row.name, suggestion: row.suggestion });
  }
  if (questions.size || delivered.length) return { questions: [...questions.values()], delivered, zones: measuredZones(rows),
    receipts: rows.flatMap(row => row.received?.length
      ? [{ match: outlineMatch(row), fileId: row.fileId, page: row.page, tokens: row.received }] : []) };
}

/** A grouped reading can contain identical designations and page numbers from different PDFs. */
export function receivedFor(row: OutlineObservation, dialogue?: OutlineDialogue) {
  const match = outlineMatch(row);
  const receipts = dialogue?.receipts.filter(item => item.match === match && (item.fileId ?? null) === row.fileId &&
    (row.page === null || item.page === row.page));
  return receipts?.[0]?.tokens.filter(token => receipts.every(r => r.tokens.includes(token)));
}

/** Project pending questions onto today's classification, and keep an answered arbitration if a result is corrected. */
export function annotateDialogue(sections: OutlineSection[], draft: OutlineDraft, messages: OutlineDialogue[], files: Map<string, string>,
  aliases?: ReadonlyMap<string, string>) {
  const delivered = new Set(messages.flatMap(m => m.delivered));
  const pending = new Map(messages.flatMap(m => m.questions.map(q => [q.key, q] as const)));
  const byId = new Map<string, OutlineSection>();
  const byMatch = new Map<string, { node: OutlineSection; line: OutlineLine }[]>();
  function visit(node: OutlineSection) {
    byId.set(node.key, node);
    node.dialogue = { pending: 0, questions: [] };
    node.lines = node.lines.filter(line => !line.provisional);
    for (const line of node.lines) {
      const group = byMatch.get(line.match) ?? [];
      group.push({ node, line });
      byMatch.set(line.match, group);
    }
    node.children.forEach(visit);
  }
  sections.forEach(visit);
  const place = draft.answers?.length ? decisionLines(byId, draft) : null;
  for (const answer of draft.answers ?? []) {
    const match = answer.match ?? pending.get(answer.key)?.match;
    pending.delete(answer.key);
    const { branch, token, text, review, ...q } = answer;
    const section = byId.get(branch);
    if (!section || !place) continue;
    const origin = review?.item && sha256Hex(review.item).slice(0, 24);
    const retained = origin && [...byMatch.values()].flat().find(({ line }) => line.origins.some(o => o.key === origin));
    const { node, ...effect } = review
      ? { node: retained ? retained.node : section, reviewed: review.item ? "retained" as const : "dismissed" as const,
        ...(retained && { lineKey: retained.line.key, decision: answer.decision ?? suggestDecision(text) }) }
      : place(answer, match, section);
    node.dialogue!.questions.push({ ...q, source: q.file ? files.get(q.file) ?? null : q.source,
      answer: { text, delivered: delivered.has(token), ...effect } });
  }
  for (const entry of draft.instructions ?? []) {
    const node = byId.get(entry.branch);
    if (!node?.dialogue) continue;
    node.dialogue.instruction = { text: entry.text, delivered: delivered.has(entry.token) };
    const prior = new Set(entry.prior);
    for (const line of node.lines) {
      if (prior.has(line.key) || line.origins.some(origin => !origin.received?.includes(entry.token))) line.recheck = true;
    }
  }
  for (const { match, suggestion: original, ...q } of pending.values()) {
    const suggestion = original && (aliases?.get(original) ?? original);
    const candidates = byMatch.get(match) ?? [];
    // Homonyms from different trades can share a suggestion. The source page
    // takes precedence, and an unresolved tie remains for the estimator.
    const document = sha256Hex(q.file ?? q.job).slice(0, 24);
    const located = candidates.filter(({ line }) => line.match === line.key || line.origins.some(origin =>
      origin.document === document && (q.page === null || origin.page === q.page)
      && (q.file || !q.source || !origin.name || origin.name === q.source)));
    const [first, ...others] = located;
    const exact = first && others.every(c => c.node === first.node) ? first : undefined;
    let node = exact?.node ?? (!candidates.length && suggestion && byId.get(suggestion));
    if (!node) {
      // The control may remove an ouvrage. Its question remains actionable without resurrecting its quantity.
      const key = sha256Hex("outline-unplaced-questions").slice(0, 24);
      node = byId.get(key);
      if (!node) {
        node = { key, title: "Questions à classer", count: 0, lines: [], children: [] };
        sections.push(node);
        visit(node);
      }
    }
    node.dialogue!.questions.push({ ...q, match, work: exact?.line.title ?? q.work, source: q.file ? files.get(q.file) ?? null : q.source });
  }
  function count(node: OutlineSection): number {
    node.count = node.lines.length + node.children.reduce((sum, child) => sum + count(child), 0);
    node.dialogue!.pending = node.dialogue!.questions.filter(q => !q.answer).length +
      node.children.reduce((sum, child) => sum + child.dialogue!.pending, 0);
    return node.count;
  }
  return sections.reduce((sum, node) => sum + count(node), 0);
}
