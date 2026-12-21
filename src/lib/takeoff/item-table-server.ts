import "server-only";
import { createHash } from "node:crypto";
import { drawingPageKind, readingView } from "./drawing-view";
import { checksWrittenQuantities } from "./written-quantity";
import { areasForPlan, takeoffPlanAreasSchema } from "./plan-areas";
import { takeoffPreparationSourceSchema, type TakeoffPreparationSource } from "./preparation";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { entryPlans, entryFacts } from "./item-entry-choice";

import type { SupabaseClient } from "@supabase/supabase-js";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { conflict, mapSupabaseError, unprocessableEntity } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { readFirstMeasurePlans } from "./item-remeasure-server";
import { asFiniteNumber, asRecord } from "@/lib/value-guards";
import type { Database } from "@/types/database";
import { ITEM_AGGREGATE_STATES, type ItemAggregateState } from "./item-answer-aggregation";
import { readCountMarkSummariesForAccess } from "./count-marks-server";
import { parseTakeoffItemAnswer, type TakeoffItemAnswer } from "./item-answers";
import { getTakeoffLowConfidenceThresholdForTenant } from "./feature-flags";
import { parsePreparationSnapshot } from "./preparation-source-loader";
import { readTakeoffVisibleSources } from "./source-visibility-server";
import {
  buildItemLines,
  freezeItemSelection,
  ITEM_LINE_DECISIONS,
  ITEM_REVIEW_LIMITS,
  ITEM_SELECTION_TOO_LARGE,
  ITEM_SET_ASIDE_REASONS,
  itemAnswerAnomalies,
  type ItemAnswerDecision,
  type ItemAnswerView,
  type ItemContributionRow,
  type ItemEntryView,
  type ItemLineDecision,
  type ItemReadingInput,
  type ItemSetAsideReason,
  type ItemTableFacets,
  type ItemTableFilter,
  type ItemTableLine,
  type ItemTablePlan,
  type ItemTableRow,
  type ItemTableScope,
  type ItemVerticalPart,
} from "./item-table";
import { ITEM_VERTICAL_PART_COLUMNS, parseItemVerticalPart } from "./item-vertical-part";
import {
  ITEM_HISTORY_EVENTS,
  type ItemHistoryEvent,
  type ItemHistoryResponse,
  type ItemProofLookup,
  type ItemSelectionResponse,
  type ItemTableLineResponse,
  type ItemTableResponse,
  type RetainedItemPage,
} from "./item-table-contracts";
import { QUANTITY_ENTRY_CATEGORIES, type QuantityEntryCategory } from "./quantity-entry";
import { isTakeoffUnitState, type TakeoffUnitState } from "./launch-request-coverage";
import { toPublicFailureCode } from "./request-activity";
import { describeTakeoffJobFailure } from "./visible-status";
import { retainedItemsOf } from "./model-check/retained-quantities";
import { comparableGap, summarizeItemAudit } from "./item-audit";
import { itemListOriginOf } from "./item-comparison";

/**
 * The one reader of the table of items (lot 4). The database pages, filters, orders and counts the table under the
 * affaire's read rule (public.read_takeoff_item_table and public.count_takeoff_item_table, migration
 * …_takeoff_item_review_decisions.sql), and decides each line's state and decision; this module reads the positive rows
 * of the page's answers for their anomalies and builds the lines. Every screen, frozen selection and review command reads
 * the table through it, with the member's session.
 *
 * Statements for a page, whatever the length of the list: the session's tenant membership and the affaire (its access),
 * the list's revision, the facets, the operator's right, the page itself (twice for an address past the end: the first
 * page is read instead), the positive rows and counted marks of the page's answers, the tenant's confidence threshold
 * (when the page holds an answer) and the authors' names (when a decision or an entry is shown). Reads that pass IDs in
 * the URL are chunked so the whole filtered set can be built safely. Root facets may also read the stored section paths.
 * The DPGF gap filter builds a bounded set before paging because the gap is decided here.
 */

type Client = SupabaseClient<Database>;

const READ_FAILURE = "Impossible de lire les postes du métré.";
const ROWS_PER_READ = 500;

type TableRow = {
  item_id: string; item_position: number; label: string; expected_unit: string | null; sections: unknown;
  reference_quantity: number | string | null; origin_kind: string; dpgf_reference: string | null; family: string | null;
  state: string; expected: number; answered: number; in_flight: number; ended: number; decision: string;
  matching_items: number; page_offset: number; focus_found: boolean; readings: unknown; entry: unknown;
};
type FacetRow = { facet: string; value: string; label: string | null; items: number };

export type ItemTableQuery = {
  gapOrder?: "percent";
  scope: ItemTableScope;
  filter: ItemTableFilter;
  offset: number;
  limit: number;
  focusItemId: string | null;
};

function readFailure(error: { message?: string }): never {
  throw mapSupabaseError(error as Parameters<typeof mapSupabaseError>[0], READ_FAILURE);
}

const isState = (value: unknown): value is ItemAggregateState => (ITEM_AGGREGATE_STATES as readonly unknown[]).includes(value);
const isDecision = (value: unknown): value is ItemLineDecision => (ITEM_LINE_DECISIONS as readonly unknown[]).includes(value);
const text = (value: unknown) => typeof value === "string" && value.length ? value : null;

function sectionTitles(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((section) => text(asRecord(section)?.title) ?? []) : [];
}

function decisionOf(value: unknown): ItemAnswerDecision | null {
  const row = asRecord(value);
  if (!row) return null;
  const base = { revision: asFiniteNumber(row.revision) ?? 0, actorId: String(row.actor_id), at: String(row.decided_at) };
  if (row.kind === "accepted") return { kind: "accepted", ...base };
  if (row.kind === "set_aside" && (ITEM_SET_ASIDE_REASONS as readonly unknown[]).includes(row.reason)) {
    return { kind: "set_aside", ...base, reason: row.reason as ItemSetAsideReason, note: text(row.note) };
  }
  return null;
}

function entryOf(value: unknown): ItemEntryView | null {
  const row = asRecord(value);
  if (!row) return null;
  const category = row.category as QuantityEntryCategory;
  if (!(category in QUANTITY_ENTRY_CATEGORIES)) throw new TypeError("Saisie de poste illisible.");
  const previousQuantity = asFiniteNumber(row.previous_quantity);
  return {
    itemId: String(row.item_id),
    scope: row.plan_logical_id ? "plan" : "affaire",
    planKey: text(row.plan_logical_id),
    revision: asFiniteNumber(row.revision) ?? 0,
    quantity: asFiniteNumber(row.quantity) ?? 0,
    unit: String(row.unit),
    category,
    note: text(row.note),
    included: row.included === true,
    actorId: String(row.actor_id),
    at: String(row.entered_at),
    previous: previousQuantity !== null && text(row.previous_unit) ? { quantity: previousQuantity, unit: String(row.previous_unit) } : null,
  };
}

function uncertaintyOf(answer: TakeoffItemAnswer, planReadable: boolean): ItemAnswerView["uncertainty"] {
  if (!planReadable) return { partial: false, reasons: [], planUnavailable: true };
  const evidenceKey = (text: string) => text.normalize("NFC").toLowerCase().trim().replace(/[.!?]+$/u, "");
  const reasons = answer.reasons.map(({ code, by, text, chunkId }) => {
    // Page numbers in model prose refer to the attached fragment. Matched observations carry original-plan pages.
    const key = text === null ? null : evidenceKey(text);
    const evidence = answer.observations.filter((entry) => chunkId !== null && entry.chunkId === chunkId && (key
      ? evidenceKey(entry.evidence) === key : text === null && by === "worker" && entry.quantity === null));
    const pages = code === "PAGES_UNREADABLE" ? answer.unreadablePages : [...new Set(evidence.map(({ page }) => page))];
    const excerpt = code !== "FIGURE_UNUSABLE" && evidence.length === 1 && evidence[0].quantity === null ? evidence[0].evidence : null;
    return { code, by, text: text ?? excerpt, page: pages.length === 1 ? pages[0] : null };
  });
  const partial = answer.unreadablePages.length > 0 || answer.observations.some(({ quantity }) => quantity === null)
    || answer.reasons.some((reason) => reason.code === "PARTIAL_QUANTITY" || reason.code === "VECTOR_READINGS_UNATTACHED"
      || reason.code === "CANDIDATE_PARTIAL"
      || (reason.by === "model" && !answer.observations.some(({ chunkId, quantity, role }) =>
        chunkId === reason.chunkId && quantity !== null && role !== "alternative")));
  return { partial, reasons };
}

