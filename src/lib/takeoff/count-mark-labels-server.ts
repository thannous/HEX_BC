import "server-only";

import { countMarkPageFrames } from "./count-mark-geometry-server";

import { schematicTargets, type PageBlockTargets, type Schematic } from "./count-mark-blocks";
import type { OcrText } from "./count-mark-label-ocr";
import { readPageImageWords } from "./count-mark-label-ocr-server";
import {
  COUNT_MARK_LABEL_OCR_METHOD, labelKeep, labelLines, marksOnReadablePage, labelPageMissesTerms, labelPageReadable, locatableObservations, ocrLabelLines, prepareLabelSearch,
  type LabelAnswer, type LabelLine, type LabelMark,
} from "./count-mark-labels";
import type { Poste } from "./poste-list";
import type { TakeoffItemAnswer } from "./poste-publication-size";
import { jsonbTextBytes } from "./rules/jsonb-size";
import { sha256Hex } from "./sha256";
import { createVectorDocumentReader, VECTOR_EXTRACTION_TIMEOUT_MS_PER_PAGE, type VectorPageExtraction } from "./vectors/extraction";
import type { PageModel } from "./vectors/page-model";
import { isRasterExtraction } from "./vectors/pipeline";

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
// Bound the parser retained between small pages. A dense page gets its own fresh process on the next read.
const REUSE_RSS_LIMIT_KB = 128 * 1024;
const REUSE_PAGE_LIMIT = 2;

/** The publication's bounds of one generation: 20,000 marks, 5,000 on a page, 16 MiB. */
const GENERATION_LIMITS = { marks: 20_000, pageMarks: 5_000, bytes: 16_777_216 };

/** The answers of a publication that the locator reads, with their poste's label: a counted poste's measured observations. */
export function labelAnswersOf(answers: readonly TakeoffItemAnswer[], items: readonly Poste[]): LabelAnswer[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return answers.flatMap((answer) => {
    const item = byId.get(answer.item_id);
    if (!item) return [];
    const observations = locatableObservations(answer, item.expectedUnit);
    return observations.length ? [{ itemId: answer.item_id, label: item.label, quantity: answer.quantity?.value ?? null, observations }] : [];
  });
}

/** The words read in a page's images, by PDF (its sha256) and page: one OCR pass per page for the call that holds it. */
export type LabelOcrCache = Map<string, Promise<{ texts: OcrText[]; complete: boolean; failure?: string | null; schematics?: Schematic[] }>>;

// A counted plan can need the very text its vector reading just extracted.
// Reuse only the original document, an unlayered drawing, and the same page
// geometry. Nothing leaves the job. Keep only the text and exclusion regions.
export function collectLabelText(source: Uint8Array, wanted: ReadonlySet<number>) {
  type Sheet = {
    width: number; height: number; texts: VectorPageExtraction["texts"]; keep: ReturnType<typeof labelKeep>;
  };
  const sheets = new Map<number, Sheet>();
  let runsLeft = 32_000, charsLeft = 1_000_000, preparationMs = 0;
  const sameFile = (bytes: Uint8Array) => bytes.buffer === source.buffer &&
    bytes.byteOffset === source.byteOffset && bytes.byteLength === source.byteLength;
  return {
    get preparationMs() { return preparationMs; },
    observe(bytes: Uint8Array, page: number, model: PageModel) {
      if (!sameFile(bytes) || !wanted.has(page) || sheets.has(page)) return;
      const e = model.extraction;
      if (e.page !== page || e.layers.length || isRasterExtraction(e) || e.texts.length > runsLeft) return;
      const start = performance.now();
      try {
        const chars = e.texts.reduce((sum, text) => sum + text.str.length, 0);
        if (chars > charsLeft) return;
        sheets.set(page, { width: e.width, height: e.height, texts: e.texts, keep: labelKeep(e, model) });
        runsLeft -= e.texts.length;
        charsLeft -= chars;
      } finally {
        preparationMs += performance.now() - start;
      }
    },
    take(bytes: Uint8Array, frame: Frame) {
      const sheet = sameFile(bytes) && sheets.get(frame.page);
      if (!sheet || sheet.width !== frame.geometry.width || sheet.height !== frame.geometry.height) return;
      sheets.delete(frame.page);
      return sheet;
    },
    clear: () => sheets.clear(),
  };
}

