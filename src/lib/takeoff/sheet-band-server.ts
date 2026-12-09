import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { forbidden, notFound, unprocessableEntity } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { anchorsReadable, PageAnchorsSchema, pageAnchors, type PageAnchors } from "@/lib/takeoff/rules/registration";
import {
  bandCounts,
  bandDuplicates,
  bandDuplicatesSentence,
  bandOnSheets,
  bandPairKey,
  bandSheetsLabel,
  bandState,
  levelDuplicates,
  sheetBand,
  type BandDecision,
  type BandMark,
  type SheetBand,
  type SheetFrame,
} from "@/lib/takeoff/sheet-band";
import { writeSheetBandAnchors } from "@/lib/takeoff/sheet-band-anchors-server";
import {
  SHEET_BAND_REFUSALS,
  sheetBandCommandSchema,
  type SheetBandCommand,
  type SheetBandEntry,
  type SheetBandLevel,
  type SheetBandsView,
} from "@/lib/takeoff/sheet-band-contracts";
import { isClassified } from "@/lib/takeoff/vectors/classify";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { readAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";
import type { Database } from "@/types/database";

/**
 * The common band of the sheets of one level, for a poste and one analysis (sheet-band.ts), with the member's session:
 * every row is read under its own read rule, and the writers check the operator rule again under their locks.
 *
 * - The analysis is the launch of the reading shown (its takeoff's launch request): the sheets are the pages its takeoffs
 *   read for the poste (the poste's current answer on each plan), each with its scale, its registration anchors (its
 *   rule_anchors, else those only the band reads) and its place: plan set, building (the plan's location, when the
 *   member set it), level and zone. A reading without a launch request is its own analysis: one PDF holding both zones
 *   is not paired (unsupported).
 * - Sheets are paired within one plan set, building and level. Two sheets reading the same zone are never paired; a pair
 *   whose zones or building are not read is ambiguous: its band is only proposed, for the member to confirm.
 * - The band is found again at each read (registrations cached by their two anchor sets); the member's decision applies
 *   only to the copies and the translation it was taken for, and a refusal is never overturned by itself.
 * - The doublons are the poste's retained count marks (takeoff_count_mark_attributions in state « retained »), on each
 *   sheet's page of evidence: the page's own size normalises them, and a page whose size is not the reading's gives none.
 *   Across a level's bands, each mark is deducted at most once (levelDuplicates).
 *
 * Nothing here reaches the estimate: the total shown says what is to deduct; the poste's quantity and its send are unchanged.
 */

type Client = SupabaseClient<Database>;
const clientOf = (access: AffaireAccess) => access.context.supabase as unknown as Client;

const READ_FAILURE = "Impossible de lire la bande commune des feuilles.";
const WRITE_FAILURE = "Impossible d’enregistrer la décision sur la bande commune.";
/** Values per `in` filter: identifiers of one analysis stay well under PostgREST's address budget. */
const CHUNK = 100;
/** Rows read per query: an analysis's answers, pages and marks for one poste stay far below. */
const ROWS = 5000;
/** Sheets recomputed by one ask: a level's two to four sheets (each one a PDF read, for free, on the server). */
const RECOMPUTE_AT_MOST = 4;

const finite = z.number().finite();
const jobSchema = z.object({ id: z.string(), launch_request_id: z.string().nullable(), plan_set_id: z.string().nullable(), status: z.string() });
const answerSchema = z.object({ id: z.string(), job_id: z.string(), plan_file_id: z.string(), plan_logical_id: z.string(),
  plan_content_sha256: z.string(), searched_pages: z.array(z.number()), unreadable_pages: z.array(z.number()),
  replaces_answer_id: z.string().nullable() });
const vectorPageSchema = z.object({ id: z.string(), job_id: z.string(), plan_file_id: z.string().nullable(),
  source_file_name: z.string().nullable(), source_page: z.number(),
  location: z.object({ level: z.string().nullable().optional(), zone: z.string().nullable().optional() }).nullable(),
  denominator: finite.positive().nullable(), size: z.tuple([finite, finite]).nullable(), has_anchors: z.boolean().nullable().optional() });
const locationSchema = z.object({ plan_file_id: z.string(), content_hash: z.string(), revision: z.number(),
  building: z.string().nullable(), level: z.string().nullable() });
const countPageSchema = z.object({ id: z.string(), page: z.number(), width: z.coerce.number(), height: z.coerce.number(),
  plan_logical_id: z.string(), plan_content_sha256: z.string() });
const markSchema = z.object({ id: z.string(), page_id: z.string(), x: z.coerce.number(), y: z.coerce.number() });
const decisionSchema = z.object({ first_plan_logical_id: z.string(), first_plan_content_sha256: z.string(), first_page: z.number(),
  second_plan_logical_id: z.string(), second_plan_content_sha256: z.string(), second_page: z.number(),
  decision: z.enum(["confirmed", "rejected"]), dx: z.coerce.number(), dy: z.coerce.number(), decided_at: z.string() });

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
  key: string; planLogicalId: string; planContentSha256: string; planFileId: string; page: number; name: string;
  group: string; level: string; building: string | null; zone: string | null; jobId: string; answerId: string; vectorPageId: string;
  frame: SheetFrame; ruleAnchors: boolean;
};