type PageEvidence = boolean | "quantities";

/** Bind the comparison to the exact PDF revision and method that produced each reading.
 * Fetch sources once per job with the member's session. Only page roles leave the server. */
async function drawingSources(client: Client, tenant: string, project: string, jobs: Set<string>) {
  const sources = new Map<string, { drawing: TakeoffPreparationSource; objective?: unknown; scopedPages: Set<number>; unknownScope: boolean }>();
  if (jobs.size === 0) return sources;
  const { data, error } = await selectInChunks([...jobs], ids => client.from("takeoff_jobs")
    .select("id,prompt_version,objective:preparation_snapshot->preparation->objective,areas:preparation_snapshot->preparation->scope->plan_areas,sources:preparation_snapshot->preparation->sources")
    .eq("tenant_id", tenant).eq("project_id", project).in("id", ids));
  if (error) readFailure(error);
  for (const row of data) {
    if (!Array.isArray(row.sources)) continue;
    const areas = takeoffPlanAreasSchema.safeParse(row.areas ?? []);
    for (const value of row.sources) {
      const plan = takeoffPreparationSourceSchema.safeParse(value);
      if (!plan.success || !plan.data.active || plan.data.kind !== "plan") continue;
      const scopedPages = new Set(areasForPlan(areas.data, plan.data.document_id, plan.data.content_hash ?? null).map(a => a.page));
      sources.set(row.id + "/" + plan.data.document_id, {
        drawing: plan.data, scopedPages,
        unknownScope: !areas.success || (plan.data.plan_scope === "zone" && !scopedPages.size),
        // Earlier prompts did not require independent observations. Do not relabel their results.
        objective: row.prompt_version === "takeoff-c-postes-v11" ? row.objective : undefined,
      });
    }
  }
  return sources;
}

function answerView(answer: TakeoffItemAnswer, rows: ReadonlyMap<string, ItemContributionRow>, context: {
  expectedUnit: string | null; lowConfidenceThreshold: number; planReadable: boolean; drawing?: TakeoffPreparationSource; quantityCheck?: boolean; compareWritten?: boolean; verifyOutline?: boolean;
}): ItemAnswerView {
  const evidenceReadable = answer.outcome !== "uncertain" || context.planReadable;
  const observations = evidenceReadable ? answer.observations.flatMap((observation) => observation.quantity !== null && observation.unit ? [{
    observationId: observation.observationId,
    role: observation.role,
    quantity: observation.quantity,
    unit: observation.unit,
    page: observation.page,
    evidence: observation.evidence,
    confidence: observation.confidence,
    method: observation.method,
    takeoffItemId: observation.takeoffItemId,
    ...(observation.vectorItemId && { vectorItemId: observation.vectorItemId }),
    ...(observation.measurementBasis && { measurementBasis: observation.measurementBasis }),
    ...(observation.confidence !== null && observation.confidence < context.lowConfidenceThreshold && { lowConfidence: true as const }),
    row: (() => {
      const reviewed = observation.role === "contribution" && observation.takeoffItemId ? rows.get(observation.takeoffItemId) : undefined;
      return reviewed ? { quantity: reviewed.quantity, unit: reviewed.unit, isVerified: reviewed.isVerified,
        isExcluded: reviewed.isExcluded } : null;
    })(),
  }] : []) : [];
  const drawing = context.planReadable ? context.drawing : undefined;
  const drawingPages: NonNullable<ItemAnswerView["drawingPages"]> = [];
  if (drawing) {
    // One representative searched page per otherwise unseen role, plus the pages with observations.
    const seen = new Set<string>();
    const observed = new Set(answer.observations.flatMap(row => row.page ?? []));
    for (const page of new Set([...observed, ...answer.searchedPages])) {
      // The public table describes the primary drawing, not the worker's reading method.
      const method = context.quantityCheck ? readingView(drawing, page) : drawingPageKind(drawing, page);
      const kind = method === "combined" ? "implantation" : method;
      if (!kind || kind === "autre" || (!observed.has(page) && seen.has(kind))) continue;
      seen.add(kind);
      drawingPages.push({ page, kind, ...(observed.has(page) && { observed: true as const }) });
    }
  }
  const view: Omit<ItemAnswerView, "anomalies"> = {
    ...(drawingPages.length && { drawingPages }),
    ...(drawing && context.compareWritten && { compareWritten: true as const,
      ...(context.verifyOutline && { verifyOutline: true as const }) }),
    answerId: answer.answerId,
    revision: answer.revision,
    jobId: answer.jobId,
    outcome: answer.outcome,
    quantity: answer.quantity ? { quantity: answer.quantity.value, unit: answer.quantity.unit } : null,
    reasonCode: answer.reasonCode,
    reasonText: evidenceReadable ? answer.reasonText : null,
    searchedPages: evidenceReadable ? answer.searchedPages : [],
    unreadablePages: evidenceReadable ? answer.unreadablePages : [],
    observations,
    candidate: answer.candidate ? { quantity: answer.candidate.value, unit: answer.candidate.unit } : null,
    ...(answer.outcome === "uncertain" ? { uncertainty: uncertaintyOf(answer, context.planReadable) } : {}),
    readAt: answer.publishedAt,
    ...(answer.replacesManualAt ? { replacesManualAt: answer.replacesManualAt } : {}),
  };
  return { ...view, anomalies: itemAnswerAnomalies({ ...view, observations }, rows, context) };
}

/** The positive rows the page's measured answers count (takeoff_items), read with the member's session. */
async function contributionRows(client: Client, tenantId: string, ids: readonly string[], concurrency?: number) {
  const rows = new Map<string, ItemContributionRow>();
  const { data, error } = await selectInChunks(ids, (chunk) => client.from("takeoff_items")
    .select("id, quantity, unit, is_verified, is_excluded, rules_stale, rule_results, confidence, evidence, source_page, metadata, quantity_entry_category")
    .eq("tenant_id", tenantId).in("id", chunk), { concurrency });
  if (error) readFailure(error);
  for (const row of data) {
    rows.set(row.id, { id: row.id, quantity: Number(row.quantity), unit: row.unit, isVerified: row.is_verified === true,
      isExcluded: row.is_excluded, rulesStale: row.rules_stale === true,
      ruleResults: row.rule_results, confidence: row.confidence === null ? null : Number(row.confidence),
      evidence: row.evidence, sourcePage: row.source_page, metadata: row.metadata,
      quantityEntryCategory: row.quantity_entry_category });
  }
  return rows;
}

/**
 * The counted marks revision of each answer (lot 5), as the member reads it: a selection carries it and an acceptance
 * compares it (an answer without marks is at 0).
 */
async function countMarksRevisions(client: Client, answerIds: readonly string[], concurrency?: number) {
  const { data, error } = await selectInChunks(answerIds, (ids) => client.from("takeoff_count_answer_states")
    .select("answer_id, revision").in("answer_id", ids), { concurrency });
  if (error) throw mapSupabaseError(error, "Impossible de lire les repères des postes.");
  return new Map(data.map((row) => [row.answer_id, row.revision]));
}

