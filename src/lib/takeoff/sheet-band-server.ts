import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { forbidden, notFound, unprocessableEntity } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { PageAnchorsSchema, type PageAnchors } from "@/lib/takeoff/rules/registration";
import {
  bandCounts,
  bandDuplicates,
  bandDuplicatesSentence,
  bandOnSheets,
  bandPairKey,
  bandSheetsLabel,
  bandState,
  sheetBand,
  type BandDecision,
  type BandMark,
  type SheetFrame,
} from "@/lib/takeoff/sheet-band";
import {
  SHEET_BAND_REFUSALS,
  sheetBandCommandSchema,
  type SheetBandCommand,
  type SheetBandLevel,
  type SheetBandsView,
} from "@/lib/takeoff/sheet-band-contracts";
import type { Database } from "@/types/database";

/**
 * The common band of two sheets of one level, for a poste and one analysis (sheet-band.ts), with the member's session:
 * every row is read under its own read rule, and the two writers check the operator rule again under their locks.
 *
 * - The analysis is the launch of the reading shown (its takeoff's launch request): the sheets are the pages its takeoffs
 *   read for the poste (the poste's current answer on each plan), each with its level and zone as its vector reading
 *   gives them, its scale and its registration anchors. A reading without a launch request is its own analysis.
 * - The band is found again at each read; the member's decision applies only to the translation it was taken for.
 * - The doublons are the poste's retained count marks (takeoff_count_mark_attributions in state « retained »), on each
 *   sheet's page of evidence: the page's own size normalises them, and a page whose size is not the reading's (another
 *   frame) gives none.
 *
 * Nothing here reaches the estimate: the totals shown are what the member validates through the existing entry.
 */

type Client = SupabaseClient<Database>;
const clientOf = (access: AffaireAccess) => access.context.supabase as unknown as Client;

const READ_FAILURE = "Impossible de lire la bande commune des feuilles.";
const WRITE_FAILURE = "Impossible d’enregistrer la décision sur la bande commune.";
/** Values per `in` filter: identifiers of one analysis stay well under PostgREST's address budget. */
const CHUNK = 100;
/** Rows read per query: an analysis's answers, pages and marks for one poste stay far below. */
const ROWS = 5000;

const finite = z.number().finite();
const jobSchema = z.object({ id: z.string(), launch_request_id: z.string().nullable(), status: z.string() });
const answerSchema = z.object({ id: z.string(), job_id: z.string(), plan_file_id: z.string(), plan_logical_id: z.string(),
  plan_content_sha256: z.string(), searched_pages: z.array(z.number()), unreadable_pages: z.array(z.number()),
  replaces_answer_id: z.string().nullable() });
const vectorPageSchema = z.object({ id: z.string(), job_id: z.string(), plan_file_id: z.string().nullable(),
  source_file_name: z.string().nullable(), source_page: z.number(),
  location: z.object({ level: z.string().nullable().optional(), zone: z.string().nullable().optional() }).nullable(),
  denominator: finite.positive().nullable(), size: z.tuple([finite, finite]).nullable() });
const countPageSchema = z.object({ id: z.string(), page: z.number(), width: z.coerce.number(), height: z.coerce.number(),
  plan_logical_id: z.string(), plan_content_sha256: z.string() });
const markSchema = z.object({ id: z.string(), page_id: z.string(), x: z.coerce.number(), y: z.coerce.number() });
const decisionSchema = z.object({ first_plan_logical_id: z.string(), first_plan_content_sha256: z.string(), first_page: z.number(),
  second_plan_logical_id: z.string(), second_plan_content_sha256: z.string(), second_page: z.number(),
  decision: z.enum(["confirmed", "rejected"]), dx: z.coerce.number(), dy: z.coerce.number() });

/** Rows of `table` whose `column` is one of `values`, read by chunks. */
async function selectIn(client: Client, table: string, columns: string, column: string, values: readonly string[],
  filters: Record<string, string> = {}) {
  const rows: unknown[] = [];
  const unique = [...new Set(values)];
  for (let start = 0; start < unique.length; start += CHUNK) {
    let query = client.from(table as never).select(columns as never).in(column as never, unique.slice(start, start + CHUNK) as never);
    for (const [key, value] of Object.entries(filters)) query = query.eq(key as never, value as never);
    const { data, error } = await query.limit(ROWS);
    if (error) throw mapSupabaseError(error as never, READ_FAILURE);
    rows.push(...((data ?? []) as unknown[]));
  }
  return rows;
}

const parsed = <T>(schema: z.ZodType<T>, rows: readonly unknown[]) => rows.flatMap((row) => {
  const value = schema.safeParse(row);
  return value.success ? [value.data] : [];
});

