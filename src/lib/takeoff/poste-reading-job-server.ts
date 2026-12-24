import { scaleBook } from "./sheet-zones";
import "server-only";
import { outlineFragment } from "./estimate-outline-fragments";
import { outlinePreview } from "./estimate-outline-preview-server";
import { currentOutlinePrompt } from "./estimate-outline-context";

import {
  blockTargetsOf, collectLabelText, LABEL_LOCATE_JOB_BUDGET_MS, labelAnswersOf, labelLocateTrace, locateLabelGeneration, withLabelMarks,
} from "./count-mark-labels-server";
import {
  blockReadingWarning, countMarkExecution, prepareCountMarkReading, produceCountMarkGeneration,
} from "./count-mark-worker-server";
import type { StructuredCall } from "@/lib/ai/structured-call";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { readSealedItemListItems } from "@/lib/takeoff/item-list-server";
import type { ReadingRecovery } from "./reading-recovery";
import type { TakeoffJobProcessingRow } from "@/lib/takeoff/job-lifecycle";
import type { TakeoffChunkingRuntimeConfig } from "@/lib/takeoff/chunking";
import { TAKEOFF_PAID_CALL_ESTIMATE_TOKENS } from "@/lib/takeoff/launch-call-ledger";
import { sayTakeoffReason } from "@/lib/takeoff/launch-reason-copy";
import { describeTakeoffLaunchReason, readTakeoffLaunchUnit, type AnyTakeoffLaunchManifest } from "@/lib/takeoff/launch-request";
import { usesTakeoffApiKey } from "@/lib/takeoff/payment-mandate-server";
import { areasForPlan } from "@/lib/takeoff/plan-areas";
import { planPosteBatches } from "@/lib/takeoff/poste-exchange";
import { boundPosteReadingRequest, describePosteReadingBounds, posteReadingBoundsOfManifest, postesAskedBy } from "@/lib/takeoff/poste-reading-bounds";
import { readingPrefix, recoveryRefused, readingFingerprint, readingJournal } from "./reading-recovery-server";
import { buildLevelCRunMetricRows } from "@/lib/takeoff/level-c-chunk-metrics";
import { prepareLevelCReading, type ProcessLevelCMetricsSummary } from "@/lib/takeoff/level-c-reading";
import type { Poste } from "@/lib/takeoff/poste-list";
import { buildTakeoffItemAnswersPublication, publishTakeoffItemAnswers } from "@/lib/takeoff/poste-publication-server";
import { finishPlanReading, planPagesOf, posteVectorReadings, readPlanAgainstItemList } from "@/lib/takeoff/poste-reading";
import { logCompletedAuditEvent } from "@/lib/takeoff/processing-audit";
import { TAKEOFF_LEVEL_C, type Supabase } from "@/lib/takeoff/processing-context";
import { refreshTakeoffRulesAfterResult } from "@/lib/takeoff/result-finalization";
import type { DownloadedTakeoffFile, TakeoffSourceDocumentRef } from "@/lib/takeoff/source-loader";
import { saveQuestionSheets } from "@/lib/takeoff/vectors/question-sheets-server";
import { storableVectorOutcomes, vectorPageWarnings } from "@/lib/takeoff/vectors/worker-persistence-server";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import { preparationPageScale, takeoffVectorGroupCallsBound, type ObserveDrawing, type VectorPageOutcome } from "@/lib/takeoff/vectors/worker-server";

/**
 * The worker's side of the second measuring order (lot 4): a job of one analysis per plan whose request sealed the
 * affaire's list of items reads its plan against that list (`poste-reading.ts`), with the vector reading of the plan's own
 * pages, then publishes one answer per item and its end in one command under its lease (`poste-publication-server.ts`).
 * A job of the free extraction reads as before: the processor asks `readTakeoffItemListOrder` first.
 */

/**
 * The list of items a job's request sealed (lot 4, the second measuring order): read by the worker, never by the model;
 * with the request's sealed manifest, whose every unit its re-check before a paid call plans again.
 */
export type TakeoffItemListOrder = { requestId: string; revisionId: string; revision: number; itemCount: number; contentSha256: string;
  manifest: AnyTakeoffLaunchManifest;
  /** The items a new measure of a selection asks (its order's asked_item_ids), else null: every item of the revision. */
  askedItemIds: string[] | null };

const failure = (jobId: string, message: string, retryable = false) =>
  new TakeoffError({ code: TakeoffErrorCode.INTERNAL_ERROR, retryable, jobId, level: TAKEOFF_LEVEL_C, message });