async function markedQuantities(access: AffaireAccess, revisions: ReadonlyMap<string, number>, answers: ReadonlyMap<string, TakeoffItemAnswer>,
  scopedItemIds: string[] | null, concurrency?: number) {
  const client = access.context.supabase as unknown as Client;
  const marks = new Map<string, NonNullable<ItemReadingInput["verifiedMarks"]>>();
  const decisions = new Map<string, NonNullable<ItemReadingInput["quantityDecision"]>>();
  const whole = new Map<string, ItemEntryView>();
  const marked = [...revisions].filter(([, revision]) => revision > 0).map(([answerId]) => answerId);
  // A PostgREST IN filter carries these UUIDs in the URL.
  const batchSize = 100;
  for (let start = 0; start < marked.length; start += batchSize) {
    const ids = marked.slice(start, start + batchSize);
    const [summaries, choices] = await Promise.all([
      readCountMarkSummariesForAccess(access, ids),
      client.from("takeoff_item_answer_decisions").select("answer_id,quantity_source,marks_revision,chosen_entry_revision")
        .eq("tenant_id", access.context.tenantId).eq("project_id", access.project.id).eq("kind", "accepted").in("answer_id", ids),
    ]);
    if (choices.error) readFailure(choices.error);
    for (const [id, summary] of Object.entries(summaries)) marks.set(id, { revision: summary.revision, counted: summary.counted,
      unit: summary.unit, verified: summary.state === "verified", quantity: summary.quantity,
      pages: summary.pages.filter((page) => page.retained > 0).map((page) => page.page) });
    for (const row of choices.data ?? []) {
      const source = row.quantity_source;
      if ((source === "verified_count" || source === "entered" || source === "measured") && row.marks_revision !== null) {
        decisions.set(row.answer_id, { source, marksRevision: row.marks_revision, entryRevision: row.chosen_entry_revision });
      }
    }
  }
  // A filtered row contains the plan entry. Read whole totals for the page together so a member can correct one from that view.
  const items = scopedItemIds ?? [...new Set(marked.flatMap(id => answers.get(id)?.itemId ?? []))];
  const totals = await selectInChunks(items, ids => client.from("takeoff_item_entries").select("item_id,quantity,unit,included,category,revision,note,actor_id,entered_at")
    .eq("tenant_id", access.context.tenantId).eq("project_id", access.project.id).is("plan_logical_id", null).in("item_id", ids), { concurrency });
  if (totals.error) readFailure(totals.error);
  for (const row of totals.data) whole.set(row.item_id, entryOf(row)!);
  return { marks, decisions, whole };
}

/**
 * The vertical parts (lot 2c) of every poste of the set read, active or withdrawn, with the member's session: a poste no
 * plan was asked for holds one as well as a measured one. Read in the affaire's scope only: a part belongs to no plan.
 */
async function verticalParts(access: AffaireAccess, itemIds: readonly string[], concurrency?: number) {
  const parts = new Map<string, ItemVerticalPart>();
  if (!itemIds.length) return parts;
  const { data, error } = await selectInChunks(itemIds, (ids) => (access.context.supabase as unknown as Client)
    .from("takeoff_item_vertical_parts").select(ITEM_VERTICAL_PART_COLUMNS)
    .eq("tenant_id", access.context.tenantId).eq("project_id", access.project.id).in("item_id", ids), { concurrency });
  if (error) readFailure(error);
  for (const row of data) parts.set(row.item_id, parseItemVerticalPart(row));
  return parts;
}

function rawReadings(row: TableRow) {
  return Array.isArray(row.readings) ? row.readings.map((entry) => asRecord(entry) ?? {}) : [];
}

/** Labels for the visible answers, including copies superseded by a request that has not answered yet. */
async function itemProofPlanNames(access: AffaireAccess, rows: readonly TableRow[], lines: readonly ItemTableLine[],
  revisions?: Record<string, string>) {
  const visibleAnswers = new Set(lines.flatMap(line => line.readings.flatMap(({ answer }) =>
    answer?.observations.some(({ page }) => page !== null) ? [answer.answerId] : [])));
  const names: Record<string, string> = {};
  const olderCopies = new Map<string, { fileId: string; jobId: string }>();
  for (const row of rows) {
    for (const reading of rawReadings(row)) {
      const answer = asRecord(reading.answer);
      const id = text(answer?.answer_id);
      const fileId = text(answer?.plan_file_id);
      const jobId = text(answer?.job_id);
      if (!id || !visibleAnswers.has(id) || !fileId || !jobId) continue;
      const name = text(reading.plan_name);
      if (reading.job_id === jobId && reading.plan_file_id === fileId && name) names[id] = name;
      if (revisions || !names[id]) olderCopies.set(id, { fileId, jobId });
    }
  }
  if (!olderCopies.size) return names;

  const { supabase, tenantId } = access.context;
  const projectId = access.project.id;
  const copies = [...olderCopies.values()];
  const [{ data: jobs, error }, visible] = await Promise.all([
    selectInChunks([...new Set(copies.map(({ jobId }) => jobId))], ids => supabase.from("takeoff_jobs")
      .select("id,plan_set_id,preparation_snapshot").eq("tenant_id", tenantId).eq("project_id", projectId).in("id", ids)),
    readTakeoffVisibleSources({ supabase, tenantId, projectId, ids: copies.map(({ fileId }) => fileId) }),
  ]);
  if (error) readFailure(error);
  const sourcesByJob = new Map<string, Map<string, TakeoffPreparationSource>>();
  for (const job of jobs) {
    try {
      const snapshot = parsePreparationSnapshot(job.preparation_snapshot);
      const sources = snapshot?.preparation.sources.filter(source => source.kind === "plan" && source.active && source.confirmed &&
        source.plan_set_id === job.plan_set_id && source.content_hash && source.file_path) ?? [];
      sourcesByJob.set(job.id, new Map(sources.map(source => [source.document_id, source])));
    } catch {
      // Earlier jobs without a readable sealed preparation cannot name this copy.
    }
  }
  for (const [id, { fileId, jobId }] of olderCopies) {
    const source = sourcesByJob.get(jobId)?.get(fileId);
    if (source && (visible === "all" || visible.planFiles.has(fileId))) {
      names[id] = source.document_name;
      if (revisions && source.revision) revisions[id] = source.revision;
    }
  }
  return names;
}

/**
 * The reasons, in French, of the later readings that ended without an answer (a new measure that failed or was stopped),
 * read under the member's own rights: the public reason of a plan's analysis, never its code.
 */
async function endedAttemptReasons(client: Client, tenantId: string, jobIds: readonly string[], concurrency?: number) {
  const { data, error } = await selectInChunks(jobIds, (ids) => client.from("takeoff_jobs").select("id, error_code")
    .eq("tenant_id", tenantId).in("id", ids), { concurrency });
  if (error) readFailure(error);
  return new Map(data.map((row) => [row.id, describeTakeoffJobFailure(toPublicFailureCode(row.error_code, true))]));
}

/** A later reading asked of the plan than its current answer's: in flight, or ended without an answer. */
function laterAttempt(reading: Record<string, unknown>, answerJobId: string | null, unit: TakeoffUnitState) {
  const jobId = typeof reading.job_id === "string" ? reading.job_id : null;
  if (!answerJobId || !jobId || jobId.toLowerCase() === answerJobId.toLowerCase() || unit === "succeeded") return null;
  return { jobId, unit: unit === "not_started" ? "canceled" as const : unit };
}