const sheetKey = (planLogicalId: string, sha: string, page: number) => `${planLogicalId}|${sha}|${page}`;
const text = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
/** The writers' order of two sheets: logical identity, digest, then page (as numbers). */
const byKey = (left: Sheet, right: Sheet) => text(left.planLogicalId, right.planLogicalId)
  || text(left.planContentSha256, right.planContentSha256) || left.page - right.page;
/** Two sizes of one page, to a thousandth (the counted marks' rule). */
const close = (a: number, b: number) => Math.abs(a - b) <= 0.001 * Math.max(a, b);

/** The sheets an analysis read for a poste, grouped by plan set, building and level (groups of one sheet left out). */
async function analysisSheets(client: Client, tenantId: string, project: string, input: { itemId: string; jobId: string }) {
  const [shown] = parsed(jobSchema, await selectIn(client, "takeoff_jobs", "id, launch_request_id, plan_set_id, status", "id", [input.jobId],
    { tenant_id: tenantId, project_id: project }));
  if (!shown) throw notFound("Lecture introuvable dans cette affaire.");
  const jobs = shown.launch_request_id
    ? parsed(jobSchema, await selectIn(client, "takeoff_jobs", "id, launch_request_id, plan_set_id, status", "launch_request_id",
      [shown.launch_request_id], { tenant_id: tenantId, project_id: project }))
    : [shown];
  const live = jobs.filter((job) => job.status === "completed" || job.status === "applied");
  if (live.length < 2) return new Map<string, Sheet[]>();
  const planSets = new Map(live.map((job) => [job.id, job.plan_set_id]));
  const jobIds = live.map((job) => job.id);

  // The poste's current answer on each plan of the analysis (an answer another one replaces is not current).
  const answers = parsed(answerSchema, await selectIn(client, "takeoff_item_answers",
    "id, job_id, plan_file_id, plan_logical_id, plan_content_sha256, searched_pages, unreadable_pages, replaces_answer_id",
    "job_id", jobIds, { tenant_id: tenantId, project_id: project, item_id: input.itemId }));
  const replaced = new Set(answers.flatMap((answer) => (answer.replaces_answer_id ? [answer.replaces_answer_id] : [])));
  const current = answers.filter((answer) => !replaced.has(answer.id));
  const pages = parsed(vectorPageSchema, await selectIn(client, "takeoff_vector_pages",
    "id, job_id, plan_file_id, source_file_name, source_page, location:reading->location, denominator:reading->scale->denominator, "
    + "size:reading->size_pt, has_anchors:rule_anchors->version", "job_id", jobIds, { tenant_id: tenantId }).then((rows) =>
    rows.map((row) => ({ ...(row as object), has_anchors: (row as { has_anchors?: unknown }).has_anchors != null }))));
  // The building (and level) the member set for each plan copy, when set.
  const locations = parsed(locationSchema, await selectIn(client, "takeoff_plan_locations",
    "plan_file_id, content_hash, revision, building, level", "plan_file_id", current.map((answer) => answer.plan_file_id),
    { tenant_id: tenantId, project_id: project }));
  const locationOf = (fileId: string, sha: string) => locations.filter((entry) => entry.plan_file_id === fileId && entry.content_hash === sha)
    .sort((left, right) => right.revision - left.revision)[0] ?? null;

  const sheets: Sheet[] = [];
  for (const page of pages) {
    const answer = current.find((entry) => entry.job_id === page.job_id && entry.plan_file_id === page.plan_file_id
      && (entry.searched_pages.includes(page.source_page) || entry.unreadable_pages.includes(page.source_page)));
    if (!answer || !page.denominator || !page.size) continue;
    const location = locationOf(answer.plan_file_id, answer.plan_content_sha256);
    const level = location?.level?.trim() || page.location?.level?.trim();
    if (!level) continue;
    const building = location?.building?.trim() || null;
    sheets.push({
      key: sheetKey(answer.plan_logical_id, answer.plan_content_sha256, page.source_page),
      planLogicalId: answer.plan_logical_id, planContentSha256: answer.plan_content_sha256, planFileId: answer.plan_file_id,
      page: page.source_page, name: (page.source_file_name ?? "Plan").replace(/\.pdf$/i, "").replace(/\s*\(\d+\)$/, ""),
      group: JSON.stringify([planSets.get(page.job_id) ?? null, building, level]), level, building,
      zone: page.location?.zone?.trim() || null, jobId: page.job_id, answerId: answer.id, vectorPageId: page.id,
      frame: { width: page.size[0], height: page.size[1], denominator: page.denominator }, ruleAnchors: page.has_anchors === true,
    });
  }
  // One sheet per page of a copy.
  const unique = [...new Map(sheets.sort(byKey).map((sheet) => [sheet.key, sheet])).values()];
  const groups = new Map<string, Sheet[]>();
  for (const sheet of unique) groups.set(sheet.group, [...(groups.get(sheet.group) ?? []), sheet]);
  for (const [group, list] of groups) if (list.length < 2) groups.delete(group);
  return groups;
}