/**
 * The measuring order of a job's request: none for a job without a request or one of the free extraction (nothing is
 * read for a job without a request). The list sealed is checked against the one the database recorded at the admission.
 */
export async function readTakeoffItemListOrder(supabase: Supabase,
  job: Pick<TakeoffJobProcessingRow, "id" | "tenant_id" | "project_id" | "launch_request_id">): Promise<TakeoffItemListOrder | null> {
  if (!job.launch_request_id) return null;
  const { data, error } = await supabase.from("takeoff_launch_requests").select("id, project_id, manifest, item_list_revision_id")
    .eq("id", job.launch_request_id).eq("tenant_id", job.tenant_id).maybeSingle();
  // A read that failed is tried again, as the request's budget is (launch-request-budget.ts); a request that is not
  // what it should be ends the job.
  if (error) throw failure(job.id, "Impossible de lire la commande de mesure de cette analyse.", true);
  if (!data) throw failure(job.id, "La demande de cette analyse est introuvable.");
  const manifest = data.manifest as { order?: { kind?: unknown; version?: unknown; list?: Record<string, unknown> | null };
    units?: unknown; plans?: unknown; budget?: { tokens?: unknown } } | null;
  const order = manifest?.order;
  // A manifest sealed before the measuring orders were recorded, or of the free extraction: read as before.
  if (!order || order.kind === "free_extraction") return null;
  const list = order.kind === "item_list" && order.version === 2 ? order.list : null;
  // The database sealed the manifest's shape (assert_takeoff_launch_seal); its units, plans and envelope are checked present.
  const asked = list?.asked_item_ids;
  if (!list || typeof list.revision_id !== "string" || typeof list.revision !== "number" || typeof list.item_count !== "number"
    || typeof list.content_sha256 !== "string" || data.item_list_revision_id !== list.revision_id
    || (asked !== undefined && (!Array.isArray(asked) || asked.length === 0 || asked.some((id) => typeof id !== "string")))
    || !Array.isArray(manifest.units) || !Array.isArray(manifest.plans) || typeof manifest.budget?.tokens !== "number"
    || (job.project_id && data.project_id !== job.project_id)) {
    throw failure(job.id, "La commande de mesure de cette analyse est invalide : relancez la lecture de ce plan.");
  }
  return { requestId: data.id, revisionId: list.revision_id, revision: list.revision, itemCount: list.item_count,
    contentSha256: list.content_sha256, manifest: manifest as AnyTakeoffLaunchManifest,
    askedItemIds: Array.isArray(asked) ? (asked as string[]).map((id) => id.toLowerCase()) : null };
}

/**
 * Before its first paid call, the whole request planned again with the settings the worker will use (the tenant's
 * fragmenting now, which may differ from the admission's; the pages counted on its own plan's PDF), every unit of its
 * manifest and every paid call counted (each fragment times each batch of the items, and the vector classifier's), within
 * the same bounds as its admission: the ceilings of a plan's and of the request's reading, each plan's share, the
 * request's envelope; then its own plan's calls against the attempt's budget, what its sealed share has left (the
 * ledger's balance). Beyond them it stops with the bounds' own reason, nothing spent: past a ceiling the plans to reduce,
 * past the budget what is left (a request whose earlier attempts spent its share is relaunched).
 *
 * A job paid by a personal key has no token budget (owner decision of 2026-11-27): its ceilings are checked the same,
 * its calls are counted, and neither its manifest's token shares nor a token balance stops it. Its dollar ceiling is
 * reserved call by call in its own ledger (`reserve_takeoff_api_call`), which refuses the call that would pass it.
 */