/** The rows of the database as the model reads them, with each answer's anomalies. */
async function tableRows(access: AffaireAccess, rows: readonly TableRow[], scope: ItemTableScope, includeDrawingPages: PageEvidence = false, concurrency?: number): Promise<Array<ItemTableRow & { wholeEntryFacts?: ItemEntryView }>> {
  const client = access.context.supabase as unknown as Client;
  const answers = new Map<string, TakeoffItemAnswer>();
  for (const row of rows) {
    for (const reading of rawReadings(row)) {
      if (reading.answer) {
        const answer = parseTakeoffItemAnswer(reading.answer);
        answers.set(answer.answerId, answer);
      }
    }
  }
  const contributionIds = [...answers.values()].flatMap((answer) => answer.observations
    .flatMap((observation) => observation.role === "contribution" && observation.takeoffItemId ? [observation.takeoffItemId] : []));
  const endedAttempts = rows.flatMap((row) => rawReadings(row).flatMap((reading) => {
    const answerJobId = reading.answer ? answers.get(String(asRecord(reading.answer)?.answer_id))?.jobId ?? null : null;
    const attempt = isTakeoffUnitState(reading.unit_state) ? laterAttempt(reading, answerJobId, reading.unit_state) : null;
    return attempt && (attempt.unit === "failed" || attempt.unit === "canceled") ? [attempt.jobId] : [];
  }));
  const comparisonJobs = new Set<string>();
  if (includeDrawingPages) for (const row of rows) {
    const answered = rawReadings(row).filter(reading => reading.answer);
    for (const reading of answered) {
      const answer = answers.get(String(asRecord(reading.answer)?.answer_id));
      if (answer && (includeDrawingPages === "quantities" || answered.length > 1 || answer.searchedPages.length > 1)) comparisonJobs.add(answer.jobId);
    }
  }
  const planFiles = [...answers.values()].flatMap(({ outcome, plan, jobId }) =>
    outcome === "uncertain" || comparisonJobs.has(jobId) ? [plan.fileId] : []);
  const [drawings, contributions, lowConfidenceThreshold, marksRevisions, attemptReasons, visible, parts] = await Promise.all([
    drawingSources(client, access.context.tenantId, access.project.id, comparisonJobs),
    contributionIds.length ? contributionRows(client, access.context.tenantId, contributionIds, concurrency) : new Map<string, ItemContributionRow>(),
    answers.size ? getTakeoffLowConfidenceThresholdForTenant(access.context.tenantId) : Promise.resolve(0),
    answers.size ? countMarksRevisions(client, [...answers.keys()], concurrency) : new Map<string, number>(),
    endedAttempts.length ? endedAttemptReasons(client, access.context.tenantId, [...new Set(endedAttempts)], concurrency) : new Map<string, string>(),
    readTakeoffVisibleSources({ supabase: access.context.supabase, tenantId: access.context.tenantId, projectId: access.project.id,
      ids: planFiles, concurrency }),
    scope.kind === "affaire" ? verticalParts(access, rows.map(({ item_id }) => item_id), concurrency) : new Map<string, ItemVerticalPart>(),
  ]);
  const sources = await markedQuantities(access, marksRevisions, answers, scope.kind === "plan" ? rows.map(row => row.item_id) : null, concurrency);
  return rows.map((row): ItemTableRow & { wholeEntryFacts?: ItemEntryView } => {
    const total = sources.whole.get(row.item_id);
    if (!isState(row.state) || !isDecision(row.decision)) throw new TypeError("Poste illisible.");
    const readings = rawReadings(row).map((reading): ItemReadingInput => {
      const answer = reading.answer ? answers.get(String(asRecord(reading.answer)?.answer_id)) ?? null : null;
      const unit = reading.unit_state;
      if (!isTakeoffUnitState(unit)) throw new TypeError("Lecture de poste illisible.");
      const attempt = laterAttempt(reading, answer?.jobId ?? null, unit);
      const source = answer ? drawings.get(answer.jobId + "/" + answer.plan.fileId) : undefined;
      return {
        itemId: row.item_id,
        planKey: String(reading.plan_logical_id),
        planName: text(reading.plan_name) ?? "Plan",
        location: text(reading.location_label),
        unit,
        reading: reading.reading === "answered" || reading.reading === "in_flight" ? reading.reading : "ended",
        answer: answer ? answerView(answer, contributions, { expectedUnit: row.expected_unit, lowConfidenceThreshold,
          drawing: source?.drawing,
          quantityCheck: includeDrawingPages === "quantities",
          verifyOutline: source && (source.unknownScope || answer.searchedPages.some(page => source.scopedPages.has(page))
            || answer.observations.some(row => source.scopedPages.has(row.page))),
          compareWritten: includeDrawingPages === "quantities" && checksWrittenQuantities(source?.objective, row.expected_unit),
          planReadable: visible === "all" || visible.planFiles.has(answer.plan.fileId.toLowerCase()) }) : null,
        decision: decisionOf(reading.decision),
        decisionRevision: asFiniteNumber(reading.decision_revision) ?? 0,
        marksRevision: answer ? sources.marks.get(answer.answerId)?.revision ?? marksRevisions.get(answer.answerId) ?? 0 : 0,
        ...(answer && sources.marks.has(answer.answerId) ? { verifiedMarks: sources.marks.get(answer.answerId) } : {}),
        ...(answer && sources.decisions.has(answer.answerId) ? { quantityDecision: sources.decisions.get(answer.answerId) } : {}),
        entry: entryOf(reading.entry),
        sent: reading.sent === true,
        attempt: attempt ? { unit: attempt.unit, reason: attempt.unit === "failed" || attempt.unit === "canceled"
          ? attemptReasons.get(attempt.jobId) ?? describeTakeoffJobFailure(null) : null } : null,
      };
    });
    return {
      item: {
        id: row.item_id,
        position: row.item_position,
        label: row.label,
        expectedUnit: row.expected_unit,
        sectionPath: sectionTitles(row.sections),
        referenceQuantity: row.reference_quantity === null ? null : Number(row.reference_quantity),
        dpgfReference: row.dpgf_reference,
        origin: row.origin_kind === "dpgf" || row.origin_kind === "template" || row.origin_kind === "dossier" ? row.origin_kind : "manual",
      },
      state: row.state,
      coverage: { expected: row.expected, answered: row.answered, inFlight: row.in_flight, ended: row.ended },
      decision: row.decision,
      readings,
      entry: entryOf(row.entry),
      ...(parts.has(row.item_id) && { verticalPart: parts.get(row.item_id) }),
      ...(total && { wholeEntryFacts: total, wholeEntry: { quantity: total.quantity, unit: total.unit, included: total.included } }),
    };
  });
}

function emptyFacets(): ItemTableFacets {
  return {
    states: Object.fromEntries(ITEM_AGGREGATE_STATES.map((state) => [state, 0])) as ItemTableFacets["states"],
    decisions: Object.fromEntries(ITEM_LINE_DECISIONS.map((decision) => [decision, 0])) as ItemTableFacets["decisions"],
    families: [], sections: [], locations: [], plans: [],
  };
}

async function readFacets(access: AffaireAccess, scope: ItemTableScope): Promise<ItemTableFacets> {
  // The Data API caps a page of rows: the facets are read in pages, in a stable order, so that an affaire with many
  // families loses none of them (the section filter is built on this list).
  const rows: FacetRow[] = [];
  for (let offset = 0; ; offset += ROWS_PER_READ) {
    const { data, error } = await (access.context.supabase as unknown as Client).rpc("count_takeoff_item_table", {
      p_tenant_id: access.context.tenantId, p_project_id: access.project.id,
      ...(scope.kind === "plan" ? { p_plan_logical_id: scope.planKey } : {}),
    }).order("facet").order("value").range(offset, offset + ROWS_PER_READ - 1);
    if (error) readFailure(error);
    const page = (data ?? []) as FacetRow[];
    rows.push(...page);
    if (page.length < ROWS_PER_READ) break;
  }
  const facets = emptyFacets();
  for (const row of rows) {
    if (row.facet === "state" && isState(row.value)) facets.states[row.value] = row.items;
    else if (row.facet === "decision" && isDecision(row.value)) facets.decisions[row.value] = row.items;
    else if (row.facet === "family") facets.families.push({ value: row.value, count: row.items });
    else if (row.facet === "location") facets.locations.push({ value: row.value, label: row.label ?? row.value, count: row.items });
    else if (row.facet === "plan") facets.plans.push({ key: row.value, name: row.label ?? "Plan", count: row.items });
  }
  const byLabel = new Intl.Collator("fr", { numeric: true });
  facets.families.sort((left, right) => byLabel.compare(left.value, right.value));
  facets.locations.sort((left, right) => byLabel.compare(left.label, right.label));
  facets.plans.sort((left, right) => byLabel.compare(left.name, right.name));
  return facets;
}

