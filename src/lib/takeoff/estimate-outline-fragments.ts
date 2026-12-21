import type { TakeoffPdfChunk } from "./chunking";
import type { OutlineObservation } from "./estimate-outline";
import { suggestionOf, questionOf, type UnmeasuredQuestion } from "./estimate-outline-result";
import { outlineQuestions } from "./outline-questions";
import { mergePosteReadings, type PosteFragmentReading } from "./poste-exchange-merge";
import type { DownloadedTakeoffFile } from "./source-loader";
import type { TakeoffExchange } from "./types";
import { checkUnit } from "./written-quantity";

type Control = {
  readings: { id: number; quantity: number | null; unit: string | null }[];
  pages: { page: number; issues: { kind: string }[] }[];
};

/** Produce one preview per measured object, never a second object from a control or an overlapping page. */
export function outlineChunk(jobId: string, source: DownloadedTakeoffFile, chunk: TakeoffPdfChunk,
  owned: readonly number[], exchange: TakeoffExchange, automatic: boolean, control?: Control,
  dialogue?: { explicit: UnmeasuredQuestion[]; raw: TakeoffExchange }): OutlineObservation[] {
  const checks = new Map(control?.readings.map(reading => [reading.id, reading]));
  const flagged = new Set(control?.pages.filter(page => page.issues.length).map(page => page.page));
  const rows = exchange.items.flatMap<OutlineObservation>((item, index) => {
    if (!item.source_page) return [];
    const offset = chunk.startPage + item.source_page - 2;
    if (!owned.includes(offset + 1)) return [];
    const file = source.sourceDocumentsByPage?.[offset] ?? source.sourceDocument;
    const check = checks.get(index + 1);
    const note = check && (check.quantity !== item.quantity || !check.unit || checkUnit(check.unit) !== checkUnit(item.unit))
      ? check.quantity == null ? "Contrôle non concluant" : "Écart au contrôle · " + check.quantity + " " + check.unit
      : flagged.has(item.source_page) ? "Anomalie sur cette page" : item.hypothesis ? "Hypothèse à vérifier" : null;
    return [{
      id: [jobId, chunk.index, index].join(":"), itemId: null, label: item.designation, category: item.category ?? null,
      suggestion: suggestionOf(item), ...questionOf(item),
      fileId: file?.kind === "plan_file" ? file.plan_file_id : null,
      name: source.sourceFileNamesByPage?.[offset] ?? source.fileName,
      page: source.sourcePageNumbersByPage?.[offset] ?? offset + 1,
      quantity: item.quantity, unit: item.unit, note, stage: control ? "controlled" : automatic ? "first" : "fragment",
    }];
  });
  if (!dialogue) return rows;
  const questions = outlineQuestions({ jobId, part: chunk.index, pages: chunk.endPage - chunk.startPage + 1,
    ...dialogue, rows, checked: control ? exchange : undefined, source(page) {
      const offset = chunk.startPage + page - 2;
      if (!owned.includes(offset + 1)) return;
      const file = source.sourceDocumentsByPage?.[offset] ?? source.sourceDocument;
      return { fileId: file?.kind === "plan_file" ? file.plan_file_id : null,
        name: source.sourceFileNamesByPage?.[offset] ?? source.fileName, page: source.sourcePageNumbersByPage?.[offset] ?? offset + 1 };
    } });
  return [...rows, ...questions];
}

export function outlineFragment(jobId: string, fileId: string, fragment: PosteFragmentReading,
  context: Pick<Parameters<typeof mergePosteReadings>[0], "items" | "views" | "objective">): OutlineObservation[] {
  // Apply the same scale, supporting-view and quantity checks as publication, on this batch's own pages only.
  const requested = new Set(fragment.requestedItemIds);
  const owned = new Set(fragment.ownedPages);
  const ownFragment = { ...fragment, answers: fragment.answers.map(answer => ({
    ...answer, observations: answer.observations.filter(row => owned.has(row.page)),
  })) };
  const { answers } = mergePosteReadings({ ...context, items: context.items.filter(item => requested.has(item.id)),
    planPages: fragment.ownedPages, fragments: [ownFragment] });
  return answers.flatMap(answer => {
    if (answer.outcome === "not_found") return [];
    const pages = new Set(answer.observations.filter(row => row.role !== "alternative").map(row => row.page));
    const value = answer.quantity ?? answer.candidate;
    const raw = fragment.answers.find(item => item.itemId === answer.itemId);
    const question = raw?.outcome === "uncertain" && raw.reasonText?.includes("?") ? raw.reasonText : undefined;
    return [{
      id: [jobId, fragment.chunkId, answer.itemId].join(":"), itemId: answer.itemId,
      label: context.items.find(item => item.id === answer.itemId)?.label ?? "", question, category: null, fileId,
      page: raw?.incompletePages?.length === 1 ? raw.incompletePages[0] :
        pages.size === 1 ? [...pages][0] : raw?.searchedPages.length === 1 ? raw.searchedPages[0] : null, name: null,
      quantity: value?.value ?? null, unit: value?.unit ?? null,
      note: answer.outcome === "uncertain" || context.objective === "estimate" ? "Indication à confirmer" : null,
      stage: "fragment" as const,
    }];
  });
}
