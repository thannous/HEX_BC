import "server-only";

import { countMarkPageFrames } from "./count-mark-geometry-server";
import { createHash } from "node:crypto";

import { schematicTargets, type PageBlockTargets, type Schematic } from "./count-mark-blocks";
import type { OcrText } from "./count-mark-label-ocr";
import { readPageImageWords } from "./count-mark-label-ocr-server";
import {
  COUNT_MARK_LABEL_OCR_METHOD, labelKeep, labelLines, labelPageMarks, labelPageMissesTerms, labelPageReadable, locatableObservations, ocrLabelLines,
  type LabelAnswer, type LabelMark,
} from "./count-mark-labels";
import type { Poste } from "./poste-list";
import type { TakeoffItemAnswer } from "./poste-publication-size";
import { jsonbTextBytes } from "./rules/jsonb-size";
import { extractVectorPage, VECTOR_EXTRACTION_TIMEOUT_MS_PER_PAGE } from "./vectors/extraction";

type Frame = Awaited<ReturnType<typeof countMarkPageFrames>>[number];
/** A machine generation of marks as the publication takes it (public.publish_takeoff_count_marks). */
export type CountMarkGenerationPayload = { pages: Frame[]; marks: object[] };

/**
 * The time locating may take, from its start: « Situer sur le plan » answers within its route's 60 s (and the screen's),
 * leaving 20 s for its reads before and the command after; a reading's job locates before renewing its lease, which
 * lasts far longer, and never spends more than a minute on it. A page is not started with less than 2 s left; each
 * extraction gets at most what is left (and never more than its own 15 s).
 */
export const LABEL_LOCATE_ROUTE_BUDGET_MS = 40_000;
export const LABEL_LOCATE_JOB_BUDGET_MS = 60_000;
const LABEL_PAGE_MINIMUM_MS = 2_000;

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

/** The words read in a page's images, by PDF (its sha256) and page: one OCR pass per page for the call that holds it. */
export type LabelOcrCache = Map<string, Promise<{ texts: OcrText[]; complete: boolean; schematics?: Schematic[] } | null>>;

/**
 * The label proposals of these answers on the original PDF (count-mark-labels.ts): each page their observations name
 * extracted once, framed as the marks are (the visible page at scale 1). A page that cannot be framed or extracted, a scan
 * or a page hiding a layer locates nothing and stops nothing: it is named in `unread`, apart from a page read whose cited
 * terms are not found. So is a page not started, or cut, once the deadline (an instant of `clock`, performance.now by
 * default) is near. When a cited term has no text occurrence on its page, the page's raster images are read by OCR
 * (count-mark-label-ocr.ts) and their words join the matcher as lines of their own (method label_ocr); a page whose
 * images could not all be read in time is named in `unread` too, with what was read kept. Answers which observations were
 * located, by item, with the generation; null when nothing was located.
 */