async function readRows(access: AffaireAccess, input: { scope: ItemTableScope; filter?: ItemTableFilter; itemIds?: readonly string[];
  focusItemId?: string | null; offset: number; limit: number }) {
  const filter = input.filter ?? {};
  const { data, error } = await (access.context.supabase as unknown as Client).rpc("read_takeoff_item_table", {
    p_tenant_id: access.context.tenantId, p_project_id: access.project.id,
    ...(input.scope.kind === "plan" ? { p_plan_logical_id: input.scope.planKey } : {}),
    ...(filter.states?.length ? { p_states: filter.states } : {}),
    ...(filter.families?.length || filter.sections?.length ? { p_families: filter.families ?? [] } : {}),
    ...(filter.locations?.length ? { p_locations: filter.locations } : {}),
    ...(filter.decisions?.length ? { p_decisions: filter.decisions } : {}),
    ...(input.itemIds ? { p_item_ids: [...input.itemIds] } : {}),
    ...(input.focusItemId ? { p_focus_item_id: input.focusItemId } : {}),
    p_offset: input.offset, p_limit: input.limit,
  });
  if (error) readFailure(error);
  return (data ?? []) as TableRow[];
}

async function latestListRow(access: AffaireAccess) {
  const { data, error } = await access.context.supabase.from("takeoff_list_revisions").select("id, revision, item_count, sources")
    .eq("tenant_id", access.context.tenantId).eq("project_id", access.project.id).order("revision", { ascending: false }).limit(1);
  if (error) readFailure(error);
  const [row] = (data ?? []) as Array<{ id: string; revision: number; item_count: number; sources: unknown }>;
  return row ? { list: { revisionId: row.id, revision: row.revision, itemCount: row.item_count }, origin: itemListOriginOf(row.sources) }
    : { list: null, origin: null };
}

async function latestList(access: AffaireAccess) {
  return (await latestListRow(access)).list;
}

type ItemList = Awaited<ReturnType<typeof latestList>>;

async function hasDpgfReference(access: AffaireAccess, list: ItemList) {
  if (!list) return false;
  const { data, error } = await access.context.supabase.from("takeoff_list_revision_entries")
    .select("item_id").eq("revision_id", list.revisionId).not("reference_quantity", "is", null).limit(1);
  if (error) readFailure(error);
  return Boolean(data?.length);
}
const FAMILY_SEPARATOR = " / ";

/**
 * A family with a separator can be a nested path or a literal root title. Index the structured paths of the
 * immutable revision for those tables. Keep item IDs to disambiguate a family shared by two different roots.
 */
async function readFamilyRoots(access: AffaireAccess, list: ItemList, families: ItemTableFacets["families"]) {
  const roots = new Map<string, Map<string, string[]>>();
  if (!list || !families.some(({ value }) => value.includes(FAMILY_SEPARATOR))) return roots;
  const client = access.context.supabase as unknown as Client;
  for (let offset = 0; offset < list.itemCount; offset += ROWS_PER_READ) {
    const { data, error } = await client.from("takeoff_list_revision_entries").select("item_id, sections")
      .eq("revision_id", list.revisionId).order("position").range(offset, offset + ROWS_PER_READ - 1);
    if (error) readFailure(error);
    for (const { item_id, sections } of data ?? []) {
      const path = sectionTitles(sections);
      if (!path.length) continue;
      const family = path.join(FAMILY_SEPARATOR);
      const byRoot = roots.get(family) ?? new Map<string, string[]>();
      const ids = byRoot.get(path[0]) ?? [];
      ids.push(item_id);
      byRoot.set(path[0], ids);
      roots.set(family, byRoot);
    }
  }
  return roots;
}

async function sectionFilter(access: AffaireAccess, scope: ItemTableScope, list: ItemList, facets: ItemTableFacets,
  filter: ItemTableFilter, withCounts: boolean) {
  const roots = await readFamilyRoots(access, list, facets.families);
  const counts = new Map<string, number>();
  const add = (root: string, count: number) => counts.set(root, (counts.get(root) ?? 0) + count);
  const requested = new Set(filter.sections);
  const requestedFamilies = new Set(filter.families);
  const families: string[] = [];
  const itemIds: string[] = [];
  let restrictToIds = false;
  const splitFamilies: string[] = [];
  let splitCount = 0;
  for (const { value, count } of facets.families) {
    const byRoot = roots.get(value);
    const titles = byRoot ? [...byRoot.keys()] : [value];
    if (withCounts) {
      if (!byRoot || titles.length === 1) add(titles[0], count);
      else if (scope.kind === "affaire" || [...byRoot.values()].reduce((sum, ids) => sum + ids.length, 0) === count) {
        for (const [root, ids] of byRoot) add(root, ids.length);
      } else {
        splitFamilies.push(value);
        splitCount += count;
      }
    }
    if (!requested.size || (requestedFamilies.size && !requestedFamilies.has(value))) continue;
    const matches = titles.filter((title) => requested.has(title));
    if (!matches.length) continue;
    families.push(value);
    if (matches.length < titles.length) restrictToIds = true;
    if (byRoot) for (const title of matches) itemIds.push(...byRoot.get(title)!);
  }
  // Only a plan whose facet count cannot be split from the revision needs to read those ambiguous families again.
  for (let offset = 0; offset < splitCount; offset += ROWS_PER_READ) {
    const rows = await readRows(access, { scope, filter: { families: splitFamilies }, offset, limit: ROWS_PER_READ });
    for (const row of rows) {
      const [root] = sectionTitles(row.sections);
      if (root !== undefined) add(root, 1);
    }
  }
  facets.sections = [...counts].map(([value, count]) => ({ value, count }))
    .sort((left, right) => left.value.localeCompare(right.value, "fr", { numeric: true }));
  return {
    filter: requested.size ? { ...filter, families } : filter,
    itemIds: restrictToIds ? itemIds : undefined,
    checkRevision: requested.size > 0,
  };
}

async function checkSectionRevision(access: AffaireAccess, list: ItemList) {
  if ((await latestList(access))?.revisionId !== list?.revisionId) {
    throw conflict("La liste des postes a changé pendant sa lecture : rechargez la page.");
  }
}

function assertItemReadBound(rows: readonly TableRow[], gap: ItemTableFilter["gap"]) {
  if (Math.max(rows.length, rows[0]?.matching_items ?? 0) > ITEM_REVIEW_LIMITS.items) {
    throw unprocessableEntity(gap === "review" ? "Choisissez une section pour chercher les écarts." : ITEM_SELECTION_TOO_LARGE,
      undefined, "TAKEOFF_ITEM_SELECTION_TOO_LARGE");
  }
}

const proofName = (value: string) => value.trim().replace(/\s+/gu, " ").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Search only the labels of the immutable revision. Never infer uniqueness from a page of gaps. */
async function findProofItem(access: AffaireAccess, list: NonNullable<ItemList>, lookup: ItemProofLookup) {
  if ("itemId" in lookup) return { status: "found", itemId: lookup.itemId.toLowerCase() } as const;
  const label = proofName(lookup.label);
  const section = lookup.section && proofName(lookup.section);
  const client = access.context.supabase as unknown as Client;
  let itemId: string | undefined;
  for (let offset = 0; offset < list.itemCount; offset += ROWS_PER_READ) {
    const { data, error } = await client.from("takeoff_list_revision_entries").select("item_id, label, sections")
      .eq("tenant_id", access.context.tenantId).eq("project_id", access.project.id).eq("revision_id", list.revisionId)
      .order("position").range(offset, offset + ROWS_PER_READ - 1);
    if (error) readFailure(error);
    if (data?.length !== Math.min(list.itemCount - offset, ROWS_PER_READ)) {
      throw conflict("Lecture incomplète du métré. Rechargez la liste des postes.");
    }
    for (const row of data) {
      if (proofName(row.label) !== label || (section !== undefined && proofName(sectionTitles(row.sections)[0] ?? "") !== section)) continue;
      if (itemId) return { status: "ambiguous" } as const;
      itemId = row.item_id;
    }
  }
  return itemId ? { status: "found", itemId } as const : { status: "missing" } as const;
}