/** The operator rule of the writers (private.can_access_takeoff_scope with write), for what the screen offers. */
function canEdit(access: AffaireAccess) {
  const { context, project } = access;
  return !project.is_archived && (context.tenantRole === "admin" || (context.tenantRole === "engineer" && project.user_id === context.userId));
}

type Sheet = {
  key: string; planLogicalId: string; planContentSha256: string; page: number; name: string; level: string; zone: string | null;
  jobId: string; answerId: string; vectorPageId: string; frame: SheetFrame;
};

const sheetKey = (planLogicalId: string, sha: string, page: number) => `${planLogicalId}|${sha}|${page}`;
const text = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
/** The writers' order of two sheets: logical identity, digest, then page (as numbers). */
const byKey = (left: Sheet, right: Sheet) => text(left.planLogicalId, right.planLogicalId)
  || text(left.planContentSha256, right.planContentSha256) || left.page - right.page;
/** Two sizes of one page, to a thousandth (the counted marks' rule). */
const close = (a: number, b: number) => Math.abs(a - b) <= 0.001 * Math.max(a, b);

export async function readSheetBands(projectId: string, input: { itemId: string; jobId: string }): Promise<SheetBandsView> {
  const access = await requireAffaireAccess(projectId, "read");
  const client = clientOf(access);
  const { tenantId } = access.context;
  const project = access.project.id;
  const empty: SheetBandsView = { canEdit: canEdit(access), levels: [] };

  const [shown] = parsed(jobSchema, await selectIn(client, "takeoff_jobs", "id, launch_request_id, status", "id", [input.jobId],
    { tenant_id: tenantId, project_id: project }));
  if (!shown) throw notFound("Lecture introuvable dans cette affaire.");
  const jobs = shown.launch_request_id
    ? parsed(jobSchema, await selectIn(client, "takeoff_jobs", "id, launch_request_id, status", "launch_request_id",
      [shown.launch_request_id], { tenant_id: tenantId, project_id: project }))
    : [shown];
  const jobIds = jobs.filter((job) => job.status === "completed" || job.status === "applied").map((job) => job.id);
  if (jobIds.length < 2) return empty;

  // The poste's current answer on each plan of the analysis (an answer another one replaces is not current).
  const answers = parsed(answerSchema, await selectIn(client, "takeoff_item_answers",
    "id, job_id, plan_file_id, plan_logical_id, plan_content_sha256, searched_pages, unreadable_pages, replaces_answer_id",
    "job_id", jobIds, { tenant_id: tenantId, project_id: project, item_id: input.itemId }));
  const replaced = new Set(answers.flatMap((answer) => (answer.replaces_answer_id ? [answer.replaces_answer_id] : [])));
  const current = answers.filter((answer) => !replaced.has(answer.id));
  const pages = parsed(vectorPageSchema, await selectIn(client, "takeoff_vector_pages",
    "id, job_id, plan_file_id, source_file_name, source_page, location:reading->location, denominator:reading->scale->denominator, "
    + "size:reading->size_pt", "job_id", jobIds, { tenant_id: tenantId }));
  const sheets: Sheet[] = [];
  for (const page of pages) {
    const answer = current.find((entry) => entry.job_id === page.job_id && entry.plan_file_id === page.plan_file_id
      && (entry.searched_pages.includes(page.source_page) || entry.unreadable_pages.includes(page.source_page)));
    const level = page.location?.level?.trim();
    if (!answer || !level || !page.denominator || !page.size) continue;
    sheets.push({
      key: sheetKey(answer.plan_logical_id, answer.plan_content_sha256, page.source_page),
      planLogicalId: answer.plan_logical_id, planContentSha256: answer.plan_content_sha256, page: page.source_page,
      name: (page.source_file_name ?? "Plan").replace(/\.pdf$/i, "").replace(/\s*\(\d+\)$/, ""),
      level, zone: page.location?.zone?.trim() || null, jobId: page.job_id, answerId: answer.id, vectorPageId: page.id,
      frame: { width: page.size[0], height: page.size[1], denominator: page.denominator },
    });
  }
  // One sheet per page of a copy (the latest reading of it in the analysis has the same anchors).
  const unique = [...new Map(sheets.sort(byKey).map((sheet) => [sheet.key, sheet])).values()];
  const levels = new Map<string, Sheet[]>();
  for (const sheet of unique) levels.set(sheet.level, [...(levels.get(sheet.level) ?? []), sheet]);
  const paired = [...levels.values()].filter((list) => list.length >= 2).flat();
  if (!paired.length) return empty;

  const anchorRows = await selectIn(client, "takeoff_vector_pages", "id, rule_anchors", "id", paired.map((sheet) => sheet.vectorPageId),
    { tenant_id: tenantId });
  const anchors = new Map<string, PageAnchors>(anchorRows.flatMap((row) => {
    const value = PageAnchorsSchema.safeParse((row as { rule_anchors?: unknown }).rule_anchors);
    return value.success ? [[(row as { id: string }).id, value.data] as const] : [];
  }));

  const decisions = parsed(decisionSchema, await selectIn(client, "takeoff_sheet_band_decisions",
    "first_plan_logical_id, first_plan_content_sha256, first_page, second_plan_logical_id, second_plan_content_sha256, second_page, "
    + "decision, dx, dy", "first_plan_logical_id", paired.map((sheet) => sheet.planLogicalId), { tenant_id: tenantId, project_id: project }));
  const decisionOf = (first: Sheet, second: Sheet): BandDecision | null => {
    const found = decisions.find((entry) => sheetKey(entry.first_plan_logical_id, entry.first_plan_content_sha256, entry.first_page) === first.key
      && sheetKey(entry.second_plan_logical_id, entry.second_plan_content_sha256, entry.second_page) === second.key);
    return found ? { decision: found.decision, dx: found.dx, dy: found.dy } : null;
  };

  const marks = await readRetainedMarks(client, tenantId, project, paired);
  const markIds = [...marks.values()].flat().map((mark) => mark.id);
  const distinctRows = markIds.length ? [
    ...await selectIn(client, "takeoff_sheet_band_distinct_marks", "mark_id, other_mark_id", "mark_id", markIds, { tenant_id: tenantId }),
    ...await selectIn(client, "takeoff_sheet_band_distinct_marks", "mark_id, other_mark_id", "other_mark_id", markIds, { tenant_id: tenantId }),
  ] : [];
  const distinct = new Set(distinctRows.map((row) => {
    const { mark_id, other_mark_id } = row as { mark_id: string; other_mark_id: string };
    return bandPairKey(mark_id, other_mark_id);
  }));

  const result: SheetBandLevel[] = [];
  for (const [level, list] of [...levels].sort(([left], [right]) => text(left, right))) {
    for (const [index, first] of list.entries()) {
      for (const second of list.slice(index + 1)) {
        result.push(levelBand(level, first, second, anchors, decisionOf(first, second), marks, distinct));
      }
    }
  }
  return { canEdit: canEdit(access), levels: result };
}