/**
 * The label proposals of these answers on the original PDF (count-mark-labels.ts): each page their observations name
 * extracted once, framed as the marks are (the visible page at scale 1). A page that cannot be framed or extracted, a scan
 * or a page hiding a layer locates nothing and stops nothing: it is named in `unread`, apart from a page read whose cited
 * terms are not found. So is a page not started, or cut, once the deadline (an instant of `clock`, performance.now by
 * default) is near.
 *
 * The text layer of every page is read first. Then, with the time left, a page where a cited term has no text occurrence
 * has its raster images read by OCR (count-mark-label-ocr.ts), whose words join the matcher as lines of their own (method
 * label_ocr). A page whose images could not all be read keeps what was read, and is named in `unread` only when its text
 * located nothing. Answers which observations were located, by item, with the generation; null when nothing was located;
 * and `ocrIncomplete`, the pages whose images were not all read and why (labelLocateTrace logs them).
 */
export async function locateLabelGeneration(input: { bytes: Uint8Array; answers: readonly LabelAnswer[]; deadline: number;
  clock?: () => number;
  vectorText?: ReturnType<typeof collectLabelText>;
  extract?: (bytes: Uint8Array, page: number, options: { timeoutMs: number }) => Promise<VectorPageExtraction>;
  readImages?: typeof readPageImageWords; ocrCache?: LabelOcrCache }) {
  const readImages = input.readImages ?? readPageImageWords;
  const ocrCache: LabelOcrCache = input.ocrCache ?? new Map();
  const clock = input.clock ?? (() => performance.now());
  // Charge the locator for the exclusions prepared during the vector pass.
  const deadline = input.deadline - (input.vectorText?.preparationMs ?? 0);
  const located = new Map<string, Set<number>>();
  const ocrIncomplete: LabelOcrIncomplete[] = [];
  /** The schematics of each page whose images were read (count-mark-blocks.ts). */
  const schematics = new Map<number, Schematic[]>();
  const pages = [...new Set(input.answers.flatMap((answer) => answer.observations.map((observation) => observation.page)))]
    .sort((left, right) => left - right);
  if (!pages.length) return { generation: null, located, unread: [] as number[], ocrIncomplete, schematics };
  const frames = await countMarkPageFrames(input.bytes, pages, { omitUnreadable: true }).catch(() => [] as Frame[]);
  const unread = pages.filter((page) => !frames.some((frame) => frame.page === page));
  // The places an answer's fallback terms may still add, across its pages (labelPageMarks): its counted quantity at first.
  const allowances = () => new Map(input.answers.map((answer) => [answer.itemId, answer.quantity]));
  const reader = (read: PageRead, left: Map<string, number | null>) => {
    const find = prepareLabelSearch(read.lines, read.keep);
    return (answer: LabelAnswer) => {
      const page = marksOnReadablePage({ frame: read.frame.geometry, page: read.frame.page, itemId: answer.itemId,
        label: answer.label, observations: answer.observations, fallbackAllowance: left.get(answer.itemId) ?? null }, find);
      const allowance = left.get(answer.itemId);
      if (allowance !== null && allowance !== undefined) left.set(answer.itemId, allowance - page.fallbackAdded);
      return page.marks;
    };
  };
  // 1. The text layer of every page.
  type PageRead = { frame: Frame; raster: boolean; keep: ReturnType<typeof labelKeep>; lines: LabelLine[] };
  const reads: PageRead[] = [];
  // Wait for a failed process to exit before we budget another page.
  // Never keep a dense page's parser around for the rest of the plan.
  let document: ReturnType<typeof createVectorDocumentReader> | undefined;
  let pagesRead = 0;
  const extract = input.extract ?? (async (bytes, page, options) => {
    document ??= createVectorDocumentReader(bytes);
    let result: VectorPageExtraction | undefined;
    try {
      result = await document.read(page, options);
      return result;
    } finally {
      if (!result || ++pagesRead >= REUSE_PAGE_LIMIT || result.memory.max_rss_kb >= REUSE_RSS_LIMIT_KB) {
        await document.close();
        document = undefined;
        pagesRead = 0;
      }
    }
  });
  try {
    for (const frame of frames) {
      const left = deadline - clock();
      if (left < LABEL_PAGE_MINIMUM_MS) {
        unread.push(frame.page);
        continue;
      }
      const saved = input.vectorText?.take(input.bytes, frame);
      if (saved) {
        reads.push({ frame, raster: false, keep: saved.keep, lines: labelLines(saved.texts) });
        continue;
      }
      const extraction = await extract(input.bytes, frame.page, { timeoutMs: Math.min(VECTOR_EXTRACTION_TIMEOUT_MS_PER_PAGE, left) })
        .catch(() => null);
      if (!extraction || !labelPageReadable(extraction, frame.geometry)) {
        unread.push(frame.page);
        continue;
      }
      // Never retain earlier pages' points, paths or model during OCR.
      reads.push({ frame, raster: isRasterExtraction(extraction), keep: labelKeep(extraction), lines: labelLines(extraction.texts) });
    }
  } finally {
    await document?.close();
  }
  // 2. The images of the pages whose text misses a cited term, with the time left.
  let digest: string | null = null;
  for (const read of reads) {
    // A page covered by images is read by its text only: its pictures are the scan under the drawing, or its tiles.
    if (read.raster) continue;
    if (!labelPageMissesTerms({ lines: read.lines, keep: read.keep, page: read.frame.page, answers: input.answers })) continue;
    const byAnswer = reader(read, allowances());
    const byText = input.answers.some((answer) => byAnswer(answer).length);
    const left = deadline - clock();
    if (left < LABEL_PAGE_MINIMUM_MS) {
      if (!byText) unread.push(read.frame.page);
      continue;
    }
    digest ??= sha256Hex(input.bytes);
    const key = `${digest}:${read.frame.page}`;
    let pending = ocrCache.get(key);
    if (!pending) {
      pending = readImages(input.bytes, read.frame.page, { timeoutMs: left })
        .catch((error: unknown) => ({ texts: [], complete: false, failure: error instanceof Error ? error.message : String(error) }));
      ocrCache.set(key, pending);
    }
    const words = await pending;
    // Why a page's images were not all read (the trace: the page and the reason, never the plan's content).
    if (words.failure || !words.complete) ocrIncomplete.push({ page: read.frame.page, reason: (words.failure ?? "incomplete").slice(0, 200) });
    read.lines = [...read.lines, ...ocrLabelLines(words.texts)];
    if (words.schematics?.length) schematics.set(read.frame.page, words.schematics);
    if (!words.complete && !byText) unread.push(read.frame.page);
  }
  // 3. The proposals of every page read.
  const generation = { pages: [] as Frame[], marks: [] as LabelMark[] };
  const left = allowances();
  for (const read of reads) {
    let onPage = 0;
    const byAnswer = reader(read, left);
    for (const answer of input.answers) {
      const marks = byAnswer(answer);
      const kept = marks.slice(0, Math.max(0, Math.min(GENERATION_LIMITS.pageMarks - onPage, GENERATION_LIMITS.marks - generation.marks.length)));
      if (!kept.length) continue;
      onPage += kept.length;
      generation.marks.push(...kept);
      const ordinals = located.get(answer.itemId) ?? new Set<number>();
      for (const mark of kept) for (const proposal of mark.proposals) ordinals.add(proposal.observation_ordinal);
      located.set(answer.itemId, ordinals);
    }
    if (onPage) generation.pages.push({ page: read.frame.page, geometry: { ...read.frame.geometry, view_box: [...read.frame.geometry.view_box] } });
  }
  unread.sort((left, right) => left - right);
  unread.splice(0, unread.length, ...new Set(unread));
  if (!generation.marks.length || jsonbTextBytes(generation) > GENERATION_LIMITS.bytes) {
    return { generation: null, located: new Map<string, Set<number>>(), unread, ocrIncomplete, schematics };
  }
  return { generation, located, unread, ocrIncomplete, schematics };
}