export async function readAffaireItemProofs(projectId: string, lookup: ItemProofLookup) {
  const access = await requireAffaireAccess(projectId, "read");
  const list = await latestList(access);
  if (!list) return { status: "missing" } as const;
  const match = await findProofItem(access, list, lookup);
  if (match.status !== "found") return match;
  const scope = { kind: "affaire" } as const;
  const rows = await readRows(access, { scope, itemIds: [match.itemId], offset: 0, limit: 1 });
  if (rows.length !== 1 || rows[0].item_id !== match.itemId || rows[0].matching_items !== 1) return { status: "missing" } as const;
  const [line] = buildItemLines(await tableRows(access, rows, scope), { scope, plans: [] });
  const proofPlanRevisions: Record<string, string> = {};
  const proofPlanNames = await itemProofPlanNames(access, rows, [line], proofPlanRevisions);
  await checkSectionRevision(access, list);
  return { status: "found", projectId: access.project.id, revisionId: list.revisionId, line, proofPlanNames, proofPlanRevisions } as const;
}

/** One bounded, unpaged read. Never report a complete audit from a truncated RPC or a stale list. */
export async function readAffaireItemAudit(projectId: string, section: string | null, detail = false) {
  const access = await requireAffaireAccess(projectId, "read");
  const scope = { kind: "affaire" } as const;
  const [list, facets] = await Promise.all([latestList(access), readFacets(access, scope)]);
  const { filter, itemIds } = await sectionFilter(access, scope, list, facets, section ? { sections: [section] } : {}, true);
  const expected = section ? facets.sections?.find(entry => entry.value === section)?.count : list?.itemCount ?? 0;
  if (expected === undefined) throw conflict("Ce lot ne figure plus dans la liste des postes.");
  const rows = list ? await readRows(access, { scope, filter, itemIds, offset: 0, limit: ITEM_REVIEW_LIMITS.items + 1 }) : [];
  assertItemReadBound(rows, undefined);
  if (rows.length !== expected || (rows[0]?.matching_items ?? 0) !== expected ||
    new Set(rows.map(row => row.item_id)).size !== expected) {
    throw conflict("Lecture incomplète du métré. Rechargez la liste des postes.");
  }
  const lines = buildItemLines(await tableRows(access, rows, scope), { scope, plans: plansOf(facets) });
  await checkSectionRevision(access, list);
  return { projectId: access.project.id, revisionId: list?.revisionId ?? null, section, bilan: summarizeItemAudit(lines, detail) };
}

function buildFilteredLines(rows: readonly ItemTableRow[], scope: ItemTableScope, plans: ItemTablePlan[], filter?: ItemTableFilter) {
  const lines = buildItemLines(rows, { plans, scope });
  return filter?.gap === "review" ? lines.filter((line) => line.gap?.requiresReview) : lines;
}

async function reviewerRight(access: AffaireAccess) {
  const { context, project } = access;
  const { data, error } = await createServiceRoleClient().rpc("takeoff_item_list_may_write", {
    p_tenant_id: context.tenantId, p_project_id: project.id, p_actor: context.userId,
  });
  if (error) throw mapSupabaseError(error, "Impossible de vérifier les droits sur les postes.");
  return data === true;
}

async function memberNames(client: Client, lines: readonly ItemTableLine[], extraAuthors: string[] = []) {
  const people = [...new Set([...extraAuthors, ...lines.flatMap((line) => [
    ...(line.entry ? [line.entry.actorId] : []),
    ...line.readings.flatMap(({ decision, entry }) => [...(decision ? [decision.actorId] : []), ...(entry ? [entry.actorId] : [])]),
  ])])].filter(Boolean);
  const names: Record<string, string> = {};
  if (!people.length) return names;
  const { data, error } = await selectInChunks(people, (ids) => client.from("profiles").select("id, full_name").in("id", ids));
  if (error) throw mapSupabaseError(error, "Impossible de lire les auteurs des décisions sur les postes.");
  for (const profile of data) if (profile.full_name?.trim()) names[profile.id] = profile.full_name.trim();
  return names;
}

const plansOf = (facets: ItemTableFacets): ItemTablePlan[] => facets.plans.map(({ key, name }) => ({ key, name, location: null }));

/**
 * The lines of the items a command or a preview names, in a scope, built from what is stored now (outside any filter):
 * what the server decides a gesture on. `plans`: the plans the list was read on, for a new measure.
 */
export async function loadItemLines(access: AffaireAccess, input: { scope: ItemTableScope; itemIds: readonly string[];
  withPlans?: boolean; includeDrawingPages?: PageEvidence }) {
  const [rows, facets, list] = await Promise.all([
    readRows(access, { scope: input.scope, itemIds: input.itemIds, offset: 0, limit: ITEM_REVIEW_LIMITS.items }),
    input.withPlans ? readFacets(access, { kind: "affaire" }) : Promise.resolve(emptyFacets()),
    input.withPlans ? latestListRow(access) : Promise.resolve({ list: null, origin: null }),
  ]);
  const plans = plansOf(facets);
  return { lines: buildItemLines(await tableRows(access, rows, input.scope, input.includeDrawingPages), { plans, scope: input.scope }), plans,
    list: list.list, listOrigin: list.origin };
}

/** A page of named postes on a proven plan, using the table's review rights and line facts. */
export async function loadAnalysisReviewLines(access: AffaireAccess, planKey: string, itemIds: readonly string[]) {
  const [page, canReview] = await Promise.all([
    loadItemLines(access, { scope: { kind: "plan", planKey }, itemIds, withPlans: true, includeDrawingPages: "quantities" }),
    reviewerRight(access),
  ]);
  return { ...page, canReview, names: await memberNames(access.context.supabase as unknown as Client, page.lines) };
}

/**
 * The comparison uses the table's line rules under the same member's read access, without drawing previews, profile
 * names or the review payload. Keep the table's limit per read distinct from the (larger) limit of the whole list.
 */
export async function readRetainedItemPage(projectId: string, offset: number): Promise<RetainedItemPage> {
  const access = await requireAffaireAccess(projectId, "read");
  const scope = { kind: "affaire" } as const;
  const [list, facets] = await Promise.all([latestList(access), readFacets(access, scope), reviewerRight(access)]);
  // A row can carry one reading per plan. Bound the raw reads as well, down to the old table's 100-poste page.
  const planCount = Math.max(1, facets.plans.length);
  const size = Math.max(100, Math.floor(ITEM_REVIEW_LIMITS.items / planCount));
  const total = list?.itemCount ?? 0;
  // Share the access, facets and revision checks for two reads. With many plans even 100 postes
  // can already carry more than a thousand readings. Keep those pages to a single read.
  const paired = offset + size < total && size * planCount <= ITEM_REVIEW_LIMITS.items;
  const limit = paired ? size * 2 : size;
  const seen = new Set<string>();
  const load = async (position: number) => {
    const rows = list ? await readRows(access, { scope, offset: position, limit: size }) : [];
    if (rows.length !== Math.min(size, total - position) || (position > 0 && !rows.length)
      || rows.some((row) => row.page_offset !== position || row.matching_items !== total)) {
      throw conflict("La liste des postes a changé pendant sa lecture. Rechargez la page.");
    }
    for (const row of rows) {
      if (seen.has(row.item_id)) throw conflict("La liste des postes a changé pendant sa lecture. Rechargez la page.");
      seen.add(row.item_id);
    }
    return rows;
  };
  // Page by UTF-8 bytes as well as by row count. Never separate a poste from its other locations.
  const page: RetainedItemPage = { projectId: access.project.id, list, offset, limit, rows: [] };
  let bytes = Buffer.byteLength(JSON.stringify({ ok: true, data: page }));
  // At most two chunks per source. Only one batch is enriched at a time.
  const append = async (rows: TableRow[]) => {
    const lines = buildItemLines(await tableRows(access, rows, scope, false, 2), { scope, plans: plansOf(facets) });
    for (const item of retainedItemsOf(lines, facets.locations)) {
      bytes += Buffer.byteLength(JSON.stringify(item)) + (page.rows.length ? 1 : 0);
      if (bytes > 3 * 1024 * 1024) {
        if (!page.rows.length) throw unprocessableEntity("Les quantités de ce poste dépassent la taille maximale d’une page.");
        page.limit = page.rows.length;
        return false;
      }
      page.rows.push(item);
    }
    return true;
  };

  const fits = await append(await load(offset));
  if (fits && paired) await append(await load(offset + size));
  await checkSectionRevision(access, list);
  return page;
}

