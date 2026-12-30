import type { StructuredCall, TokenUsage } from "@/lib/ai/structured-call";
import {
  buildPdfChunks,
  createChunkPromptSourceHint,
  createPdfChunkBytes,
  getPdfPageCount,
  ownedChunkPages,
} from "@/lib/takeoff/chunking";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import {
  cloneLevelCChunkMetrics,
  mapToLevelCNormalizedError,
  type LevelCChunkMetric,
  type LevelCProcessingError,
} from "@/lib/takeoff/level-c-chunk-metrics";
import {
  planPosteExchangeCalls,
  PosteExchangeRefusal,
  POSTE_EXCHANGE_PROMPT_VERSION,
  validatePosteExchangeOutput,
} from "@/lib/takeoff/poste-exchange";
import {
  mergePosteReadings,
  remapPosteFragmentReading,
  type PosteFragmentReading,
  type PostePlanReading,
  type PosteVectorReading,
} from "@/lib/takeoff/poste-exchange-merge";
import { planReadingReferenceFiles, type PlanReadingReference } from "@/lib/takeoff/plan-reading-inputs";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import type { Poste } from "@/lib/takeoff/poste-list";
import type { TakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { TAKEOFF_LEVEL_C } from "@/lib/takeoff/processing-context";
import { viewInstructions } from "./drawing-reading";
import { readingView, isSupportingView, type ReadingView } from "./drawing-view";
import { posteViews } from "./poste-view-scales";
import { restoreMeasurement } from "./reading-recovery-server";
import { markPosteGaps, posteReadingSchema } from "./poste-reading-gaps";
import { getTakeoffItemReadingPrompt } from "@/lib/takeoff/prompts";
import { rejectedTakeoffAnswerMetrics } from "@/lib/takeoff/rejected-provider-answer";
import { isAirNetwork } from "@/lib/takeoff/trade-keys";
import type { VectorPageOutcome } from "@/lib/takeoff/vectors/worker-server";

/**
 * The local reader of the second measuring order (lot 4): one plan's PDF read against a sealed list of items, through
 * the job's local provider (the creator's ChatGPT plan, or the controlled provider of the tests and journeys). Each call
 * attaches one fragment of the plan and asks one batch of items (`poste-exchange.ts`); its answer is checked against the
 * call before anything else reads it, and the first refusal stops the plan's analysis, its calls' metrics kept. The
 * reading's answers are merged per item only once every call answered (`finishPlanReading`), with the vector reading of
 * the plan's own pages, and checked again as a whole. Nothing is written here: the processor publishes the result.
 */

export type PosteUnitReading = {
  objective?: TakeoffPreparationSnapshot["preparation"]["objective"];
  views?: ReadonlyMap<number, ReadingView | undefined>;
  fragments: PosteFragmentReading[];
  /** The plan's original pages, in the order of its PDF. */
  planPages: number[];
  calls: number;
  reusedCalls?: number;
  pageCount: number;
  chunksCount: number;
  tokenUsage: TokenUsage;
  costCents: number;
  durationMs: number;
  metrics: LevelCChunkMetric[];
};

function emptyMetric(index: number, chunk: { startPage: number; endPage: number }, model: string): LevelCChunkMetric {
  return { provider: "chatgpt", index, start: chunk.startPage, end: chunk.endPage, input_tokens: 0, reasoning_tokens: 0, output_tokens: 0,
    token_count: 0, cost_cents: 0, duration_ms: 0, model, timed_out: false, budget_exceeded: false, status: "failed" };
}

/** A refusal of the exchange, as the plan's analysis records it: the public reason « Extraction incomplète sur ce document. ». */
function refusalError(refusal: PosteExchangeRefusal, jobId: string) {
  return new TakeoffError({ status: 422, code: TakeoffErrorCode.TAKEOFF_LEVEL_C_INVALID_SCHEMA, message: refusal.message, retryable: false,
    jobId, level: TAKEOFF_LEVEL_C, details: { reason: refusal.code, chunk_id: refusal.details.chunkId,
      ...(refusal.details.keys ? { keys: refusal.details.keys.slice(0, 20), key_count: refusal.details.keys.length } : {}),
      ...(refusal.details.pages ? { pages: refusal.details.pages.slice(0, 50) } : {}) } });
}

/** The plan's pages: the original page of each page of its PDF, once each. */
export function planPagesOf(pageCount: number, originalPageNumbers: readonly number[] | undefined) {
  const pages = Array.from({ length: pageCount }, (_, index) => originalPageNumbers?.[index] ?? index + 1);
  if (new Set(pages).size !== pages.length || pages.some((value) => !Number.isInteger(value) || value < 1)) {
    throw new Error("Each page of the plan's PDF needs its own original page.");
  }
  return pages;
}

export async function readPlanAgainstItemList(input: {
  call: StructuredCall;
  job: { id: string; tenant_id: string };
  /** The requested items, in the sealed list's order. */
  items: readonly Poste[];
  listRevision: number;
  model: string;
  /** The detailed reading's configuration, bounded by what the request has left (`boundTakeoffAttemptByRequest`). */
  config: { thresholdPages: number; chunkSizePages: number; overlapPages: number; timeoutMs: number; maxTotalTokens: number;
    maxCostCents: number };
  /** The plan's PDF as the job reads it (its retained pages), and the original page of each of its pages. */
  pdf: { fileName: string; bytes: ArrayBuffer; originalPageNumbers?: number[]; originalBytes?: ArrayBuffer };
  /** The references the reading rule admitted for the job (`plan-reading-inputs.ts`): the written technical pieces. */
  references?: readonly PlanReadingReference[];
  preparation?: TakeoffPreparationSnapshot | null;
  scopedAreas?: readonly TakeoffPlanArea[];
  planFileId?: string;
  /** The ratio the confirmed preparation retained for an original page of the plan (`preparationPageScale`), if any. */
  pageScale?: (originalPage: number) => number | null;
  /** Before each call: the processor's own checks (the lease renewed, the tenant still active). */
  beforeCall?: () => Promise<void>;
  report?: import("./reading-progress").ReportReadingProgress;
  checkpoint?: (total: number) => (index: number, inputs: unknown[], answer?: unknown) => Promise<unknown>;
  onFragment?: (fragment: PosteFragmentReading, views: ReadonlyMap<number, ReadingView | undefined>, received: string[]) => Promise<void>;
  outlineContext?: (received: string[]) => Promise<string>;
}): Promise<PosteUnitReading> {
  const pageCount = await getPdfPageCount(input.pdf.bytes);
  const planPages = planPagesOf(pageCount, input.pdf.originalPageNumbers);
  const chunks = buildPdfChunks(pageCount, input.config);
  const source = input.preparation?.preparation.sources.find(plan => plan.document_id === input.planFileId);
  const { layouts, scales } = await posteViews(source, input.pdf, planPages);
  const views = new Map(planPages.map(page => {
    const view = readingView(source ?? { document_name: input.pdf.fileName }, page);
    return [page, view === "combined" && !layouts.has(page) ? "mixte" : view] as const;
  }));
  const pageScales = new Map(planPages.flatMap((original, index) => {
    if (layouts.has(original) || isSupportingView(views.get(original))) return [];
    const denominator = input.pageScale?.(original) ?? null;
    return denominator === null ? [] : [[index + 1, denominator] as const];
  }));
  const calls = planPosteExchangeCalls({ listRevision: input.listRevision, items: input.items, fragments: chunks,
    ownedPages: ownedChunkPages(chunks), pageScales, viewScales: scales });
  const referenceFiles = planReadingReferenceFiles(input.references);
  const checkpoint = input.checkpoint?.(calls.length);
  let reusedCalls = 0;
  const fragments: PosteFragmentReading[] = [];
  const metrics: LevelCChunkMetric[] = [];
  const tokenUsage: TokenUsage = { inputTokens: 0, reasoningTokens: 0, outputTokens: 0, totalTokens: 0 };
  let costCents = 0;
  let durationMs = 0;
  // The fragment's bytes, made once for the batches that attach it.
  let fragmentBytes = null as { index: number; data: string } | null;

  for (const call of calls) {
    const index = call.ordinal - 1;
    try {
      if (fragmentBytes?.index !== call.fragment.index) {
        fragmentBytes = { index: call.fragment.index,
          data: Buffer.from(await createPdfChunkBytes({ bytes: input.pdf.bytes, chunk: call.fragment })).toString("base64") };
      }
      await input.beforeCall?.();
      const regions = (input.scopedAreas ?? []).flatMap(({ page, mode, outline }) => {
        const pdfPage = planPages.indexOf(page) + 1;
        return pdfPage >= call.fragment.startPage && pdfPage <= call.fragment.endPage
          ? [{ page: pdfPage - call.fragment.startPage + 1, mode, outline }] : [];
      });
      // Only the live outline may evolve between batches. Keep the fixed instructions in the identity.
      const fragmentPages = planPages.slice(call.fragment.startPage - 1, call.fragment.endPage);
      const guides = fragmentPages.flatMap((original, index) => {
        const layout = layouts.get(original);
        return layout ? [{ page: index + 1, layout }] : [];
      });
      const prompt = (input.outlineContext ?
          "Si une réponse incertaine exige un arbitrage, précise le doute et pose la question au chiffreur dans reason_text. Poursuis les autres postes.\n" : "") +
          viewInstructions(fragmentPages.map(page => views.get(page))) +
          (guides.length ? "Repérage des vues complémentaires [gauche, haut, droite, bas] entre 0 et 1 depuis le coin supérieur gauche. "
            + "Pour ces pages, donne un seul relevé distinct consolidé par poste et par page. Justifie les ouvrages distincts. "
            + "Marque les autres représentations du même ouvrage avec counts_as same_object. En cas de doute, réponds uncertain.\n"
            + JSON.stringify(guides) + "\n" : "") +
          getTakeoffItemReadingPrompt({ manifest: call.manifest, preparation: input.preparation, references: input.references,
          regions,
          sourceHint: createChunkPromptSourceHint({ fileName: input.pdf.fileName, chunk: call.fragment, totalChunks: chunks.length }) });
      const identity = [input.model, POSTE_EXCHANGE_PROMPT_VERSION, input.planFileId, source?.content_hash,
        planPages, input.listRevision, input.items.map(item => item.id), prompt, referenceFiles];
      const saved = await checkpoint?.(index, identity);
      const received: string[] = [];
      const schema = posteReadingSchema(call);
      let data: unknown;
      if (saved == null) {
        const outline = await input.outlineContext?.(received) ?? "";
        await input.report?.({ stage: "measuring", part: index + 1, total: calls.length });
        const result = await input.call({
          prompt: outline + prompt,
          schema,
          files: [...referenceFiles, { data: fragmentBytes.data, mimeType: "application/pdf" }],
          timeoutMs: input.config.timeoutMs,
          context: { jobId: input.job.id, tenantId: input.job.tenant_id, level: TAKEOFF_LEVEL_C, promptVersion: POSTE_EXCHANGE_PROMPT_VERSION,
            model: input.model },
        });
        tokenUsage.inputTokens += result.tokenUsage.inputTokens;
        tokenUsage.reasoningTokens += result.tokenUsage.reasoningTokens;
        tokenUsage.outputTokens += result.tokenUsage.outputTokens;
        tokenUsage.totalTokens += result.tokenUsage.totalTokens;
        costCents += result.costCents;
        durationMs += result.durationMs;
        const exceeded = tokenUsage.totalTokens > input.config.maxTotalTokens || costCents > input.config.maxCostCents;
        metrics.push({ ...emptyMetric(index, call.fragment, result.model), input_tokens: result.tokenUsage.inputTokens,
          reasoning_tokens: result.tokenUsage.reasoningTokens, output_tokens: result.tokenUsage.outputTokens,
          token_count: result.tokenUsage.totalTokens, cost_cents: result.costCents, duration_ms: result.durationMs,
          budget_exceeded: exceeded, status: exceeded ? "failed" : "success",
          ...(exceeded ? { error_code: TakeoffErrorCode.TAKEOFF_LEVEL_C_BUDGET_EXCEEDED, error_message: "Le budget Level C configure est depasse." } : {}) });
        if (exceeded) {
          throw new TakeoffError({ status: 422, code: TakeoffErrorCode.TAKEOFF_LEVEL_C_BUDGET_EXCEEDED, retryable: false, jobId: input.job.id,
            level: TAKEOFF_LEVEL_C, message: "Le budget Level C configure est depasse.",
            details: { chunk_id: call.manifest.chunk_id, consumed: { total_tokens: tokenUsage.totalTokens, cost_cents: costCents },
              budget: { max_total_tokens: input.config.maxTotalTokens, max_cost_cents: input.config.maxCostCents } } });
        }
        data = result.data;
      } else {
        data = restoreMeasurement(saved, new Set(), received);
        reusedCalls++;
      }
      // Restored answers must satisfy this exact batch and its page ownership again.
      const output = schema.parse(data);
      const gaps = new Map<string, number[]>();
      validatePosteExchangeOutput(call, output, gaps);
      if (saved == null) await checkpoint?.(index, identity, { measurement: output, included: [], received });
      if (input.preparation?.preparation.conventions.uncertainty_policy === "report_missing") {
        for (const response of output.responses) {
          if (response.reason_code === "ESTIMATE") {
            for (const observation of response.observations) {
              observation.quantity = null;
              observation.unit = null;
            }
          }
        }
      }
      const fragment = remapPosteFragmentReading(call, output, (pdfPage) => planPages[pdfPage - 1]);
      markPosteGaps(call, fragment, gaps, page => planPages[call.fragment.startPage + page - 2]);
      const scoped = new Set(regions.map(({ page }) => planPages[call.fragment.startPage + page - 2]));
      if (fragment.ownedPages.some((page) => scoped.has(page))) {
        // The provider has no per-object geometry to attest its use of the contour. A scoped figure stays a candidate.
        for (const answer of fragment.answers) {
          if (answer.outcome !== "measured" || !answer.observations.some(({ page }) => scoped.has(page))) continue;
          answer.outcome = "uncertain";
          answer.reasonCode = "AMBIGUOUS_INDICATION";
          answer.reasonText = "Vérifiez les observations sur le périmètre dessiné avant de retenir une quantité.";
        }
        fragment.unlistedFindings = fragment.unlistedFindings.filter(({ page }) => !scoped.has(page));
      }
      fragments.push(fragment);
      await input.onFragment?.(fragment, views, received);
    } catch (error) {
      const raised = error instanceof PosteExchangeRefusal ? refusalError(error, input.job.id) : error;
      const normalized = mapToLevelCNormalizedError({ error: raised, jobId: input.job.id, chunkMetrics: metrics });
      const tracked = metrics.find((metric) => metric.index === index);
      if (tracked) {
        Object.assign(tracked, { status: "failed", error_code: normalized.code, error_message: normalized.message });
      } else {
        // A rejected answer still consumed its reported usage.
        const usage = (error as { usage?: Partial<TokenUsage> } | null)?.usage;
        const metricsFromAnswer = rejectedTakeoffAnswerMetrics(normalized.details) ?? {
          input_tokens: usage?.inputTokens ?? 0, reasoning_tokens: usage?.reasoningTokens ?? 0,
          output_tokens: usage?.outputTokens ?? 0, token_count: usage?.totalTokens ?? 0,
        };
        metrics.push({ ...emptyMetric(index, call.fragment, input.model), timed_out: normalized.code === TakeoffErrorCode.TAKEOFF_LEVEL_C_TIMEOUT,
          ...metricsFromAnswer, error_code: normalized.code, error_message: normalized.message });
      }
      (normalized as LevelCProcessingError).levelCChunkMetrics = cloneLevelCChunkMetrics(metrics);
      throw normalized;
    }
  }
  return { fragments, planPages, views, objective: input.preparation?.preparation.objective, calls: calls.length - reusedCalls, ...(reusedCalls && { reusedCalls }), pageCount, chunksCount: chunks.length, tokenUsage, costCents, durationMs, metrics };
}

/** The key of a vector reading: its plan's file, its page and its place among that page's quantities. */
export function posteVectorKey(planFileId: string, page: number, index: number) {
  return `${planFileId}:${page}:${index}`;
}

/**
 * The vector reading of one plan's file as the merge reads it: its network and insulation lengths and its surfaces, each
 * with its key (`posteVectorKey`). Another file's pages are left out, and a page without a reading (whose quantities the
 * vector persistence does not keep either), an air duct's lengths, evidence only (lot 1), and what a card proposes: they
 * measure no poste.
 */
export function posteVectorReadings(outcomes: readonly VectorPageOutcome[], planFileId: string): PosteVectorReading[] {
  return outcomes.filter((outcome) => outcome.record && outcome.document.kind === "plan_file"
    && outcome.document.plan_file_id === planFileId)
    .flatMap((outcome) => outcome.items.flatMap((record, index) => (isAirNetwork(record.geometry.network) || record.geometry.proposed ? [] : [{
      key: posteVectorKey(planFileId, outcome.page, index), page: outcome.page, kind: record.geometry.kind,
      room: record.room?.label ?? null, subNetwork: record.geometry.sub_network ?? null,
      designation: record.item.designation, quantity: record.item.quantity, unit: record.item.unit, confidence: record.item.confidence,
      evidence: record.item.evidence,
    }])));
}

/** The plan's answers, one per item, from its reading and its vector reading; a refusal of the merged plan is the plan's error. */
export function finishPlanReading(reading: PosteUnitReading, items: readonly Poste[], vectors: readonly PosteVectorReading[],
  jobId = ""): PostePlanReading {
  try {
    return mergePosteReadings({ items, planPages: reading.planPages, fragments: reading.fragments, vectorReadings: vectors, views: reading.views, objective: reading.objective });
  } catch (error) {
    if (error instanceof PosteExchangeRefusal) throw refusalError(error, jobId);
    throw error;
  }
}