/** A page whose images were not all read, and why (a reason, never the plan's content). */
export type LabelOcrIncomplete = { page: number; reason: string };
type LabelLocateOutcome = Awaited<ReturnType<typeof locateLabelGeneration>>;

/**
 * What a locate did, for the server's log (no table holds it): how many answers and observations it was given and how
 * many it located, the marks it made, the pages it could not read, those whose images were not all read, and the
 * failure that stopped it. Counts, pages and reasons only, never the plan's content nor an evidence.
 */
export function labelLocateTrace(answers: readonly LabelAnswer[], outcome: LabelLocateOutcome | null, failure: string | null = null) {
  const located = outcome?.located ?? new Map<string, Set<number>>();
  const answersLocated = answers.filter((answer) => (located.get(answer.itemId)?.size ?? 0) > 0).length;
  return {
    answers: answers.length, answersLocated, answersNotLocated: answers.length - answersLocated,
    observations: answers.reduce((sum, answer) => sum + answer.observations.length, 0),
    observationsLocated: [...located.values()].reduce((sum, ordinals) => sum + ordinals.size, 0),
    marks: outcome?.generation?.marks.length ?? 0, unreadPages: outcome?.unread ?? [], ocrIncomplete: outcome?.ocrIncomplete ?? [],
    failure: failure?.slice(0, 200) ?? null,
  };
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
    if (wanted.size) targets.set(page, { schematics: onPage.map(({ box, pixels }) => ({ box, pixels })), targets: wanted });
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