/** A page of the table for any reader of the affaire; the gestures it offers are for its takeoff operators. */
export async function readAffaireItemTable(projectId: string, query: ItemTableQuery, detail = false,
  sectionFacet = false, options?: { includeDpgfReference?: boolean; includeProofPlanNames?: boolean; includeListOrigin?: boolean;
    includeGapUnit?: boolean; includeVerticalPart?: boolean; includeDrawingPages?: PageEvidence; includeGapVersion?: boolean; includeProofPlanRevisions?: boolean }):
  Promise<ItemTableResponse> {
  const access = await requireAffaireAccess(projectId, "read");
  const [{ list, origin: listOrigin }, facets, canReview] = await Promise.all([latestListRow(access), readFacets(access, query.scope),
    reviewerRight(access)]);
  // The list's DPGF fact needs only the list: read beside the rows, never before them, and awaited with the page's last
  // reads (a failure of an earlier read leaves it handled).
  const referenceRead = options?.includeDpgfReference ? hasDpgfReference(access, list) : undefined;
  referenceRead?.catch(() => undefined);
  const { filter, itemIds, checkRevision } = await sectionFilter(access, query.scope, list, facets, query.filter, sectionFacet);
  // The root sections go only to a client that asks for them: one from before this facet refuses a property it does
  // not know, and would keep showing a page it can no longer refresh.
  const knownFacets: ItemTableFacets = { states: facets.states, decisions: facets.decisions, families: facets.families,
    locations: facets.locations, plans: facets.plans };
  const byGap = filter.gap === "review";
  const input = { ...query, filter, itemIds, ...(byGap && {
    offset: 0, limit: ITEM_REVIEW_LIMITS.items + 1, focusItemId: null,
  }) };
  let rows = list ? await readRows(access, input) : [];
  // A page past the end (the filter shrank since the address was written) reads the first page.
  if (list && !rows.length && input.offset > 0) rows = await readRows(access, { ...input, offset: 0 });
  if (checkRevision) await checkSectionRevision(access, list);
  if (byGap) assertItemReadBound(rows, filter.gap);
  const plans = plansOf(facets);
  const matching = buildFilteredLines(await tableRows(access, rows, query.scope, options?.includeDrawingPages), query.scope, plans, filter);
  // Compare across units by relative magnitude. Keep the list order for ties and unquantifiable gaps last.
  if (byGap && query.gapOrder === "percent") {
    const magnitude = (line: ItemTableLine) => {
      const percent = comparableGap(line)?.percent;
      return percent == null ? -1 : Math.abs(percent);
    };
    matching.sort((a, b) => magnitude(b) - magnitude(a));
  }
  // The list revision alone does not change when a decision moves a line in or out of this queue.
  const gapVersion = byGap && options?.includeGapVersion
    ? createHash("sha256").update(JSON.stringify([list?.revisionId, query.scope, filter, query.gapOrder,
      matching.map(line => [line.itemId, line.gap, line.observed, line.retained, line.targets])])).digest("hex")
    : undefined;
  const focusIndex = byGap && query.focusItemId ? matching.findIndex((line) => line.itemId === query.focusItemId) : -1;
  const offset = byGap ? (focusIndex >= 0 ? Math.floor(focusIndex / query.limit) * query.limit
    : query.offset < matching.length ? query.offset : 0) : rows[0]?.page_offset ?? 0;
  const lines = byGap ? matching.slice(offset, offset + query.limit) : matching;
  const proofPlanRevisions: Record<string, string> | undefined = gapVersion && options?.includeProofPlanRevisions ? {} : undefined;
  const [detailPlans, names, proofPlanNames, referencePresent] = await Promise.all([
    detail && canReview && list && lines.some((line) => line.coverage.answered === 0)
      ? readFirstMeasurePlans(access.context, access.project.id) : plans,
    memberNames(access.context.supabase as unknown as Client, lines),
    (options?.includeProofPlanNames || proofPlanRevisions) ? itemProofPlanNames(access, rows, lines, proofPlanRevisions) : undefined,
    referenceRead,
  ]);
  return {
    projectId: access.project.id,
    canReview,
    list,
    ...(referencePresent !== undefined && { hasDpgfReference: referencePresent }),
    // Asked for by name: a tab still running the client from before it refuses a property it does not know.
    ...(options?.includeListOrigin && { listOrigin }),
    scope: query.scope,
    filter: query.filter,
    plans: detailPlans,
    facets: sectionFacet ? facets : knownFacets,
    page: { lines: lines.map((line) => forClient(line, { gapUnit: options?.includeGapUnit, verticalPart: options?.includeVerticalPart })),
      total: byGap ? matching.length : rows[0]?.matching_items ?? 0, offset, limit: query.limit,
      focusFound: byGap ? focusIndex >= 0 : rows[0]?.focus_found ?? false },
    names,
    ...(gapVersion && { gapVersion, proofPlanRevisions }),
    ...(proofPlanNames && { proofPlanNames }),
    observedAt: new Date().toISOString(),
  };
}

/**
 * A line in the shape a client from before `gap.unit` reads: its gap is a strict object of three properties, and one more
 * makes it refuse the whole answer. The unit goes only to a client that asks for it (`gapUnit=1`).
 */
function withoutGapUnit(line: ItemTableLine): ItemTableLine {
  return line.gap ? { ...line, gap: { quantity: line.gap.quantity, percent: line.gap.percent, requiresReview: line.gap.requiresReview } } : line;
}

/**
 * A line in the shape a client from before the vertical part reads (lot 2c): its line and its targets are strict objects.
 * Its total still counts the part; the part and its revision go only to a client that asks for them (`verticalPart=1`),
 * and a selection such a client freezes without the revision is stale on a poste that holds one.
 */
function withoutVerticalPart(line: ItemTableLine): ItemTableLine {
  if (!line.verticalPart && line.targets.verticalRevision === undefined) return line;
  const rest = { ...line, targets: { ...line.targets } };
  delete rest.verticalPart;
  delete rest.targets.verticalRevision;
  return rest;
}

function forClient(line: ItemTableLine, asked: { gapUnit?: boolean; verticalPart?: boolean }) {
  const shaped = asked.gapUnit ? line : withoutGapUnit(line);
  return asked.verticalPart ? shaped : withoutVerticalPart(shaped);
}

/** Whether the member may decide on the affaire's items (the table's `canReview`), asked by a reader of the affaire. */
export async function readItemReviewRight(projectId: string) {
  return reviewerRight(await requireAffaireAccess(projectId, "read"));
}

/** One item of the list on its own, outside any filter (a link of the radar, the detail of an item); null when absent. */
export async function readAffaireItemLine(projectId: string, itemId: string, detail = false, includeListOrigin = false,
  includeGapUnit = false, includeVerticalPart = false, includeDrawingPages: PageEvidence = false):
  Promise<ItemTableLineResponse | null> {
  const access = await requireAffaireAccess(projectId, "read");
  const [{ lines, plans, list, listOrigin }, canReview] = await Promise.all([
    loadItemLines(access, { scope: { kind: "affaire" }, itemIds: [itemId], withPlans: true, includeDrawingPages }),
    reviewerRight(access),
  ]);
  const [line] = lines;
  if (!line) return null;
  const detailPlans = detail && canReview && list && line.coverage.answered === 0 ? await readFirstMeasurePlans(access.context, access.project.id) : plans;
  return { projectId: access.project.id, canReview, line: forClient(line, { gapUnit: includeGapUnit, verticalPart: includeVerticalPart }),
    plans: detailPlans,
    ...(detail && { listRevisionId: list?.revisionId ?? null }),
    // Asked for by name: a tab still running the client from before it refuses a property it does not know.
    ...(includeListOrigin && { listOrigin }),
    names: await memberNames(access.context.supabase as unknown as Client, lines) };
}