function assertReadingWithinBounds(job: TakeoffJobProcessingRow, input: { resume?: ReadingRecovery; manifest: AnyTakeoffLaunchManifest; items: readonly Poste[];
  pageCount: number; maxPage: number; config: TakeoffChunkingRuntimeConfig & { maxTotalTokens: number }; planFile: { plan_file_id: string }; fileName: string; paidClassifier?: boolean }) {
  const unit = readTakeoffLaunchUnit(job.preparation_snapshot)!;
  const viaKey = usesTakeoffApiKey(job.preparation_snapshot);
  const request = posteReadingBoundsOfManifest(input.manifest, input.config, TAKEOFF_PAID_CALL_ESTIMATE_TOKENS, input.items,
    input.paidClassifier === undefined ? takeoffVectorGroupCallsBound
      : (pages) => job.created_by ? takeoffVectorGroupCallsBound(Math.min(pages,input.pageCount),input.paidClassifier) : 0, new Map([[unit.key, input.pageCount]]),
    viaKey ? "none" : "sealed");
  const own = request?.units.find((entry) => entry.key === unit.key);
  if (!request || !own) throw failure(job.id, "Le plan de cette analyse n’est pas une unité de sa demande : relancez la lecture de ce plan.");
  const resume = input.resume;
  if (resume && (resume.mode !== "list" || resume.total !== own.readingCalls)) throw recoveryRefused();
  const attempt = boundPosteReadingRequest({ batches: planPosteBatches(input.items).map((batch) => batch.length),
    units: [{ key: unit.key, pieces: [{ id: input.planFile.plan_file_id, name: input.fileName }], pages: input.pageCount,
      maxPage: input.maxPage, restoredPdfCalls: resume?.calls,
      budgetTokens: viaKey ? Number.POSITIVE_INFINITY : unit.budget?.tokens ?? input.config.maxTotalTokens, vectorCalls: own.classifierCalls }],
    requestBudgetTokens: input.config.maxTotalTokens, chunking: input.config, estimateTokensPerCall: TAKEOFF_PAID_CALL_ESTIMATE_TOKENS });
  const bounds = !request.ok ? request : attempt;
  if (bounds.ok) return own;
  const exceeded = [...bounds.exceeded, ...bounds.units.flatMap((entry) => entry.exceeded)];
  const tooLarge = exceeded.some((limit) => limit !== "budget");
  throw new TakeoffError({ status: 422, retryable: false, jobId: job.id, level: TAKEOFF_LEVEL_C,
    code: tooLarge ? TakeoffErrorCode.TAKEOFF_FILE_TOO_LARGE : TakeoffErrorCode.TAKEOFF_LEVEL_C_BUDGET_EXCEEDED,
    message: tooLarge ? describeTakeoffLaunchReason("PLAN_SET_TOO_LARGE", bounds.pieces, bounds)
      : sayTakeoffReason("readingBudgetLeft", { bounds: describePosteReadingBounds({ ...bounds, ok: true }) }),
    details: { reading_calls: bounds.readingCalls, calls: bounds.calls, tokens: bounds.tokens, budget_tokens: bounds.requestBudgetTokens,
      exceeded } });
}

/**
 * The pages a request sealed for a unit of one plan, as the publication command reads them (private.
 * takeoff_item_answer_plans): the plan's retained pages, sorted, else its pages 1 to its page count; none when unknown.
 */
function sealedUnitPages(manifest: AnyTakeoffLaunchManifest, unitKey: string): number[] | null {
  const unit = manifest.units.find((entry) => entry.key === unitKey);
  const plan = unit?.plans.length === 1 ? manifest.plans.find((entry) => entry.entry_key === unit.plans[0]) : undefined;
  if (!plan) return null;
  if (plan.pages.length) return [...plan.pages].sort((left, right) => left - right);
  const count = plan.page_count;
  return count !== null && Number.isInteger(count) && count >= 1 && count <= 2_000
    ? Array.from({ length: count }, (_, index) => index + 1) : null;
}

/**
 * Before its first paid call, the original pages the job will read (its PDF's pages, mapped to the plan's) against those
 * its request sealed: the command publishes the answers of the sealed pages only. A plan whose PDF holds other pages (its
 * file replaced, a page count stored wrong) is stopped here, nothing spent, never read then refused.
 */
function assertSealedPages(job: TakeoffJobProcessingRow, manifest: AnyTakeoffLaunchManifest, read: readonly number[]) {
  const sealed = sealedUnitPages(manifest, readTakeoffLaunchUnit(job.preparation_snapshot)!.key);
  const pages = [...read].sort((left, right) => left - right);
  if (sealed && sealed.length === pages.length && sealed.every((value, index) => value === pages[index])) return;
  throw new TakeoffError({ code: TakeoffErrorCode.TAKEOFF_PREPARATION_SOURCE_CHANGED, retryable: false, jobId: job.id,
    level: TAKEOFF_LEVEL_C, message: "Les pages de ce plan ne sont plus celles que sa demande a scellées : il n’a pas été lu. "
      + "Relancez-le pour lire sa version actuelle.", details: { sealed_pages: sealed?.length ?? null, read_pages: pages.length } });
}