export async function locateLabelGeneration(input: { bytes: Uint8Array; answers: readonly LabelAnswer[]; deadline: number;
  clock?: () => number;
  extract?: (bytes: Uint8Array, page: number, options: { timeoutMs: number }) => ReturnType<typeof extractVectorPage>;
  readImages?: typeof readPageImageWords; ocrCache?: LabelOcrCache }) {
  const extract = input.extract ?? extractVectorPage;
  const readImages = input.readImages ?? readPageImageWords;
  const ocrCache: LabelOcrCache = input.ocrCache ?? new Map();
  const clock = input.clock ?? (() => performance.now());
  let digest: string | null = null;
  const located = new Map<string, Set<number>>();
  /** The schematics of each page whose images were read (count-mark-blocks.ts). */
  const schematics = new Map<number, Schematic[]>();
  const pages = [...new Set(input.answers.flatMap((answer) => answer.observations.map((observation) => observation.page)))]
    .sort((left, right) => left - right);
  if (!pages.length) return { generation: null, located, unread: [] as number[], schematics };
  const frames = await countMarkPageFrames(input.bytes, pages, { omitUnreadable: true }).catch(() => [] as Frame[]);
  const unread = pages.filter((page) => !frames.some((frame) => frame.page === page));
  const generation = { pages: [] as Frame[], marks: [] as LabelMark[] };
  for (const frame of frames) {
    const left = input.deadline - clock();
    if (left < LABEL_PAGE_MINIMUM_MS) {
      unread.push(frame.page);
      continue;
    }
    const extraction = await extract(input.bytes, frame.page, { timeoutMs: Math.min(VECTOR_EXTRACTION_TIMEOUT_MS_PER_PAGE, left) })
      .catch(() => null);
    if (!extraction || !labelPageReadable(extraction, frame.geometry)) {
      unread.push(frame.page);
      continue;
    }
    const keep = labelKeep(extraction);
    let lines = labelLines(extraction.texts);
    const imagesLeft = input.deadline - clock();
    if (imagesLeft >= LABEL_PAGE_MINIMUM_MS && labelPageMissesTerms({ lines, keep, page: frame.page, answers: input.answers })) {
      digest ??= createHash("sha256").update(input.bytes).digest("hex");
      const key = `${digest}:${frame.page}`;
      let read = ocrCache.get(key);
      if (!read) {
        read = readImages(input.bytes, frame.page, { timeoutMs: imagesLeft }).catch(() => null);
        ocrCache.set(key, read);
      }
      const words = await read;
      if (words) lines = [...lines, ...ocrLabelLines(words.texts)];
      if (words?.schematics?.length) schematics.set(frame.page, words.schematics);
      if (!words?.complete) unread.push(frame.page);
    }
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
  unread.sort((left, right) => left - right);
  unread.splice(0, unread.length, ...new Set(unread));
  if (!generation.marks.length || jsonbTextBytes(generation) > GENERATION_LIMITS.bytes) {
    return { generation: null, located: new Map<string, Set<number>>(), unread, schematics };
  }
  return { generation, located, unread, schematics };
}

/**
 * The pages where the paid reader may read an item's sanitary blocks (count-mark-worker-server.ts): those whose read
 * images hold a schematic with a letter and some of the item's labels read by OCR (each linked to its observation).
 */
export function blockTargetsOf(located: { generation: { pages: Frame[]; marks: readonly LabelMark[] } | null; schematics: ReadonlyMap<number, Schematic[]> },
  itemId: string) {
  const targets = new Map<number, PageBlockTargets>();
  for (const [page, onPage] of located.schematics) {
    const labels = (located.generation?.marks ?? []).filter((mark) => mark.page === page).flatMap((mark) => mark.proposals
      .filter((proposal) => proposal.item_id === itemId && proposal.method === COUNT_MARK_LABEL_OCR_METHOD)
      .map((proposal) => ({ x: proposal.raw_centre[0], y: proposal.raw_centre[1], observation: proposal.observation_ordinal })));
    const wanted = schematicTargets(onPage, labels);
    if (wanted.size) targets.set(page, { schematics: onPage.map((schematic) => schematic.box), targets: wanted });
  }
  return targets;
}

type PaidMark = { page: number; x: number; y: number; proposals: Array<{ item_id: string } & Record<string, unknown>> };

/**
 * The label marks added to a paid generation of the same job (its frames are the job's own pages): only on a page it frames,
 * within the publication's bounds; whatever does not fit is left out. A label on the same object as a paid mark of the same
 * item (within 4 points, the marks' rule of one object) joins that mark as its proposals, so that the object stays one mark
 * linked to its observation; any other is its own mark. The publication sends them together and, should the label
 * proposals be refused, publishes the paid ones alone (publish_takeoff_item_answers).
 */
export function withLabelMarks(generation: CountMarkGenerationPayload, labels: readonly LabelMark[]): CountMarkGenerationPayload {
  const frames = new Map(generation.pages.map((frame) => [frame.page, frame.geometry]));
  const perPage = new Map<number, number>();
  for (const mark of generation.marks as Array<{ page: number }>) perPage.set(mark.page, (perPage.get(mark.page) ?? 0) + 1);
  const marks = (generation.marks as PaidMark[]).map((mark) => ({ ...mark, proposals: [...mark.proposals] }));
  let bytes = jsonbTextBytes(generation);
  for (const mark of labels) {
    const frame = frames.get(mark.page);
    const itemId = mark.proposals[0]?.item_id;
    const same = frame && marks.find((paid) => paid.page === mark.page && paid.proposals.some((entry) => entry.item_id === itemId)
      && !paid.proposals.some((entry) => entry.method === mark.proposals[0]?.method)
      && Math.hypot((paid.x - mark.x) * frame.width, (paid.y - mark.y) * frame.height) <= 4);
    if (same && same.proposals.length + mark.proposals.length <= 8 && bytes + jsonbTextBytes(mark.proposals) <= GENERATION_LIMITS.bytes) {
      same.proposals.push(...mark.proposals);
      bytes += jsonbTextBytes(mark.proposals);
      continue;
    }
    const size = jsonbTextBytes(mark) + 2;
    const count = perPage.get(mark.page) ?? 0;
    if (!frame || count >= GENERATION_LIMITS.pageMarks || marks.length >= GENERATION_LIMITS.marks
      || bytes + size > GENERATION_LIMITS.bytes) continue;
    marks.push(mark as PaidMark);
    perPage.set(mark.page, count + 1);
    bytes += size;
  }
  return { pages: generation.pages, marks };
}
