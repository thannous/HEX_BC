import { TAKEOFF_NANO_USD_PER_CENT } from "@/lib/takeoff/payment-choice";
import { readTakeoffApiMandate, usesTakeoffApiKey } from "@/lib/takeoff/payment-mandate-server";
import { takeoffExecutionSelectionSchema } from "@/lib/takeoff/preparation";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { boundTakeoffAttemptByRequest, readTakeoffRequestBudget } from "@/lib/takeoff/launch-request-budget";
import type { StructuredCall, StructuredCallOptions, TokenUsage } from "@/lib/ai/structured-call";
import {
  buildPdfChunks,
  createChunkPromptSourceHint,
  createPdfChunkBytes,
  countLocatedUnmeasuredQuantities,
  getPdfPageCount,
  mergeTakeoffChunkExchanges,
  ownedChunkPages,
  remapChunkLocalPagesToAbsolute,
  type TakeoffPdfChunk,
} from "@/lib/takeoff/chunking";
import {
  TakeoffError,
  TakeoffErrorCode,
} from "@/lib/takeoff/errors";
import {
  applyTakeoffUncertaintyPolicy,
  normalizeTakeoffExchange,
  takeoffSourceProvenance,
  type NormalizedTakeoffItemForInsert,
} from "@/lib/takeoff/exchange-normalization";
import { getTakeoffLevelCProcessingConfigForTenant, type TakeoffChunkingConfig } from "@/lib/takeoff/feature-flags";
import type { TakeoffJobProcessingRow } from "@/lib/takeoff/job-lifecycle";
import { outlineChunk } from "./estimate-outline-fragments";
import { outlinePreview } from "./estimate-outline-preview-server";
import { currentOutlinePrompt } from "./estimate-outline-context";
import { classifiedExchange, extractUnmeasured, separateSuggestions, validateSuggestions } from "./estimate-outline-result";
import {
  cloneLevelCChunkMetrics,
  logLevelCChunkMetric,
  mapToLevelCNormalizedError,
  type LevelCChunkMetric,
  type LevelCProcessingError,
} from "@/lib/takeoff/level-c-chunk-metrics";
import { readTakeoffLaunchUnit } from "./launch-request";
import { readingFingerprint, readingJournal, readingPrefix, recoveryRefused, restoreMeasurement } from "./reading-recovery-server";
import { rejectedControl } from "./control-diagnostic";
import { rejectedTakeoffAnswerMetrics } from "@/lib/takeoff/rejected-provider-answer";
import { canReviewUnmeasuredPlanQuantities, isPdfMimeType } from "@/lib/takeoff/pdf-reading-guards";
import { inspectTakeoffPdfBytes } from "@/lib/takeoff/pdf-validation";
import { persistDetectedPlanFilePageCounts } from "@/lib/takeoff/plan-file-page-counts";
import { planReadingReferenceFiles } from "@/lib/takeoff/plan-reading-inputs";
import { TAKEOFF_LEVEL_C, type Supabase } from "@/lib/takeoff/processing-context";
import { fragmentViews, guardDrawingQuantities, hasLocatedDrawingCheck, viewInstructions } from "./drawing-reading";
import { estimatorInstruction, getTakeoffPrompt, itemReadingPreparation } from "@/lib/takeoff/prompts";
import { automaticSourcesCurrent } from "./item-list-seal-server";
import type { ObservedPage } from "./automatic-marks";
import { isSupportingView } from "./drawing-view";
import { automaticChunk } from "./automatic-chunk-server";
import { applyAutomaticControl, controlForm, controlPrompt, discoveryRules } from "./automatic-control";
import type { ReportReadingProgress } from "./reading-progress";
import type { DownloadedTakeoffFile } from "@/lib/takeoff/source-loader";
import type { TakeoffExchange } from "@/lib/takeoff/types";

export type ProcessLevelCMetricsSummary = {
  inputTokens: number;
  reasoningTokens: number;
  outputTokens: number;
  totalTokens: number;
};

type ProcessLevelCAggregate = {
  normalizedExchange: TakeoffExchange;
  itemsForInsert: NormalizedTakeoffItemForInsert[];
  /** Unmeasured quantities the model located on a page of their fragment, with an observation (chunking.ts). */
  locatedUnmeasuredQuantities: number;
  hasDrawingChecks: boolean;
  tokenCount: number;
  tokenUsage: ProcessLevelCMetricsSummary;
  costCents: number;
  durationMs: number;
  tablesCount: number;
  pageCount: number;
  chunksCount: number;
  chunkMetrics: LevelCChunkMetric[];
  providerMeta: Record<string, unknown>;
};