/**
 * A sheet whose recompute found no text to register (a scan): stored as empty anchors with this mark, so that a later tap
 * skips it instead of reading its PDF again.
 */
const SCAN_MARK = { version: 1, texts: [], lines: [], scan: true } as const;

/** Each sheet's anchors: its rule_anchors, else those only the band reads; `scans`: sheets recorded as scans. */
async function readAnchors(client: Client, tenantId: string, sheets: readonly Sheet[]) {
  const anchors = new Map<string, PageAnchors>() as Map<string, PageAnchors> & { scans?: Set<string> };
  const scans = new Set<string>();
  anchors.scans = scans;
  const ruled = sheets.filter((sheet) => sheet.ruleAnchors).map((sheet) => sheet.vectorPageId);
  for (const row of ruled.length ? await selectIn(client, "takeoff_vector_pages", "id, rule_anchors", "id", ruled, { tenant_id: tenantId }) : []) {
    const value = PageAnchorsSchema.safeParse((row as { rule_anchors?: unknown }).rule_anchors);
    if (value.success) anchors.set((row as { id: string }).id, value.data);
  }
  const others = sheets.filter((sheet) => !anchors.has(sheet.vectorPageId)).map((sheet) => sheet.vectorPageId);
  for (const row of others.length ? await selectIn(client, "takeoff_sheet_band_anchors", "vector_page_id, anchors", "vector_page_id", others,
    { tenant_id: tenantId }) : []) {
    const stored = (row as { anchors?: unknown }).anchors;
    const id = (row as { vector_page_id: string }).vector_page_id;
    if ((stored as { scan?: unknown } | null)?.scan === true) {
      scans.add(id);
      continue;
    }
    const value = PageAnchorsSchema.safeParse(stored);
    if (value.success) anchors.set(id, value.data);
  }
  return anchors;
}

