import "server-only";

import { countMarkPageFrames } from "./count-mark-geometry-server";
import { labelKeep, labelPageMarks, locatableObservations, type LabelAnswer, type LabelMark } from "./count-mark-labels";
import type { Poste } from "./poste-list";
import type { TakeoffItemAnswer } from "./poste-publication-size";
import { jsonbTextBytes } from "./rules/jsonb-size";
import { mergeTextLines } from "./vectors/labels";
import { extractVectorPage } from "./vectors/extraction";

type Frame = Awaited<ReturnType<typeof countMarkPageFrames>>[number];
/** A machine generation of marks as the publication takes it (public.publish_takeoff_count_marks). */
export type CountMarkGenerationPayload = { pages: Frame[]; marks: object[] };

/** The publication's bounds of one generation: 20,000 marks, 5,000 on a page, 16 MiB. */
const GENERATION_LIMITS = { marks: 20_000, pageMarks: 5_000, bytes: 16_777_216 };

/** The answers of a publication that the locator reads, with their poste's label: a counted poste's measured observations. */
export function labelAnswersOf(answers: readonly TakeoffItemAnswer[], items: readonly Poste[]): LabelAnswer[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return answers.flatMap((answer) => {
    const item = byId.get(answer.item_id);
    if (!item) return [];
    const observations = locatableObservations(answer, item.expectedUnit);
    return observations.length ? [{ itemId: answer.item_id, label: item.label, observations }] : [];
  });
}

/**
 * The label proposals of these answers on the original PDF (count-mark-labels.ts): each page their observations name
 * extracted once, framed as the marks are (the visible page at scale 1). A page that cannot be framed or extracted, a scan,
 * locates nothing and stops nothing. Answers which observations were located, by item, with the generation; null when
 * nothing was located.
 */
export async function locateLabelGeneration(input: { bytes: Uint8Array; answers: readonly LabelAnswer[];
  extract?: (bytes: Uint8Array, page: number) => ReturnType<typeof extractVectorPage> }) {
  const extract = input.extract ?? extractVectorPage;
  const located = new Map<string, Set<number>>();
  const pages = [...new Set(input.answers.flatMap((answer) => answer.observations.map((observation) => observation.page)))]
    .sort((left, right) => left - right);
  if (!pages.length) return { generation: null, located };
  const frames = await countMarkPageFrames(input.bytes, pages, { omitUnreadable: true }).catch(() => [] as Frame[]);
  const generation = { pages: [] as Frame[], marks: [] as LabelMark[] };
  for (const frame of frames) {
    const extraction = await extract(input.bytes, frame.page).catch(() => null);
    if (!extraction) continue;
    const keep = labelKeep(extraction);
    const lines = mergeTextLines(extraction.texts);
    let onPage = 0;
    for (const answer of input.answers) {
      const { marks } = labelPageMarks({ extraction, frame: frame.geometry, page: frame.page, itemId: answer.itemId,
        label: answer.label, observations: answer.observations, keep, lines });
      const kept = marks.slice(0, Math.max(0, Math.min(GENERATION_LIMITS.pageMarks - onPage, GENERATION_LIMITS.marks - generation.marks.length)));
      if (!kept.length) continue;
      onPage += kept.length;
      generation.marks.push(...kept);
      const ordinals = located.get(answer.itemId) ?? new Set<number>();
      for (const mark of kept) for (const proposal of mark.proposals) ordinals.add(proposal.observation_ordinal);
      located.set(answer.itemId, ordinals);
    }
    if (onPage) generation.pages.push({ page: frame.page, geometry: { ...frame.geometry, view_box: [...frame.geometry.view_box] } });
  }
  if (!generation.marks.length || jsonbTextBytes(generation) > GENERATION_LIMITS.bytes) return { generation: null, located: new Map<string, Set<number>>() };
  return { generation, located };
}

/**
 * The label marks added to a paid generation of the same job (its frames are the job's own pages): only on a page it frames,
 * within the publication's bounds; whatever does not fit is left out, the paid generation untouched.
 */
export function withLabelMarks(generation: CountMarkGenerationPayload, labels: readonly LabelMark[]): CountMarkGenerationPayload {
  const framed = new Set(generation.pages.map((frame) => frame.page));
  const perPage = new Map<number, number>();
  for (const mark of generation.marks as Array<{ page: number }>) perPage.set(mark.page, (perPage.get(mark.page) ?? 0) + 1);
  const marks = [...generation.marks];
  let bytes = jsonbTextBytes(generation);
  for (const mark of labels) {
    const size = jsonbTextBytes(mark) + 2;
    const count = perPage.get(mark.page) ?? 0;
    if (!framed.has(mark.page) || count >= GENERATION_LIMITS.pageMarks || marks.length >= GENERATION_LIMITS.marks
      || bytes + size > GENERATION_LIMITS.bytes) continue;
    marks.push(mark);
    perPage.set(mark.page, count + 1);
    bytes += size;
  }
  return { pages: generation.pages, marks };
}