/**
 * The checks of a detailed reading before its first paid call, the same for both measuring orders: a PDF, its page count
 * (a corrupt file named as such), the per-job budget within what its request has left (and what it has left, for the
 * second order, whose attempt spends from its sealed share), the plan set's page limit, and the page counts recorded on
 * the plan files.
 */
export async function prepareLevelCReading(input: {
  supabase: Supabase;
  job: TakeoffJobProcessingRow;
  sourceFile: DownloadedTakeoffFile;
  chunking?: TakeoffChunkingConfig;
}) {
  if (!isPdfMimeType(input.sourceFile.mimeType)) {
    throw new TakeoffError({
      code: TakeoffErrorCode.TAKEOFF_FILE_TYPE_INVALID,
      message: "Le processor Level C requiert un fichier PDF source.",
      retryable: false,
      jobId: input.job.id,
      level: TAKEOFF_LEVEL_C,
      details: {
        file_type: input.sourceFile.mimeType,
        source_file_name: input.sourceFile.fileName,
      },
    });
  }

  let pageCount: number;
  try {
    pageCount = await getPdfPageCount(input.sourceFile.bytes);
  } catch {
    const pdfInspection = await inspectTakeoffPdfBytes(input.sourceFile.bytes);
    throw new TakeoffError({
      code: TakeoffErrorCode.TAKEOFF_PDF_CORRUPTED,
      message: pdfInspection.valid
        ? "Le PDF est invalide ou incomplet. Reexportez-le avant de relancer l'analyse."
        : pdfInspection.message,
      retryable: false,
      jobId: input.job.id,
      level: TAKEOFF_LEVEL_C,
      details: pdfInspection.valid
        ? {
            reason: "invalid_pdf_page_count",
            source_file_name: input.sourceFile.fileName,
          }
        : pdfInspection.details,
    });
  }

  // The per-job budget of the detailed reading, within what the job's launch request has left over its attempts.
  const tenantConfig = await getTakeoffLevelCProcessingConfigForTenant(
    input.job.tenant_id,
    {
      supabase: input.supabase,
    }
  );
  const viaKey = usesTakeoffApiKey(input.job.preparation_snapshot);
  const requestBudget = viaKey ? await readSealedApiBudget(input.job) : await readTakeoffRequestBudget(input.job);
  const currentConfig = { ...tenantConfig, ...input.chunking };
  const config = viaKey && requestBudget
    ? { ...currentConfig, maxTotalTokens: requestBudget.remainingTokens, maxCostCents: requestBudget.remainingCostCents }
    : boundTakeoffAttemptByRequest(currentConfig, requestBudget, input.job.id);

  if (pageCount > config.maxPdfPages) {
    throw new TakeoffError({
      status: 413,
      code: TakeoffErrorCode.TAKEOFF_FILE_TOO_LARGE,
      message: `Le PDF contient ${pageCount} pages et depasse la limite de ${config.maxPdfPages} pages.`,
      retryable: false,
      jobId: input.job.id,
      level: TAKEOFF_LEVEL_C,
      details: {
        page_count: pageCount,
        max_pdf_pages: config.maxPdfPages,
      },
    });
  }

  await persistDetectedPlanFilePageCounts({
    supabase: input.supabase,
    tenantId: input.job.tenant_id,
    sourceFile: input.sourceFile,
    fallbackSourceFilePath: input.job.source_file_path,
    fallbackPageCount: pageCount,
  });
  return { pageCount, config, requestBudget };
}

async function readSealedApiBudget(job: TakeoffJobProcessingRow) {
  const parsed = takeoffExecutionSelectionSchema.parse((job.preparation_snapshot as { execution_selection: unknown }).execution_selection);
  const mandate = await readTakeoffApiMandate(createServiceRoleClient(), {
    tenantId: job.tenant_id, projectId: job.project_id ?? "", userId: job.created_by ?? "",
  }, parsed);
  // A key's only ceiling is its mandate's dollars: no token number bounds its reading, whatever its mandate was sealed with.
  // The exact remaining balance is read before every call. The reader still uses the sealed dollar envelope for its bounds.
  return { remainingTokens: Number.POSITIVE_INFINITY, remainingCostCents: mandate.maxNanoUsd / TAKEOFF_NANO_USD_PER_CENT };
}

