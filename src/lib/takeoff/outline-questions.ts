import type { TakeoffExchange } from "./types";
import { inferredSectionKey, type OutlineObservation } from "./estimate-outline";
import type { UnmeasuredQuestion } from "./estimate-outline-result";
import { promptLine } from "./prompt-text";

// A question does not require a measurement. These rows only feed the conversation, never the estimate.
export function outlineQuestions(input: {
  jobId: string; part: number; pages: number; explicit: UnmeasuredQuestion[];
  raw: TakeoffExchange; checked?: TakeoffExchange; rows: OutlineObservation[];
  source: (page: number) => Pick<OutlineObservation, "fileId" | "name" | "page"> | undefined;
}) {
  const result: OutlineObservation[] = [];
  const seen = new Set<string>();
  const signature = (page: number | null, file: string | null, question: string, work: string, zone?: string | null) =>
    JSON.stringify([file, page, promptLine(work, 120).toLowerCase(), promptLine(zone, 140).toLowerCase(),
      promptLine(question, 500).toLowerCase().replace(/[\s?!.]+/gu, " ")]);
  for (const row of input.rows) if (row.question) seen.add(signature(row.page, row.fileId, row.question, row.label, row.zone));

  function ask(page: number | undefined, question: string | undefined | null, work: string,
    options?: { zone?: string | null; suggestion?: string | null; unit?: string; category?: string | null }) {
    if (!page || page > input.pages || !question?.trim()) return;
    const source = input.source(page);
    if (!source) return;
    const key = signature(source.page, source.fileId, question, work, options?.zone);
    if (seen.has(key)) return;
    seen.add(key);
    const category = promptLine(options?.category, 150);
    const matches = new Set(input.rows.flatMap(row => category && row.category === category
      ? [row.suggestion || inferredSectionKey(category, row.unit)] : []));
    const suggestion = options?.suggestion ?? (matches.size === 1 ? [...matches][0] : null);
    result.push({ ...source, id: [input.jobId, input.part, "question", result.length].join(":"),
      questionOnly: true, stage: "fragment", label: promptLine(work, 120, "Point à préciser"),
      itemId: null, quantity: null, unit: options?.unit ?? null, note: null, category: options?.category ?? null,
      suggestion, question: promptLine(question, 500), zone: promptLine(options?.zone, 140) });
  }
  for (const q of input.explicit) ask(q.page, q.question, q.work, { zone: q.zone, suggestion: q.outline_section, category: q.category });
  // Uncertainty or source guards may legitimately remove a proposed quantity after classification.
  for (const item of input.raw.items) {
    const row = item as typeof item & { outline_question?: string; outline_zone?: string; outline_section?: string };
    ask(item.source_page ?? undefined, row.outline_question, item.designation,
      { zone: row.outline_zone, suggestion: row.outline_section, category: item.category, unit: item.unit });
  }
  // Recover only an explicit request for arbitration, including an issue from the independent check.
  const warnings = [...input.raw.warnings, ...(input.checked?.warnings ?? [])];
  for (const { message, item_index } of warnings) {
    const match = /question\s+au\s+chiffreur\s*[:–—-]\s*([^?]+\?)/iu.exec(message);
    if (!match) continue;
    const item = item_index == null ? undefined : input.raw.items[item_index];
    const page = item?.source_page ?? Number(/\bpage\s+(\d+)/iu.exec(message)?.[1] ?? (input.pages === 1 ? 1 : 0));
    const subject = message.slice(0, match.index).replace(/^.*?\bpage\s+\d+\s*[:–—-]?\s*/iu, "")
      .replace(/^À préciser\s*·\s*/iu, "").split(/[.:]/u)[0].replace(/[–—\s-]+$/u, "");
    ask(page, match[1], item?.designation ?? subject, { unit: item?.unit, category: item?.category });
  }
  return result;
}