// Registrations by their two anchor sets: a save of the marks reads the bands again without registering anew.
const CACHED_AT_MOST = 256;
const registrations = new Map<string, SheetBand>();
const digest = (anchors: PageAnchors) => createHash("sha256").update(JSON.stringify(anchors)).digest("hex");
function cachedBand(first: PageAnchors, second: PageAnchors) {
  const key = `${digest(first)}|${digest(second)}`;
  const known = registrations.get(key);
  if (known) {
    registrations.delete(key);
    registrations.set(key, known);
    return known;
  }
  const band = sheetBand(first, second);
  registrations.set(key, band);
  if (registrations.size > CACHED_AT_MOST) registrations.delete(registrations.keys().next().value as string);
  return band;
}

export async function readSheetBands(projectId: string, input: { itemId: string; jobId: string }): Promise<SheetBandsView> {
  const access = await requireAffaireAccess(projectId, "read");
  const client = clientOf(access);
  const { tenantId } = access.context;
  const project = access.project.id;
  const groups = await analysisSheets(client, tenantId, project, input);
  const paired = [...groups.values()].flat();
  if (!paired.length) return { canEdit: canEdit(access), levels: [] };

  const anchors = await readAnchors(client, tenantId, paired);
  const decisions = parsed(decisionSchema, await selectIn(client, "takeoff_sheet_band_decisions",
    "first_plan_logical_id, first_plan_content_sha256, first_page, second_plan_logical_id, second_plan_content_sha256, second_page, "
    + "decision, dx, dy, decided_at", "first_plan_logical_id", paired.map((sheet) => sheet.planLogicalId), { tenant_id: tenantId, project_id: project }));
  // The member's latest word on the pair: given for these copies, else for an earlier copy of either sheet (same plan, page).
  const decisionOf = (first: Sheet, second: Sheet): BandDecision | null => {
    const samePair = decisions.filter((entry) => entry.first_plan_logical_id === first.planLogicalId && entry.first_page === first.page
      && entry.second_plan_logical_id === second.planLogicalId && entry.second_page === second.page)
      .sort((left, right) => text(right.decided_at, left.decided_at));
    const exact = samePair.find((entry) => entry.first_plan_content_sha256 === first.planContentSha256
      && entry.second_plan_content_sha256 === second.planContentSha256);
    const found = exact ?? samePair[0];
    return found ? { decision: found.decision, dx: found.dx, dy: found.dy, exact: found === exact } : null;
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

  const levels: SheetBandLevel[] = [];
  for (const list of [...groups.values()].sort((left, right) => text(left[0].group, right[0].group))) {
    levels.push(levelBands(list, anchors, decisionOf, marks, distinct));
  }
  return { canEdit: canEdit(access), levels };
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

function levelBands(list: readonly Sheet[], anchors: ReadonlyMap<string, PageAnchors> & { scans?: ReadonlySet<string> },
  decisionOf: (first: Sheet, second: Sheet) => BandDecision | null, marks: ReadonlyMap<string, BandMark[]>,
  distinct: ReadonlySet<string>): SheetBandLevel {
  const scans = anchors.scans ?? new Set<string>();
  const sheetOf = (sheet: Sheet) => ({ planLogicalId: sheet.planLogicalId, planContentSha256: sheet.planContentSha256,
    page: sheet.page, name: sheet.name, zone: sheet.zone, jobId: sheet.jobId, answerId: sheet.answerId,
    retained: marks.get(sheet.key)?.length ?? 0, missingAnchors: !anchors.has(sheet.vectorPageId) && !scans.has(sheet.vectorPageId),
    scan: scans.has(sheet.vectorPageId) });
  const at = (sheet: Sheet, id: string) => {
    const mark = (marks.get(sheet.key) ?? []).find((entry) => entry.id === id) as BandMark;
    return { markId: mark.id, x: mark.x, y: mark.y };
  };
  const found: Array<{ entry: Omit<SheetBandEntry, "pairs">; first: Sheet; second: Sheet;
    pairs: ReturnType<typeof bandDuplicates>; counts: boolean }> = [];
  for (const [index, first] of list.entries()) {
    for (const second of list.slice(index + 1)) {
      // Two sheets reading the same zone are two views of one zone (two networks, a revision): never a band.
      if (first.zone && second.zone && first.zone === second.zone) continue;
      const [firstAnchors, secondAnchors] = [anchors.get(first.vectorPageId), anchors.get(second.vectorPageId)];
      const band: SheetBand = firstAnchors && secondAnchors ? cachedBand(firstAnchors, secondAnchors)
        : { status: "unregistered", reason: "no_anchor" };
      const ambiguous = !first.zone || !second.zone || !first.building || !second.building;
      const state = bandState(band, decisionOf(first, second), { ambiguous });
      const base = { first: sheetOf(first), second: sheetOf(second), label: bandSheetsLabel(first, second), state };
      if (band.status !== "registered" && band.status !== "proposed") {
        found.push({ first, second, pairs: [], counts: false, entry: { ...base, status: band.status,
          reason: band.status === "unregistered" ? band.reason : null,
          translation: band.status === "same_view" ? { dx: band.dx, dy: band.dy } : null, band: null, width_m: null, shown: null } });
        continue;
      }
      const shown = bandOnSheets(band.band, band.dx, band.dy, first.frame, second.frame);
      found.push({ first, second, counts: bandCounts(state),
        pairs: bandDuplicates({ band: band.band, dx: band.dx, dy: band.dy, reference: first.frame, other: second.frame,
          referenceMarks: marks.get(first.key) ?? [], otherMarks: marks.get(second.key) ?? [], distinct }),
        entry: { ...base, status: band.status, reason: null, translation: { dx: band.dx, dy: band.dy }, band: band.band,
          width_m: Math.round((band.band[2] - band.band[0]) * 100) / 100, shown: { first: shown.reference, second: shown.other } } });
    }
  }
  const counted = levelDuplicates(found.filter((entry) => entry.counts).flatMap((entry) => entry.pairs.filter((pair) => !pair.distinct)));
  const bands = found.map(({ entry, first, second, pairs, counts }): SheetBandEntry => ({ ...entry,
    pairs: pairs.map((pair) => ({ first: at(first, pair.reference), second: at(second, pair.other), distance_m: pair.distance_m,
      distinct: pair.distinct, counted: counts && !pair.distinct && counted.has(bandPairKey(pair.reference, pair.other)) })) }));
  const label = bandSheetsLabel(...list);
  return { level: list[0].level, building: list[0].building, label, sheets: list.map(sheetOf), bands,
    retained: list.reduce((sum, sheet) => sum + (marks.get(sheet.key)?.length ?? 0), 0), duplicates: counted.size,
    sentence: bandDuplicatesSentence(counted.size, label) };
}

function refusal(message: string) {
  const code = (Object.keys(SHEET_BAND_REFUSALS) as Array<keyof typeof SHEET_BAND_REFUSALS>).find((key) => message.includes(key));
  if (!code) return null;
  const words = SHEET_BAND_REFUSALS[code];
  if (code === "TAKEOFF_SHEET_BAND_FORBIDDEN") return forbidden(words, undefined, code);
  if (code === "TAKEOFF_SHEET_BAND_NOT_FOUND") return notFound(words, undefined, code);
  return unprocessableEntity(words, undefined, code);
}

/**
 * The member's word: a band confirmed, refused or cleared; two marks kept apart or joined again; or the anchors the band
 * lacks recomputed, for free, from the attested PDFs of the reading's level.
 */
export async function decideSheetBand(projectId: string, input: unknown): Promise<{ done: true; computed?: number; unreadable?: number }> {
  await getAuthenticatedTakeoffContext();
  const command = sheetBandCommandSchema.safeParse(input);
  if (!command.success) {
    const issue = command.error.issues.find((entry) => entry.code === "custom");
    throw unprocessableEntity(issue?.message ?? SHEET_BAND_REFUSALS.TAKEOFF_SHEET_BAND_INVALID, undefined, "TAKEOFF_SHEET_BAND_INVALID");
  }
  const access = await requireAffaireAccess(projectId, "read");
  if (!canEdit(access)) throw forbidden(SHEET_BAND_REFUSALS.TAKEOFF_SHEET_BAND_FORBIDDEN, undefined, "TAKEOFF_SHEET_BAND_FORBIDDEN");
  if (command.data.kind === "anchors") return recomputeAnchors(access, command.data);
  const { error } = await call(clientOf(access), access.project.id, command.data);
  if (error) throw refusal(error.message) ?? mapSupabaseError(error as never, WRITE_FAILURE);
  return { done: true };
}

/** A page read by the recompute: past this, the sheet is skipped (identical-symbols-server.ts reads a page as long). */
const READ_PAGE_MS = 8_000;

type Skipped = { sheet: string; reason: string };

/**
 * The sheets of the reading's level that have no anchors, read on the server (pdf.js, no billed call): each PDF downloaded
 * once, each page read within READ_PAGE_MS. A sheet that fails is skipped and said, never blocking the others; what was
 * computed is written. A page without any text (a scan) is recorded as such, so the next tap skips it.
 */
async function recomputeAnchors(access: AffaireAccess, input: { itemId: string; jobId: string }) {
  const client = clientOf(access);
  const { tenantId, userId } = access.context;
  const groups = await analysisSheets(client, tenantId, access.project.id, input);
  const group = [...groups.values()].find((list) => list.some((sheet) => sheet.jobId === input.jobId)) ?? [];
  const anchors = await readAnchors(client, tenantId, group);
  const scans = anchors.scans ?? new Set<string>();
  const missing = group.filter((sheet) => !anchors.has(sheet.vectorPageId) && !scans.has(sheet.vectorPageId)).slice(0, RECOMPUTE_AT_MOST);
  const rows: Array<{ vectorPageId: string; anchors: PageAnchors }> = [];
  const skipped: Skipped[] = [];
  let unreadable = 0;
  const downloads = new Map<string, Promise<Uint8Array>>();
  const download = (sheet: Sheet) => {
    const key = `${sheet.jobId}|${sheet.planFileId}`;
    let bytes = downloads.get(key);
    if (!bytes) {
      bytes = readAttestedTakeoffPlan(sheet.jobId, sheet.planFileId).then((buffer) => new Uint8Array(buffer));
      downloads.set(key, bytes);
    }
    return bytes;
  };
  for (const sheet of missing) {
    let bytes: Uint8Array;
    try {
      bytes = await download(sheet);
    } catch {
      skipped.push({ sheet: sheet.name, reason: "le PDF attesté n’a pas pu être lu" });
      continue;
    }
    try {
      // A copy of the bytes per page: pdf.js may take the buffer it is given.
      const extraction = await extractVectorPage(bytes.slice(), sheet.page, { timeoutMs: READ_PAGE_MS });
      const reading = readVectorPage(extraction, { calibration: { page: sheet.page, denominator: sheet.frame.denominator,
        source: "Échelle de la lecture" } });
      if (!anchorsReadable(reading.mode, extraction)) {
        unreadable += 1;
        skipped.push({ sheet: sheet.name, reason: "plan numérisé, sans texte à recaler" });
        rows.push({ vectorPageId: sheet.vectorPageId, anchors: SCAN_MARK as unknown as PageAnchors });
        continue;
      }
      rows.push({ vectorPageId: sheet.vectorPageId, anchors: pageAnchors(extraction, sheet.frame.denominator,
        new Map(reading.groups.map((entry) => [entry.id, isClassified(entry) ? entry.class : null]))) });
    } catch {
      skipped.push({ sheet: sheet.name, reason: "la page n’a pas pu être lue à temps" });
    }
  }
  const service = createServiceRoleClient() as never;
  let computed = 0;
  for (const row of rows) {
    try {
      await writeSheetBandAnchors(service, tenantId, [row], userId);
      if ((row.anchors as { scan?: unknown }).scan !== true) computed += 1;
    } catch (error) {
      const refused = refusal(error instanceof Error ? error.message : "");
      if (refused && refused.status === 403) throw refused;
      skipped.push({ sheet: group.find((sheet) => sheet.vectorPageId === row.vectorPageId)?.name ?? "Plan",
        reason: "le recalage n’a pas pu être enregistré" });
    }
  }
  return { done: true as const, computed, unreadable, skipped };
}

function call(client: Client, project: string, command: Exclude<SheetBandCommand, { kind: "anchors" }>) {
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