export async function processLevelCChunks(input: {
  report?: ReportReadingProgress;
  supabase: Supabase;
  job: TakeoffJobProcessingRow;
  sourceFile: DownloadedTakeoffFile;
  call: StructuredCall;
  schemaVersion: string;
  model: string;
  promptVersion: string;
}): Promise<ProcessLevelCAggregate> {
  const { pageCount, config: levelCProcessingConfig } = await prepareLevelCReading(input);

  const observed: ObservedPage[] = [];
  const snapshot = input.sourceFile.preparationSnapshot;
  const method = snapshot?.preparation.measurement_method;
  const automatic = method?.kind === "automatic";
  // Each automatic page belongs to exactly one primary read and one independent control.
  const overlapPages = automatic ? 0 : levelCProcessingConfig.overlapPages;
  const chunks = buildPdfChunks(pageCount, {
    thresholdPages: levelCProcessingConfig.thresholdPages,
    chunkSizePages: levelCProcessingConfig.chunkSizePages,
    overlapPages,
  });

  const prior = snapshot?.plan_reading_choices?.resumeFrom;
  const unit = readTakeoffLaunchUnit(input.job.preparation_snapshot);
  const resume = prior || (snapshot && input.job.launch_request_id && unit?.key.startsWith("plan:"))
    ? await readingPrefix(input.supabase, input.job, automatic ? "automatic" : "direct", prior) : undefined;
  const journal = snapshot && input.job.launch_request_id
    ? readingJournal(input.supabase, input.job, chunks.length * (automatic ? 2 : 1), resume) : null;
  let reusedCalls = 0;
  const preview = outlinePreview(input.supabase, input.job);
  const owned = ownedChunkPages(chunks);
  const chunkExchanges: Array<{
    chunk: TakeoffPdfChunk;
    exchange: TakeoffExchange;
  }> = [];
  const chunkMetrics: LevelCChunkMetric[] = [];
  const tokenUsage: ProcessLevelCMetricsSummary = {
    inputTokens: 0,
    reasoningTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
  let costCents = 0;
  let durationMs = 0;
  let locatedUnmeasuredQuantities = 0;
  let hasDrawingChecks = false;
  const interrupted = Symbol("interruptedControl");

  for (const chunk of chunks) {
    let metricIndex = automatic ? chunk.index * 2 : chunk.index;
    let checking: TakeoffExchange | undefined;
    try {
      const initialViews = fragmentViews(input.sourceFile, chunk);
      const scope = automatic ? await automaticChunk(input.sourceFile, chunk, initialViews) : null;
      const views = scope?.views ?? initialViews;
      const scopeInstructions = viewInstructions(views) + (scope?.instructions ?? "");
      const chunkPrompt = scopeInstructions + (automatic ? discoveryRules : "") + getTakeoffPrompt(TAKEOFF_LEVEL_C, {
        preparation: input.sourceFile.preparationSnapshot,
        references: input.sourceFile.readingReferences,
        fileType: input.sourceFile.mimeType,
        schemaVersion: input.schemaVersion,
        sourceHint: createChunkPromptSourceHint({
          fileName: input.sourceFile.fileName,
          chunk,
          totalChunks: chunks.length,
        }),
      });

      const chunkBytes = scope?.bytes ?? await createPdfChunkBytes({ bytes: input.sourceFile.bytes, chunk });
      const files = [...planReadingReferenceFiles(input.sourceFile.readingReferences),
        { data: Buffer.from(chunkBytes).toString("base64"), mimeType: "application/pdf" }];

      // Both calls use the sealed provider, the job lease, and the same cumulative budget.
      let fingerprint = "";
      const included = new Set<string>();
      const received: string[] = [];
      let classification = "";
      const read = async <T>(stage: "measuring" | "checking", prompt: string, schema: StructuredCallOptions<T>["schema"]) => {
        if (automatic && input.job.launch_request_id && (!input.job.project_id ||
          !await automaticSourcesCurrent(input.supabase, { tenantId: input.job.tenant_id, projectId: input.job.project_id }, method.list_revision))) {
          throw new TakeoffError({ code: TakeoffErrorCode.TAKEOFF_PREPARATION_SOURCE_CHANGED, retryable: false, jobId: input.job.id,
            message: "La DPGF ou la liste de postes a changé. Vérifiez la méthode avant de relancer le métré." });
        }
        if (journal && snapshot) {
          fingerprint = readingFingerprint([input.model, input.promptVersion, input.schemaVersion,
            snapshot.preparation_revision, method, chunk, stage === "measuring" ? prompt.slice(classification.length) : prompt, files.slice(0, -1),
            snapshot.preparation.sources.filter(source => source.active && source.kind === "plan")
              .map(source => [source.document_id, source.content_hash, source.pages]),
            input.sourceFile.sourcePageNumbersByPage, fingerprint]);
          const restored = await journal(metricIndex, fingerprint);
          if (restored !== null) {
            // Replaying a measurement must not acknowledge new instructions or overwrite their classification.
            const saved = stage === "measuring" ? restoreMeasurement(restored, included, received) : restored;
            const parsed = schema.safeParse(saved);
            if (!parsed.success) throw recoveryRefused();
            reusedCalls++;
            return parsed.data;
          }
        }
        await input.report?.({ stage, part: chunk.index + 1, total: chunks.length });
        const result = await input.call<T>({
          prompt, schema, files, timeoutMs: levelCProcessingConfig.timeoutMs,
          context: { jobId: input.job.id, tenantId: input.job.tenant_id, level: TAKEOFF_LEVEL_C,
            promptVersion: input.promptVersion, model: input.model },
        });
        const chunkTokenUsage: TokenUsage = result.tokenUsage;
        tokenUsage.inputTokens += chunkTokenUsage.inputTokens;
        tokenUsage.reasoningTokens += chunkTokenUsage.reasoningTokens;
        tokenUsage.outputTokens += chunkTokenUsage.outputTokens;
        tokenUsage.totalTokens += chunkTokenUsage.totalTokens;

        costCents += result.costCents;
        durationMs += result.durationMs;

        const tokenBudgetExceeded = tokenUsage.totalTokens > levelCProcessingConfig.maxTotalTokens;
        const costBudgetExceeded = costCents > levelCProcessingConfig.maxCostCents;
        const isBudgetExceeded = tokenBudgetExceeded || costBudgetExceeded;

        const metric: LevelCChunkMetric = {
          provider: "chatgpt",
          index: metricIndex,
          start: chunk.startPage,
          end: chunk.endPage,
          input_tokens: chunkTokenUsage.inputTokens,
          reasoning_tokens: chunkTokenUsage.reasoningTokens,
          output_tokens: chunkTokenUsage.outputTokens,
          token_count: chunkTokenUsage.totalTokens,
          cost_cents: result.costCents,
          duration_ms: result.durationMs,
          model: result.model,
          timed_out: false,
          budget_exceeded: isBudgetExceeded,
          status: isBudgetExceeded ? "failed" : "success",
          error_code: isBudgetExceeded
            ? TakeoffErrorCode.TAKEOFF_LEVEL_C_BUDGET_EXCEEDED
            : undefined,
          error_message: isBudgetExceeded
            ? "Le budget Level C configure est depasse."
            : undefined,
        };
        chunkMetrics.push(metric);
        logLevelCChunkMetric({
          job: input.job,
          metric,
        });

        if (isBudgetExceeded) {
          throw new TakeoffError({
            code: TakeoffErrorCode.TAKEOFF_LEVEL_C_BUDGET_EXCEEDED,
            status: 422,
            message: "Le budget Level C configure est depasse.",
            retryable: false,
            jobId: input.job.id,
            level: TAKEOFF_LEVEL_C,
            details: {
              chunk_index: metricIndex,
              chunk_start_page: chunk.startPage,
              chunk_end_page: chunk.endPage,
              consumed: {
                input_tokens: tokenUsage.inputTokens,
                reasoning_tokens: tokenUsage.reasoningTokens,
                output_tokens: tokenUsage.outputTokens,
                total_tokens: tokenUsage.totalTokens,
                cost_cents: costCents,
              },
              budget: {
                max_total_tokens: levelCProcessingConfig.maxTotalTokens,
                max_cost_cents: levelCProcessingConfig.maxCostCents,
              },
              exceeded: {
                total_tokens: tokenBudgetExceeded,
                cost_cents: costBudgetExceeded,
              },
            },
          });
        }
        return schema.parse(result.data);
      };

      const sources = input.sourceFile.sourceDocumentsByPage?.slice(chunk.startPage - 1, chunk.endPage)
        ?? [input.sourceFile.sourceDocument];
      classification = await currentOutlinePrompt(input.supabase, input.job, false, included, received,
        sources.map(doc => doc?.kind === "plan_file" ? doc.plan_file_id : null));
      const ask = "Si le chiffreur doit trancher, pose une seule question précise par décision. Sur un ouvrage mesuré, utilise outline_question et outline_zone. Sans quantité certaine ou si l’ouvrage est exclu, renseigne outline_questions avec ouvrage, page locale, zone, question, même category que les ouvrages de sa famille et identifiant de rubrique connu ou null. N’invente pas de quantité. Ne répète pas ces questions dans warnings. Sinon, laisse les champs à null. Poursuis les autres ouvrages.\n";
      const raw = await read<TakeoffExchange>("measuring", classification + ask + chunkPrompt, classifiedExchange);
      const original = journal ? { measurement: structuredClone(raw), included: [...included], received } : null;
      const explicit = extractUnmeasured(raw, included);
      validateSuggestions(raw, included);
      if (automatic && (raw.metadata.level !== "C" || raw.items.some(item => !item.source_page || item.source_page > views.length))) {
        throw new Error("Source du métré automatique non vérifiable. Reprenez la lecture.");
      }
      const guarded = guardDrawingQuantities(raw, views);
      let parsedExchange = applyTakeoffUncertaintyPolicy(guarded, input.sourceFile.preparationSnapshot);
      if (journal) await journal(metricIndex, fingerprint, original);
      const part = String(chunk.index);
      const observations = (control?: Parameters<typeof outlineChunk>[6]) =>
        outlineChunk(input.job.id, input.sourceFile, chunk, owned[chunk.index], parsedExchange, automatic, control, { explicit, raw });
      await preview(part, observations, received, metricIndex + 1 < (resume?.calls ?? 0));
      if (scope && snapshot) {
        metricIndex += 1;
        const context = [scopeInstructions, JSON.stringify(itemReadingPreparation(snapshot)),
          ...estimatorInstruction(snapshot)].join("\n");
        checking = parsedExchange;
        const form = controlForm(parsedExchange, views.length, views);
        const answer = await read("checking", controlPrompt(context, parsedExchange), form.partialSchema);
        const check = form.decode(answer);
        parsedExchange = applyAutomaticControl(parsedExchange, check, views.length);
        // Follow the exact candidate through page remapping and duplicate selection.
        // A private symbol cannot come from the provider or enter a JSON checkpoint.
        for (const { id, quantity, evidence } of check.readings) {
          if (quantity !== null) continue;
          Object.assign(parsedExchange.items[id - 1], { [interrupted]: evidence });
        }
        if (journal) await journal(metricIndex, fingerprint, answer);
        await preview(part, () => observations(check), received, metricIndex + 1 < (resume?.calls ?? 0));
        for (const { page, marks } of check.pages) {
          const original = input.sourceFile.sourcePageNumbersByPage![chunk.startPage + page - 2];
          const reference = isSupportingView(views[page - 1]);
          observed.push({ page: original, reference, marks });
          // A located reference may only provide printed marks, with no discrepancy and no billable item.
          hasDrawingChecks ||= reference && marks.length > 0;
        }
      }
      const drawingCheck = hasLocatedDrawingCheck(parsedExchange, views, chunk);
      hasDrawingChecks ||= drawingCheck;
      locatedUnmeasuredQuantities += countLocatedUnmeasuredQuantities({ chunk, exchange: parsedExchange });
      chunkExchanges.push({
        chunk,
        exchange: remapChunkLocalPagesToAbsolute({
          chunk,
          exchange: parsedExchange,
          source: automatic || drawingCheck || guarded.items.length < raw.items.length || canReviewUnmeasuredPlanQuantities(input.sourceFile) ? input.sourceFile : undefined,
        }),
      });
    } catch (error) {
      let normalized = mapToLevelCNormalizedError({
        error,
        jobId: input.job.id,
        chunkMetrics,
      });

      // Providers can reject a malformed answer before the local schema parser runs.
      // Keep error details for accounting. Never turn a network, lease or budget failure into a control error.
      if (automatic && metricIndex % 2 === 1 && normalized.code === TakeoffErrorCode.TAKEOFF_LEVEL_C_INVALID_SCHEMA) {
        normalized = rejectedControl(normalized, error, checking, chunk.index + 1, chunk.startPage, input.sourceFile.sourcePageNumbersByPage);
      }
      const tracked = chunkMetrics.find((metric) => metric.index === metricIndex);
      if (tracked && tracked.status === "success") {
        tracked.status = "failed";
        tracked.error_code = normalized.code;
        tracked.error_message = normalized.message;
      }
      if (!tracked) {
        const fallbackMetric: LevelCChunkMetric = {
          provider: "chatgpt",
          index: metricIndex,
          start: chunk.startPage,
          end: chunk.endPage,
          input_tokens: 0,
          reasoning_tokens: 0,
          output_tokens: 0,
          token_count: 0,
          cost_cents: 0,
          duration_ms: 0,
          ...rejectedTakeoffAnswerMetrics(normalized.details),
          model: input.model,
          timed_out: normalized.code === TakeoffErrorCode.TAKEOFF_LEVEL_C_TIMEOUT,
          budget_exceeded:
            normalized.code === TakeoffErrorCode.TAKEOFF_LEVEL_C_BUDGET_EXCEEDED,
          status: "failed",
          error_code: normalized.code,
          error_message: normalized.message,
        };
        chunkMetrics.push(fallbackMetric);
        logLevelCChunkMetric({
          job: input.job,
          metric: fallbackMetric,
        });
      }

      (normalized as LevelCProcessingError).levelCChunkMetrics = cloneLevelCChunkMetrics(
        chunkMetrics
      );
      throw normalized;
    }
  }

  const merged = mergeTakeoffChunkExchanges(chunkExchanges);
  const suggestions = separateSuggestions(merged.exchange);
  const normalized = normalizeTakeoffExchange({
    exchange: merged.exchange,
    ...takeoffSourceProvenance(input.job, input.sourceFile),
    parseWarnings: [],
  });
  const tablesCount = normalized.exchange.tables?.length ?? 0;
  normalized.itemsForInsert.forEach((item, index) => {
    if (suggestions[index] !== undefined) item.metadata.outline_section = suggestions[index];
    const candidate = merged.exchange.items[index];
    if (interrupted in candidate) item.metadata.interrupted_control = candidate[interrupted];
  });

  return {
    normalizedExchange: normalized.exchange,
    itemsForInsert: normalized.itemsForInsert,
    locatedUnmeasuredQuantities,
    hasDrawingChecks,
    tokenCount: tokenUsage.totalTokens,
    tokenUsage,
    costCents,
    durationMs,
    tablesCount,
    pageCount,
    chunksCount: chunks.length,
    chunkMetrics,
    providerMeta: {
      file_type: input.sourceFile.mimeType,
      source_file_name: input.sourceFile.fileName,
      ...(reusedCalls > 0 && { reused_calls: reusedCalls, resumed_job_id: resume?.jobId ?? input.job.id }),
      ...(automatic && { measurement_method: "automatic", independent_controls: chunks.length, automatic_marks: observed }),
      processing_mode: chunks.length > 1 ? "pdf_vision_chunked" : "pdf_vision",
      page_count: pageCount,
      chunks_count: chunks.length,
      deduplicated_items: merged.deduplicatedItems,
      duplicate_items: merged.duplicateItems,
      chunking_config: {
        threshold_pages: levelCProcessingConfig.thresholdPages,
        chunk_size_pages: levelCProcessingConfig.chunkSizePages,
        chunk_overlap_pages: overlapPages,
        max_pdf_pages: levelCProcessingConfig.maxPdfPages,
      },
      runtime_config: {
        timeout_ms: levelCProcessingConfig.timeoutMs,
        max_total_tokens: levelCProcessingConfig.maxTotalTokens,
        max_cost_cents: levelCProcessingConfig.maxCostCents,
      },
      token_usage: {
        input_tokens: tokenUsage.inputTokens,
        reasoning_tokens: tokenUsage.reasoningTokens,
        output_tokens: tokenUsage.outputTokens,
        total_tokens: tokenUsage.totalTokens,
      },
      chunks: chunkMetrics,
    },
  };
}