export type ProcessItemListResult = {
  jobId: string; resultId: string; status: "completed"; itemsCount: number; warningsCount: number; tokenCount: number;
  costCents: number; durationMs: number; tablesCount: number; chunksCount: number; pageCount: number;
  metricsSummary: ProcessLevelCMetricsSummary;
};

/** The one plan file a plan's unit reads: its source, or the same file on every page of its PDF. */
function unitPlanFile(job: TakeoffJobProcessingRow, sourceFile: DownloadedTakeoffFile): Extract<TakeoffSourceDocumentRef, { kind: "plan_file" }> {
  const documents = sourceFile.sourceDocumentsByPage ?? (sourceFile.sourceDocument ? [sourceFile.sourceDocument] : []);
  const files = new Set(documents.map((document) => document.kind === "plan_file" ? document.plan_file_id : null));
  const [planFileId] = [...files];
  if (files.size !== 1 || !planFileId) throw failure(job.id, "Le plan de cette analyse ne correspond pas à un seul fichier du jeu de plans.");
  return { kind: "plan_file", plan_file_id: planFileId };
}

/**
 * A job of the second order: its unit must be one plan (the list is answered plan by plan), checked before any paid call;
 * the sealed revision read again on each attempt; the reading's calls made through the job's local provider; the
 * answers merged with the vector reading; the lease renewed; then the one publication of the answers and the end.
 */