/** The poste's retained marks on each sheet, normalised on its page of evidence; a page of another size gives none. */
async function readRetainedMarks(client: Client, tenantId: string, project: string, sheets: readonly Sheet[]) {
  const marks = new Map<string, BandMark[]>(sheets.map((sheet) => [sheet.key, []]));
  const attributions = await selectIn(client, "takeoff_count_mark_attributions", "mark_id, answer_id, page_id", "answer_id",
    sheets.map((sheet) => sheet.answerId), { tenant_id: tenantId, project_id: project, state: "retained" });
  const rows = attributions as Array<{ mark_id: string; answer_id: string; page_id: string }>;
  if (!rows.length) return marks;
  const countPages = new Map(parsed(countPageSchema, await selectIn(client, "takeoff_count_pages",
    "id, page, width, height, plan_logical_id, plan_content_sha256", "id", rows.map((row) => row.page_id), { tenant_id: tenantId }))
    .map((page) => [page.id, page]));
  const placed = new Map(parsed(markSchema, await selectIn(client, "takeoff_count_marks", "id, page_id, x, y", "id",
    rows.map((row) => row.mark_id), { tenant_id: tenantId })).map((mark) => [mark.id, mark]));
  for (const row of rows) {
    const page = countPages.get(row.page_id);
    const mark = placed.get(row.mark_id);
    const sheet = sheets.find((entry) => entry.answerId === row.answer_id && page
      && entry.key === sheetKey(page.plan_logical_id, page.plan_content_sha256, page.page));
    if (!page || !mark || !sheet || !close(page.width, sheet.frame.width) || !close(page.height, sheet.frame.height)) continue;
    marks.get(sheet.key)?.push({ id: mark.id, x: mark.x, y: mark.y });
  }
  return marks;
}