/**
 * The frozen selection of a filter (every result, beyond the page shown) or of the items a member ticked: each item with
 * the revisions its command will name, the count and what each gesture may do with it. Above its bound it is refused.
 */
export async function freezeAffaireItemSelection(projectId: string, input: {
  entryPlans?: boolean;
  /** The part's revision in each target (lot 2c), for a client that names it back. */
  verticalPart?: boolean;
  scope: ItemTableScope;
  selection: { kind: "filter"; filter: ItemTableFilter } | { kind: "items"; itemIds: string[] };
}): Promise<ItemSelectionResponse> {
  const access = await requireAffaireAccess(projectId, "read");
  let filter = input.selection.kind === "filter" ? input.selection.filter : undefined;
  let itemIds = input.selection.kind === "items" ? input.selection.itemIds : undefined;
  let list: ItemList = null;
  let checkRevision = false;
  if (filter?.sections?.length) {
    const [current, facets] = await Promise.all([latestList(access), readFacets(access, input.scope)]);
    list = current;
    ({ filter, itemIds, checkRevision } = await sectionFilter(access, input.scope, list, facets, filter, false));
  }
  const rows = await readRows(access, { scope: input.scope, offset: 0, limit: ITEM_REVIEW_LIMITS.items + 1,
    filter, itemIds });
  if (checkRevision) await checkSectionRevision(access, list);
  // The Data API can cap the page at 1,000 rows. Check SQL's count before building any line.
  assertItemReadBound(rows, filter?.gap);
  try {
    const scopedRows = await tableRows(access, rows, input.scope);
    const lines = buildFilteredLines(scopedRows, input.scope, [], filter)
      .map((line) => input.verticalPart ? line : withoutVerticalPart(line));
    const frozen = freezeItemSelection(lines, input.selection.kind === "items" ? input.selection.itemIds : null);
    if (!input.entryPlans) return frozen;
    const totals = new Map(scopedRows.map(row => [row.item.id, input.scope.kind === "plan" ? row.wholeEntryFacts ?? null : row.entry]));
    const names = await memberNames(access.context.supabase as unknown as Client, lines,
      lines.flatMap(({ itemId }) => totals.get(itemId)?.actorId ?? []));
    return { ...frozen, items: frozen.items.map((item, index) => ({
      ...item, entryPlans: entryPlans(lines[index], names), wholeEntry: entryFacts(totals.get(item.itemId) ?? null, names),
    })) };
  } catch (error) {
    if (error instanceof RangeError) throw unprocessableEntity(error.message, undefined, "TAKEOFF_ITEM_SELECTION_TOO_LARGE");
    throw error;
  }
}

/** An instant as the database writes it, to the microsecond: what orders two journals. */
function instant(at: string) {
  return { at: Date.parse(at), micro: Number((/\.(\d+)/u.exec(at)?.[1] ?? "").padEnd(6, "0").slice(0, 6)) };
}

const isReviewEvent = (value: string): value is (typeof ITEM_HISTORY_EVENTS)[number] =>
  (ITEM_HISTORY_EVENTS as readonly string[]).includes(value);
const VERTICAL_EVENTS = { set: "vertical_set", updated: "vertical_updated", withdrawn: "vertical_withdrawn" } as const;

/** The newest rows of a poste's journal, by pages of the Data API: as many as a merged page needs. */
async function newestEvents<Row>(read: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: { message?: string } | null }>,
  needed: number) {
  const rows: Row[] = [];
  while (rows.length < needed) {
    const size = Math.min(ROWS_PER_READ * 2, needed - rows.length);
    const { data, error } = await read(rows.length, rows.length + size - 1);
    if (error) readFailure(error);
    rows.push(...data ?? []);
    if ((data ?? []).length < size) break;
  }
  return rows;
}

/**
 * The review history of one item: the journal's events of the line (takeoff_item_review_events), newest first, by pages,
 * read with the member's session under the affaire's read rule (the journal's own policy), with the authors' names. A
 * client that asks for it (`verticalPart`) gets the vertical part's journal merged in before the page is cut, in one total
 * order (time, journal, identifier), each event naming its journal; an earlier one, the review journal alone in its shape.
 */
export async function readAffaireItemHistory(projectId: string, itemId: string,
  page: { offset: number; limit: number; verticalPart?: boolean }): Promise<ItemHistoryResponse> {
  const access = await requireAffaireAccess(projectId, "read");
  const client = access.context.supabase as unknown as Client;
  const scoped = <T extends { eq: (column: string, value: string) => T }>(query: T) =>
    query.eq("tenant_id", access.context.tenantId).eq("project_id", access.project.id).eq("item_id", itemId);
  const reviewColumns = "id, event, plan_logical_id, takeoff_item_id, before, after, actor_id, at";
  let events: ItemHistoryEvent[];
  let hasMore: boolean;
  if (!page.verticalPart) {
    const { data, error } = await scoped(client.from("takeoff_item_review_events").select(reviewColumns))
      .order("id", { ascending: false }).range(page.offset, page.offset + page.limit);
    if (error) readFailure(error);
    const rows = data ?? [];
    events = rows.slice(0, page.limit).flatMap((row) => isReviewEvent(row.event) ? [{
      id: Number(row.id), event: row.event, planKey: row.plan_logical_id, takeoffItemId: row.takeoff_item_id,
      before: asRecord(row.before) ?? null, after: asRecord(row.after) ?? null, actorId: row.actor_id, at: row.at,
    }] : []);
    hasMore = rows.length > page.limit;
  } else {
    // Any event of a merged page is among the newest offset + limit + 1 of its own journal.
    const needed = page.offset + page.limit + 1;
    const [review, vertical] = await Promise.all([
      newestEvents((from, to) => scoped(client.from("takeoff_item_review_events").select(reviewColumns))
        .order("at", { ascending: false }).order("id", { ascending: false }).range(from, to), needed),
      newestEvents((from, to) => scoped(client.from("takeoff_item_vertical_part_events")
        .select("id, action, before, after, actor_id, at")).order("at", { ascending: false }).order("id", { ascending: false })
        .range(from, to), needed),
    ]);
    const merged: ItemHistoryEvent[] = [
      ...review.flatMap((row) => isReviewEvent(row.event) ? [{ id: Number(row.id), source: "review" as const, event: row.event,
        planKey: row.plan_logical_id, takeoffItemId: row.takeoff_item_id, before: asRecord(row.before) ?? null,
        after: asRecord(row.after) ?? null, actorId: row.actor_id, at: row.at }] : []),
      ...vertical.flatMap((row) => row.action in VERTICAL_EVENTS ? [{ id: Number(row.id), source: "vertical" as const,
        event: VERTICAL_EVENTS[row.action as keyof typeof VERTICAL_EVENTS], planKey: null, takeoffItemId: null,
        before: asRecord(row.before) ?? null, after: asRecord(row.after) ?? null, actorId: row.actor_id, at: row.at }] : []),
    ];
    merged.sort((left, right) => {
      const [a, b] = [instant(left.at), instant(right.at)];
      return b.at - a.at || b.micro - a.micro || (right.source ?? "").localeCompare(left.source ?? "") || right.id - left.id;
    });
    events = merged.slice(page.offset, page.offset + page.limit);
    hasMore = merged.length > page.offset + page.limit;
  }
  const people = [...new Set(events.map(({ actorId }) => actorId))];
  const names: Record<string, string> = {};
  if (people.length) {
    const { data: profiles, error: namesError } = await client.from("profiles").select("id, full_name").in("id", people);
    if (namesError) throw mapSupabaseError(namesError, "Impossible de lire les auteurs des décisions sur les postes.");
    for (const profile of profiles ?? []) if (profile.full_name?.trim()) names[profile.id] = profile.full_name.trim();
  }
  return { projectId: access.project.id, itemId, events, offset: page.offset, limit: page.limit, hasMore, names };
}

export { reviewerRight as itemReviewerRight };