export async function processItemListLevelC(input: {
  report?: import("./reading-progress").ReportReadingProgress;
  supabase: Supabase;
  job: TakeoffJobProcessingRow;
  sourceFile: DownloadedTakeoffFile;
  call: StructuredCall;
  model: string;
  order: TakeoffItemListOrder;
  userId: string | null;
  processingStartedAt: Date;
  now: () => Date;
  renewLease: () => Promise<void>;
  /** The vector reading of the job's pages, as the processor makes it for the first format. */
  readVectors: (paidClassifier?: boolean, onDrawing?: ObserveDrawing) => Promise<VectorPageOutcome[]>;
}): Promise<ProcessItemListResult> {
  const { job, sourceFile } = input;
  if (!readTakeoffLaunchUnit(job.preparation_snapshot)?.key.startsWith("plan:")) {
    throw new TakeoffError({ code: TakeoffErrorCode.TAKEOFF_LEVEL_UNSUPPORTED, retryable: false, jobId: job.id, level: TAKEOFF_LEVEL_C,
      message: "La lecture contre la liste des postes se fait plan par plan : une analyse groupée ne la lit pas." });
  }
  const planFile = unitPlanFile(job, sourceFile);
  const execution = countMarkExecution(job.preparation_snapshot, job.id);
  const paidClassifier = execution ? execution.classifier_calls > 0 : undefined;
  const prepared = await prepareLevelCReading({ supabase: input.supabase, job, sourceFile, chunking: execution?.chunking });
  const { pageCount, requestBudget } = prepared;
  const readPages = planPagesOf(pageCount, sourceFile.sourcePageNumbersByPage);
  assertSealedPages(job, input.order.manifest, readPages);
  if (!requestBudget) throw failure(job.id, "Le budget de la demande de cette analyse est introuvable.");
  // Its budget is what its sealed share has left (sized from its admitted calls), never the first format's per-job budget.
  // Paid by a personal key: no token budget (infinite here), and the dollar ceiling its mandate sealed.
  const config = { ...prepared.config, maxTotalTokens: requestBudget.remainingTokens, maxCostCents: requestBudget.remainingCostCents };
  if (!job.project_id) throw failure(job.id, "L’affaire de cette analyse est introuvable.");
  let items: Poste[];
  try {
    items = await readSealedItemListItems(input.supabase, { tenantId: job.tenant_id, projectId: job.project_id,
      revisionId: input.order.revisionId, itemCount: input.order.itemCount });
  } catch {
    throw failure(job.id, "La liste des postes scellée par cette analyse n’a pas pu être lue.");
  }
  // A new measure of a selection asks only its items (the database's rule, private.takeoff_request_asked_items): the
  // reading, its bounds and its publication are those items, in the revision's order (as its admission sized them), each
  // present.
  const asked = postesAskedBy(items, input.order.askedItemIds);
  if (!asked) throw failure(job.id, "Un poste demandé par cette analyse n’est pas dans sa liste : relancez la lecture.");
  items = asked;
  const resume = await readingPrefix(input.supabase, job, "list", sourceFile.preparationSnapshot?.plan_reading_choices?.resumeFrom);
  const bounds = assertReadingWithinBounds(job, { resume, manifest: input.order.manifest, items, pageCount, maxPage: Math.max(...readPages), config, planFile,
    fileName: sourceFile.fileName, paidClassifier });
  const original = sourceFile.originalPdfSources?.find(({ document }) => document.kind === "plan_file" && document.plan_file_id === planFile.plan_file_id);
  const originalPdf = original && new Uint8Array(original.bytes);
  const pageScales = new Map(await Promise.all(readPages.map(async page =>
    [page, await preparationPageScale(sourceFile.preparationSnapshot, planFile.plan_file_id, page, originalPdf)] as const)));
  const preparation = sourceFile.preparationSnapshot?.preparation;
  const scopeSource = preparation?.sources.find((source) => source.document_id === planFile.plan_file_id && source.active);
  const scopedAreas = areasForPlan(preparation?.scope.plan_areas, planFile.plan_file_id, scopeSource?.content_hash ?? null)
    .filter((area) => readPages.includes(area.page));
  const scopedPages = new Set(scopedAreas.map((area) => area.page));
  const framedPages = new Set(scopeSource && scaleBook(scopeSource)?.sheets.map(s => s.page).filter(p => readPages.includes(p)));
  if (resume && (resume.mode !== "list" || !scopeSource?.content_hash)) throw recoveryRefused();
  const markReading = scopedPages.size || framedPages.size || scopeSource?.plan_scope === "reference" ? null : await prepareCountMarkReading({ jobId: job.id, snapshot: job.preparation_snapshot, items,
    planFileId: planFile.plan_file_id, bytes: original && new Uint8Array(original.bytes), pages: readPages,
    pdfCalls: bounds.readingCalls, classifierCalls: bounds.classifierCalls, remainingTokens: config.maxTotalTokens,
    restoredPdfCalls: resume?.calls });
  const preview = outlinePreview(input.supabase, job);
  const reading = await readPlanAgainstItemList({ call: input.call, job, items, listRevision: input.order.revision, model: input.model,
    report: input.report,
    checkpoint: scopeSource?.content_hash ? total => {
      const journal = readingJournal(input.supabase, job, total, resume);
      return (index, inputs, answer) => journal(index,
        readingFingerprint([input.order.revisionId, sourceFile.preparationSnapshot?.preparation_revision, ...inputs]), answer);
    } : undefined,
    outlineContext: received => currentOutlinePrompt(input.supabase, job, true, new Set(), received, [planFile.plan_file_id]),
    onFragment: (fragment, views, received) => preview(fragment.chunkId, () =>
      outlineFragment(job.id, planFile.plan_file_id, fragment, { items, views, objective: preparation?.objective }), received),
    config, references: sourceFile.readingReferences, preparation: sourceFile.preparationSnapshot, scopedAreas, planFileId: planFile.plan_file_id,
    // The scale retained for each sheet (confirmed or read in its title block), the one the vector reading measures it with.
    pageScale: page => pageScales.get(page) ?? null,
    pdf: { fileName: sourceFile.fileName, bytes: sourceFile.bytes, originalPageNumbers: sourceFile.sourcePageNumbersByPage,
      originalBytes: original?.bytes } });
  await input.report?.({ stage: "consolidating" });
  // The vector reading travels with the answers: what the database could not store of it is left out before the call.
  // Only original pages with observations on counted items could need labels.
  // The merged and published answers below still decide exactly what to locate.
  const counted = new Set(items.filter(item => isTakeoffCountUnit(item.expectedUnit)).map(item => item.id));
  const cited = new Set<number>();
  for (const fragment of reading.fragments) for (const answer of fragment.answers) {
    if (answer.outcome === "measured" && counted.has(answer.itemId)) {
      for (const observation of answer.observations) {
        if (observation.evidence.trim() && (observation.method === "symbol_count" || isTakeoffCountUnit(observation.unit))) {
          cited.add(observation.page);
        }
      }
    }
  }
  const vectorText = original && cited.size ? collectLabelText(new Uint8Array(original.bytes), cited) : undefined;
  const pages = await input.readVectors(paidClassifier, vectorText?.observe);
  const renderWarnings = vectorPageWarnings(pages);
  const vectors = storableVectorOutcomes(pages);
  const vectorOutcomes = vectors.outcomes;
  const plan = finishPlanReading(reading, items,
    posteVectorReadings(vectorOutcomes, planFile.plan_file_id).filter((entry) => !scopedPages.has(entry.page)), job.id);
  const publicationAt = (completedAt: Date) => buildTakeoffItemAnswersPublication({ job, items, reading, plan, planFile,
    vectorOutcomes, vectorLeftOut: vectors.leftOut, renderWarnings, completedAt,
    totalDurationMs: Math.max(reading.durationMs, completedAt.getTime() - input.processingStartedAt.getTime()),
    model: input.model, fileName: sourceFile.fileName, mimeType: sourceFile.mimeType,
    list: { revisionId: input.order.revisionId, revision: input.order.revision, itemCount: input.order.itemCount },
    runMetrics: buildLevelCRunMetricRows({ supabase: input.supabase, job, metrics: reading.metrics,
      hint: { sourceFileName: sourceFile.fileName } }) });
  let completedAt = input.now();
  const draft = publicationAt(completedAt);
  // Where each counted observation's cited text stands on its page: free proposals to verify, linked to their observation,
  // located before the lease is renewed. Locating never stops a paid reading: a failure, a scan or nothing found publishes
  // the answers without them.
  // Located before the paid marks: the schematics whose labels it found say which sanitary blocks those read.
  const labelAnswers = labelAnswersOf(draft.p_answers, items)
    .filter(answer => !answer.observations.some(observation => framedPages.has(observation.page)));
  let labelFailure: string | null = original ? null : "no original PDF";
  const labels = original ? await locateLabelGeneration({ bytes: new Uint8Array(original.bytes), vectorText,
    deadline: performance.now() + LABEL_LOCATE_JOB_BUDGET_MS, answers: labelAnswers }).catch((error: unknown) => {
    labelFailure = error instanceof Error ? error.message : String(error);
    return null;
  }) : null;
  vectorText?.clear();
  // What the locator did is kept in the server's log, per job: counts, pages and reasons, never the plan's content.
  if (labelAnswers.length) console.info("Takeoff label locate", { jobId: job.id, ...labelLocateTrace(labelAnswers, labels, labelFailure) });
  // These positions are evidence for human review. Only the independent item reading above supplies observations.
  const marks = markReading && await produceCountMarkGeneration(markReading, input.call, input.model,
    labels ? blockTargetsOf(labels, markReading.item.id) : undefined);
  if (marks) {
    for (const key of ["inputTokens", "outputTokens", "reasoningTokens", "totalTokens"] as const) reading.tokenUsage[key] += marks.usage[key];
    reading.costCents += marks.costCents;
    reading.calls += marks.calls;
  }
  // The paid marks' calls and usage join the reading's: the publication is built again with them.
  if (marks) completedAt = input.now();
  const publication = marks ? publicationAt(completedAt) : draft;
  const totalDurationMs = Math.max(reading.durationMs, completedAt.getTime() - input.processingStartedAt.getTime());
  if (marks) {
    publication.p_result.count_mark_generation = marks.generation;
    publication.p_result.provider_meta.count_marks = marks.coverage;
    if (marks.blocks.length) publication.p_result.provider_meta.count_mark_blocks = marks.blocks;
    const byBlock = blockReadingWarning(marks.blocks, marks.coverage);
    if (byBlock) publication.p_result.warnings.push(byBlock);
  }
  if (labels?.generation) {
    const paid = publication.p_result.count_mark_generation;
    publication.p_result.count_mark_generation = paid ? withLabelMarks(paid, labels.generation.marks) : labels.generation;
  }
  // Every call is paid: a renewal that could not be made (a transport error is reported as a conflict) never discards the
  // reading. The command checks the lease under its lock, and only its own answer that the lease is lost ends the attempt.
  await input.renewLease().catch(() => undefined);
  const resultId = await publishTakeoffItemAnswers(input.supabase, publication, { renewLease: input.renewLease });
  await saveQuestionSheets({ supabase: input.supabase, job, resultId, outcomes: vectorOutcomes });
  await logCompletedAuditEvent({ supabase: input.supabase, userId: input.userId, job, resultId, itemsCount: publication.p_items.length,
    warningsCount: publication.p_result.warnings.length, durationMs: totalDurationMs });
  await refreshTakeoffRulesAfterResult({ supabase: input.supabase, job });
  return {
    jobId: job.id, resultId, status: "completed", itemsCount: publication.p_items.length, warningsCount: publication.p_result.warnings.length,
    tokenCount: reading.tokenUsage.totalTokens, costCents: reading.costCents, durationMs: totalDurationMs, tablesCount: 0,
    chunksCount: reading.chunksCount, pageCount: reading.pageCount, metricsSummary: { ...reading.tokenUsage },
  };
}