function levelBand(level: string, first: Sheet, second: Sheet, anchors: ReadonlyMap<string, PageAnchors>, decision: BandDecision | null,
  marks: ReadonlyMap<string, BandMark[]>, distinct: ReadonlySet<string>): SheetBandLevel {
  const firstAnchors = anchors.get(first.vectorPageId);
  const secondAnchors = anchors.get(second.vectorPageId);
  const band = firstAnchors && secondAnchors ? sheetBand(firstAnchors, secondAnchors) : { status: "unregistered" as const, reason: "no_anchor" as const };
  const state = bandState(band, decision);
  const firstMarks = marks.get(first.key) ?? [];
  const secondMarks = marks.get(second.key) ?? [];
  const label = bandSheetsLabel(first, second);
  const sheetOf = (sheet: Sheet, retained: number) => ({ planLogicalId: sheet.planLogicalId, planContentSha256: sheet.planContentSha256,
    page: sheet.page, name: sheet.name, zone: sheet.zone, jobId: sheet.jobId, answerId: sheet.answerId, retained });
  const retained = firstMarks.length + secondMarks.length;
  const base = { level, label, first: sheetOf(first, firstMarks.length), second: sheetOf(second, secondMarks.length), retained };
  if (band.status !== "registered" && band.status !== "proposed") {
    return { ...base, status: band.status, state, translation: band.status === "same_view" ? { dx: band.dx, dy: band.dy } : null,
      band: null, width_m: null, shown: null, pairs: [], duplicates: 0, counted: retained, sentence: null };
  }
  const found = bandDuplicates({ band: band.band, dx: band.dx, dy: band.dy, reference: first.frame, other: second.frame,
    referenceMarks: firstMarks, otherMarks: secondMarks, distinct });
  const at = (list: readonly BandMark[], id: string) => {
    const mark = list.find((entry) => entry.id === id) as BandMark;
    return { markId: mark.id, x: mark.x, y: mark.y };
  };
  const pairs = found.map((pair) => ({ first: at(firstMarks, pair.reference), second: at(secondMarks, pair.other),
    distance_m: pair.distance_m, distinct: pair.distinct }));
  const duplicates = bandCounts(state) ? pairs.filter((pair) => !pair.distinct).length : 0;
  const shown = bandOnSheets(band.band, band.dx, band.dy, first.frame, second.frame);
  return {
    ...base, status: band.status, state, translation: { dx: band.dx, dy: band.dy }, band: band.band,
    width_m: Math.round((band.band[2] - band.band[0]) * 100) / 100,
    shown: { first: shown.reference, second: shown.other },
    pairs, duplicates, counted: retained - duplicates, sentence: bandDuplicatesSentence(duplicates, label),
  };
}

function refusal(message: string) {
  const code = (Object.keys(SHEET_BAND_REFUSALS) as Array<keyof typeof SHEET_BAND_REFUSALS>).find((key) => message.includes(key));
  if (!code) return null;
  const text = SHEET_BAND_REFUSALS[code];
  if (code === "TAKEOFF_SHEET_BAND_FORBIDDEN") return forbidden(text, undefined, code);
  if (code === "TAKEOFF_SHEET_BAND_NOT_FOUND") return notFound(text, undefined, code);
  return unprocessableEntity(text, undefined, code);
}

/** The member's word: a band confirmed, refused or cleared; two marks kept apart or joined again. */
export async function decideSheetBand(projectId: string, input: unknown): Promise<{ done: true }> {
  await getAuthenticatedTakeoffContext();
  const command = sheetBandCommandSchema.safeParse(input);
  if (!command.success) {
    const issue = command.error.issues.find((entry) => entry.code === "custom");
    throw unprocessableEntity(issue?.message ?? SHEET_BAND_REFUSALS.TAKEOFF_SHEET_BAND_INVALID, undefined, "TAKEOFF_SHEET_BAND_INVALID");
  }
  const access = await requireAffaireAccess(projectId, "read");
  if (!canEdit(access)) throw forbidden(SHEET_BAND_REFUSALS.TAKEOFF_SHEET_BAND_FORBIDDEN, undefined, "TAKEOFF_SHEET_BAND_FORBIDDEN");
  const { error } = await call(clientOf(access), access.project.id, command.data);
  if (error) throw refusal(error.message) ?? mapSupabaseError(error as never, WRITE_FAILURE);
  return { done: true };
}

function call(client: Client, project: string, command: SheetBandCommand) {
  if (command.kind === "distinct") {
    return client.rpc("separate_takeoff_band_marks" as never, { p_project_id: project, p_mark_id: command.markId,
      p_other_mark_id: command.otherMarkId, p_distinct: command.distinct } as never);
  }
  const ref = (sheet: typeof command.first) => ({ plan_logical_id: sheet.planLogicalId, plan_content_sha256: sheet.planContentSha256,
    page: sheet.page });
  return client.rpc("decide_takeoff_sheet_band" as never, { p_project_id: project, p_first: ref(command.first),
    p_second: ref(command.second), p_decision: command.decision, p_dx: command.translation?.dx ?? null,
    p_dy: command.translation?.dy ?? null, p_band: command.band } as never);
}
