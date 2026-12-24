import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { readingReporter } from "./report-reading-progress";
import { assertLocalTakeoffExecutionHost, resolveLocalTakeoffProvider, type LocalTakeoffProvider } from "@/lib/ai/chatgpt-takeoff";
import type { StructuredCall, StructuredCallOptions } from "@/lib/ai/structured-call";
import {
  TakeoffError,
  TakeoffErrorCode,
} from "@/lib/takeoff/errors";
import {
  runWithTakeoffLeaseRenewal,
  type TakeoffJobProcessingRow,
  type TakeoffLeaseRenewal,
} from "@/lib/takeoff/job-lifecycle";
import { readTakeoffLaunchUnit } from "@/lib/takeoff/launch-request";
import {
  buildLevelCRunMetricRows,
  cloneLevelCChunkMetrics,
  extractLevelCChunkMetricsFromError,
  type LevelCChunkMetric,
} from "@/lib/takeoff/level-c-chunk-metrics";
import { processLevelCChunks, type ProcessLevelCMetricsSummary } from "@/lib/takeoff/level-c-reading";
import { POSTE_EXCHANGE_PROMPT_VERSION } from "@/lib/takeoff/poste-exchange";
import { scopeForSelectedPlans } from "@/lib/takeoff/preparation";
import {
  processItemListLevelC, readTakeoffItemListOrder, type TakeoffItemListOrder,
} from "@/lib/takeoff/poste-reading-job-server";
import { assertPdfResultIsInterpretable } from "@/lib/takeoff/pdf-reading-guards";
import { logCompletedAuditEvent, logFailedAuditEvent, logProcessingAuditEvent } from "@/lib/takeoff/processing-audit";
import { TAKEOFF_LEVEL_C, type Supabase } from "@/lib/takeoff/processing-context";
import {
  buildFailureDiagnostic,
  getTakeoffJobForProcessing,
  isCanceledDuringProcessingConflict,
  mapProcessingError,
  markJobAsProcessing,
  recordLocalTakeoffFailure,
  releaseTakeoffHostSlot,
  type TakeoffClaimObservation,
} from "@/lib/takeoff/processing-job-state";
import { getTakeoffPromptVersion } from "@/lib/takeoff/prompts";
import { finalizeTakeoffResult } from "@/lib/takeoff/result-finalization";
import { loadTakeoffSource } from "@/lib/takeoff/source-loader";
import { resolveTakeoffExecutionProvider } from "@/lib/takeoff/execution-scope-server";
import {
  isTakeoffVectorReadingEnabled, readTakeoffVectorPages, takeoffVectorLocalGroupsHook, type ObserveDrawing,
} from "@/lib/takeoff/vectors/worker-server";
import { keptCardsOfJob } from "@/lib/takeoff/sheet-look/kept-cards-server";
import { keptPensOfJob } from "@/lib/takeoff/vectors/user-correspondence-plan-server";
import { toNonEmptyString } from "@/lib/value-guards";

// The claim needs a model; when the creator's plan cannot be read, only the provider is known.
const UNRESOLVED_LOCAL_MODEL = "chatgpt";

type ProcessLevelContext = {
  supabase: Supabase;
  tenantId: string | null;
  userId: string | null;
};

export type ProcessLevelCOptions = {
  supabase?: Supabase;
  tenantId?: string;
  userId?: string;
  now?: () => Date;
  /** Resolves the job's local provider; the owned-worker journeys pass a controlled one. */
  resolveProvider?: typeof resolveLocalTakeoffProvider;
  assertTenantActive?: (tenantId: string) => Promise<void>;
  renewLease?: TakeoffLeaseRenewal;
  /** The status and attempt the caller decided on; the claim refuses any other (defaults to the processor's read). */
  claimObservation?: TakeoffClaimObservation;
};

export type ProcessLevelCResult = {
  jobId: string;
  resultId: string;
  status: "completed";
  itemsCount: number;
  warningsCount: number;
  tokenCount: number;
  costCents: number;
  durationMs: number;
  tablesCount: number;
  chunksCount: number;
  pageCount: number;
  metricsSummary?: ProcessLevelCMetricsSummary;
};

async function resolveContext(
  options: ProcessLevelCOptions
): Promise<ProcessLevelContext> {
  if (options.supabase) {
    return {
      supabase: options.supabase,
      tenantId: options.tenantId ?? null,
      userId: options.userId ?? null,
    };
  }

  const authenticatedContext = await getAuthenticatedContext();
  return {
    supabase: authenticatedContext.supabase,
    tenantId: options.tenantId ?? authenticatedContext.tenantId,
    userId: options.userId ?? authenticatedContext.userId,
  };
}

/**
 * One attempt of a detailed takeoff, the only level still read. A stored job of a former level is refused before its
 * claim: the worker closes it (async-worker.ts).
 */
export async function processLevelC(
  jobId: string,
  options: ProcessLevelCOptions = {}
): Promise<ProcessLevelCResult> {
  const normalizedJobId = jobId.trim();
  if (normalizedJobId.length === 0) {
    throw new TakeoffError({
      code: TakeoffErrorCode.BAD_REQUEST,
      message: "jobId est requis.",
      retryable: false,
      level: TAKEOFF_LEVEL_C,
    });
  }

  const context = await resolveContext(options);
  const resolveProvider = options.resolveProvider ?? resolveLocalTakeoffProvider;
  const now = options.now ?? (() => new Date());
  let promptVersion: string = getTakeoffPromptVersion();
  const processingStartedAt = now();
  let model = UNRESOLVED_LOCAL_MODEL;

  let job: TakeoffJobProcessingRow | null = null;
  let enteredProcessing = false;
  // The Mac's slot this attempt may hold (its claim's lease), given back however the attempt ends.
  let heldSlot: { hostId: string; leaseToken: string } | null = null;
  let levelCChunkMetrics: LevelCChunkMetric[] = [];
  let levelCSourceFileName: string | null = null;

  const assertProviderTenantActive = async () => {
    if (!job) {
      throw new TakeoffError({
        code: TakeoffErrorCode.INTERNAL_ERROR,
        message: "Le job takeoff n'est pas chargé avant l'appel fournisseur.",
        retryable: true,
        jobId: normalizedJobId,
        level: TAKEOFF_LEVEL_C,
      });
    }

    await options.assertTenantActive?.(job.tenant_id);
  };

  const renewProcessingLease = async () => {
    if (!options.renewLease) return;
    if (!job?.processing_lease_token) throw new TakeoffError({ code: TakeoffErrorCode.CONFLICT, message: "Le lease takeoff n'est plus disponible.", retryable: false, jobId: normalizedJobId, level: TAKEOFF_LEVEL_C });
    await options.renewLease({ jobId: job.id, tenantId: job.tenant_id, leaseToken: job.processing_lease_token });
  };

  try {
    job = await getTakeoffJobForProcessing({
      supabase: context.supabase,
      jobId: normalizedJobId,
      tenantId: context.tenantId,
    });

    if (job.level !== TAKEOFF_LEVEL_C) {
      throw new TakeoffError({
        code: TakeoffErrorCode.TAKEOFF_LEVEL_UNSUPPORTED,
        message: "Le processor Level C ne peut traiter que les jobs de niveau C.",
        retryable: false,
        jobId: normalizedJobId,
        level: TAKEOFF_LEVEL_C,
      });
    }

    const hostId = await assertLocalTakeoffExecutionHost(job);
    let resolved: { provider: LocalTakeoffProvider } | { error: unknown };
    // Resolved before the claim (its model is recorded by it); each paid call reads the lease the claim then took.
    try { resolved = { provider: await resolveTakeoffExecutionProvider(context.supabase, job, resolveProvider,
      () => job?.processing_lease_token ?? null) }; }
    catch (error) { resolved = { error }; }
    if ("provider" in resolved) model = resolved.provider.model;
    // Lot 4: the measuring order before the claim (no read for a job without a request), so that the claim records the
    // prompt the job reads with; a failed read ends the job once claimed, as a provider that cannot be resolved does.
    let itemList: { order: TakeoffItemListOrder | null } | { error: unknown };
    try { itemList = { order: await readTakeoffItemListOrder(context.supabase, job) }; } catch (error) { itemList = { error }; }
    if ("order" in itemList && itemList.order) promptVersion = POSTE_EXCHANGE_PROMPT_VERSION;

    job = await markJobAsProcessing({
      supabase: context.supabase,
      job,
      hostId,
      startedAtIso: processingStartedAt.toISOString(),
      model,
      promptVersion,
      observed: options.claimObservation ?? { status: job.status, retryCount: job.retry_count },
    });
    enteredProcessing = true;
    if (job.processing_lease_token) heldSlot = { hostId, leaseToken: job.processing_lease_token };
    // Even preflight failures must become visible, terminal job failures.
    if ("error" in resolved) throw resolved.error;
    if ("error" in itemList) throw itemList.error;
    const localProvider = resolved.provider;
    const apiVectorCall = localProvider.callApiVectorGroup;
    const call: StructuredCall = async <T>(providerOptions: StructuredCallOptions<T>) => {
      await assertProviderTenantActive();
      return runWithTakeoffLeaseRenewal(renewProcessingLease, () => localProvider.call<T>(providerOptions));
    };

    const actorUserId = context.userId ?? job.created_by;
    await logProcessingAuditEvent({
      supabase: context.supabase,
      userId: actorUserId,
      job,
    });

    const report = readingReporter(context.supabase, job);
    await report({ stage: "preparing" });
    const sourceFile = await loadTakeoffSource({ supabase: context.supabase, job });
    levelCSourceFileName = sourceFile.fileName;
    const preparation = sourceFile.preparationSnapshot?.preparation;
    const automatic = preparation?.measurement_method?.kind === "automatic";
    if (automatic && itemList.order) {
      throw new TakeoffError({ status: 422, code: TakeoffErrorCode.TAKEOFF_LEVEL_UNSUPPORTED, retryable: false, jobId: job.id,
        message: "La méthode confirmée requiert une lecture automatique détaillée. Vérifiez la préparation." });
    }
    if (preparation && scopeForSelectedPlans(preparation.scope, preparation.sources).plan_areas?.length
        && !itemList.order && !automatic) {
      throw new TakeoffError({ status: 422, code: TakeoffErrorCode.TAKEOFF_LEVEL_UNSUPPORTED, retryable: false, jobId: job.id,
        message: "Les contours confirmés requièrent un métré détaillé automatique, par liste ou à la main." });
    }
    const schemaVersion = toNonEmptyString(job.schema_version) ?? "v1";

    // TI-662: vector reading of the original pages accompanies level C by default. Groups are classified
    // with MERGEONE_TAKEOFF_VECTOR_GROUPS_AI=1 by the creator's plan (TI-704 option B); each call checked like a provider
    // call (active tenant, lease).
    // A plan's unit reads its share of the dossier's vector pages; any other job, the pages of a grouped analysis.
    const claimed = job;
    const unit = readTakeoffLaunchUnit(claimed.preparation_snapshot);
    const readVectors = async (paidClassifier?: boolean, onDrawing?: ObserveDrawing) => isTakeoffVectorReadingEnabled()
      ? await readTakeoffVectorPages(sourceFile, {
        onPage: renewProcessingLease, onDrawing, context: { jobId: claimed.id, tenantId: claimed.tenant_id },
        ...(unit ? { maxPages: unit.vectorPages } : {}),
        // The pens members said of these plan files' pages (« cette couleur est l’EF ») read again in this reading.
        ...await keptPensOfJob(context.supabase, claimed, sourceFile),
        // What the cards asked before the launch propose for the pens left open: none while the company's switch is off.
        ...await keptCardsOfJob(context.supabase, claimed, sourceFile),
        decisions: takeoffVectorLocalGroupsHook({ paidClassifier, jobId: claimed.id, tenantId: claimed.tenant_id, userId: claimed.created_by ?? null,
          provider: apiVectorCall ? { ...localProvider,
            callApiVectorGroup: async (options) => runWithTakeoffLeaseRenewal(renewProcessingLease,
              () => apiVectorCall(options)) } : localProvider, beforeCall: async () => {
            await assertProviderTenantActive();
            await renewProcessingLease();
          } }),
      })
      : [];
    // Lot 4: a plan read against its request's sealed list ends with the publication of its answers (awaited here, so
    // that its failure is recorded below under the lease).
    if (itemList.order) {
      return await processItemListLevelC({ supabase: context.supabase, job, sourceFile, call, model, order: itemList.order,
        userId: actorUserId, processingStartedAt, now, renewLease: renewProcessingLease, readVectors, report });
    }
    const levelCResult = await processLevelCChunks({
      report,
      supabase: context.supabase,
      job,
      sourceFile,
      call,
      schemaVersion,
      model,
      promptVersion,
    });
    levelCChunkMetrics = cloneLevelCChunkMetrics(levelCResult.chunkMetrics);

    assertPdfResultIsInterpretable({
      job,
      sourceFile,
      tablesCount: levelCResult.tablesCount,
      itemsCount: levelCResult.itemsForInsert.length,
      hasUnmeasuredQuantities: levelCResult.locatedUnmeasuredQuantities > 0,
      hasDrawingChecks: levelCResult.hasDrawingChecks,
      providerMeta: levelCResult.providerMeta,
    });

    await report({ stage: "consolidating" });
    const vectorOutcomes = await readVectors();
    await renewProcessingLease();
    const completedAt = now();
    const totalDurationMs = Math.max(
      levelCResult.durationMs,
      completedAt.getTime() - processingStartedAt.getTime()
    );

    const persisted = await finalizeTakeoffResult({
      supabase: context.supabase,
      job,
      exchange: levelCResult.normalizedExchange,
      itemsForInsert: levelCResult.itemsForInsert,
      vector: vectorOutcomes,
      tokenCount: levelCResult.tokenCount,
      costCents: levelCResult.costCents,
      durationMs: levelCResult.durationMs,
      completedAt,
      totalDurationMs,
      model,
      promptVersion,
      runMetrics: buildLevelCRunMetricRows({
        job, metrics: levelCResult.chunkMetrics, hint: { sourceFileName: sourceFile.fileName },
        supabase: context.supabase,
      }),
      providerMeta: {
        ...levelCResult.providerMeta,
        provider: "chatgpt",
        model,
        prompt_version: promptVersion,
        tables_count: levelCResult.tablesCount,
      },
    });

    await logCompletedAuditEvent({
      supabase: context.supabase,
      userId: actorUserId,
      job,
      resultId: persisted.resultId,
      itemsCount: persisted.itemsCount,
      warningsCount: persisted.warningsCount,
      durationMs: totalDurationMs,
    });

    return {
      jobId: job.id,
      resultId: persisted.resultId,
      status: "completed",
      itemsCount: persisted.itemsCount,
      warningsCount: persisted.warningsCount,
      tokenCount: levelCResult.tokenCount,
      costCents: levelCResult.costCents,
      durationMs: totalDurationMs,
      tablesCount: levelCResult.tablesCount,
      chunksCount: levelCResult.chunksCount,
      pageCount: levelCResult.pageCount,
      metricsSummary: levelCResult.tokenUsage,
    };
  } catch (error) {
    const levelCChunkMetricsFromError = extractLevelCChunkMetricsFromError(error);
    const chunkMetricsToPersist =
      levelCChunkMetricsFromError.length > 0
        ? levelCChunkMetricsFromError
        : cloneLevelCChunkMetrics(levelCChunkMetrics);

    const mappedError = mapProcessingError(error, {
      jobId: normalizedJobId,
      claimedJob: enteredProcessing ? job : null,
    });

    if (enteredProcessing && job && !isCanceledDuringProcessingConflict(mappedError) && mappedError.code !== TakeoffErrorCode.CONFLICT) {
      const completedAt = now();
      const durationMs = Math.max(0, completedAt.getTime() - processingStartedAt.getTime());

      await renewProcessingLease();
      const retainMetrics = chunkMetricsToPersist.length > 0;
      const recorded = await recordLocalTakeoffFailure({
        supabase: context.supabase,
        job,
        completedAtIso: completedAt.toISOString(),
        durationMs,
        error: mappedError,
        diagnostic: buildFailureDiagnostic({ error: mappedError, durationMs, model, promptVersion, retainMetrics }),
        runMetrics: retainMetrics
          ? buildLevelCRunMetricRows({
              supabase: context.supabase,
              job,
              metrics: chunkMetricsToPersist,
              hint: {
                sourceFileName:
                  levelCSourceFileName ??
                  toNonEmptyString(job.source_file_name) ??
                  "unknown",
                errorDetails: mappedError.details,
              },
            })
          : [],
      });

      await logFailedAuditEvent({
        supabase: context.supabase,
        userId: context.userId ?? job.created_by,
        job,
        error: recorded,
      });
    }

    throw mappedError;
  } finally {
    if (heldSlot) await releaseTakeoffHostSlot(context.supabase, heldSlot);
  }
}
