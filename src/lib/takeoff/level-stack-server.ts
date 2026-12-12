import "server-only";

import { z } from "zod";

import { getAuthenticatedContext, type AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { ApiError } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";
import { renderPdfPages, type PdfRenderLimits } from "@/lib/pdf/page-render-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { LEVEL_ALTITUDE_RANGE, readLevelAltitudes } from "@/lib/takeoff/level-altitudes";
import {
  boundLevelReadings, cleanLevelText, LEVEL_DOCUMENT_NAME_MAX, proposeLevelStack, type LevelReadingOutcome, type LevelSheet, type LevelSheetReading, type LevelSourceKind, type LevelUnreadSheet,
  type StoredLevelStack,
} from "@/lib/takeoff/level-stack";
import { takeoffPageTriageRenderLimits } from "@/lib/takeoff/page-triage-server";
import { takeoffSourceRetainedPages } from "@/lib/takeoff/page-triage";
import { drawingPageKind } from "./drawing-view";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";
import { resolveDeducedPlanVersions } from "@/lib/takeoff/preparation-from-dossier";
import { readPlanBytes } from "@/lib/takeoff/plan-location-server";
import { loadPreparation } from "@/lib/takeoff/preparation-server";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { sha256Hex } from "@/lib/takeoff/sha256";
import type { Json } from "@/types/database";

/**
 * « Niveaux du bâtiment » of the cadrage (lot 1 of the vertical links). The server reads the altitude every plan
 * sheet prints (the active sheets of the cadrage's plans, and the pages the triage typed « coupe »), from the bytes it
 * downloads itself, and records what it read for the member and the affaire (record_takeoff_level_reading_proposal,
 * service role). The member's session then saves the stack through save_takeoff_level_stack, which keeps a reading
 * only when that proposal holds it. Nothing here writes a preparation, a plan, a job or an estimate, and the launch
 * of a métré never reads the stack.
 */

const projectIdSchema = z.uuid();
/**
 * Pages read per plan and per reading, the reading's wall time (a click, not a job), and the lines a proposal holds
 * (the writer's bound): what the screen proposes is what the proposal holds, a line beyond it is listed as unread.
 */
export const LEVEL_READING_LIMITS = { pagesPerDocument: 60, pages: 200, deadlineMs: 120_000, lines: 2000 } as const;
// The whole displayed page: the level line is printed above the title block, wherever the sheet puts it.
const TEXT_ITEMS = { x0: 0, y0: 0, x1: 1, y1: 1, maxChars: 120_000 } as const;


type PlanFileRow = { id: string; plan_set_id: string; file_name: string; file_path: string; file_size_bytes: number; page_count: number | null; metadata: unknown };
type SourceRow = { source_kind: LevelSourceKind; source_id: string; plan_file_id: string; current_copy: boolean; can_write: boolean };

function conflict(message: string): never {
  throw new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, message, retryable: false });
}

/**
 * The save needs a reading the server no longer holds: the screen offers to read again or to keep typed values. A
 * code of this action only (Server Action result), not one of the API's takeoff error codes.
 */
function readingExpired(message: string): never {
  throw new ApiError({ status: 409, code: "TAKEOFF_LEVEL_READING_EXPIRED", message });
}

/** A document's name as the writer accepts it (no control character, trimmed, bounded). */
function documentName(name: string, fallback: string) {
  return cleanLevelText(name, LEVEL_DOCUMENT_NAME_MAX) || fallback;
}

function planRevision(source: TakeoffPreparationSource) {
  const value = source.revision_reading_settled ?? source.revision ?? source.plan_identity?.revision ?? null;
  const trimmed = value?.trim().replace(/\s+/gu, " ") ?? "";
  return trimmed && trimmed.length <= 40 && !/\p{Cc}/u.test(trimmed) ? trimmed : null;
}

function triageToken(value: string | null | undefined) {
  const token = value ? cleanLevelText(value, Infinity) : "";
  return token && token.length <= 40 && token !== "inconnu" ? token : null;
}

/** The pages to read of a plan: its retained pages when it is active, and the pages its triage typed « coupe ». */
function pagesToRead(source: TakeoffPreparationSource) {
  const pages = takeoffSourceRetainedPages(source);
  if (source.active && !pages.size) {
    // A plan whose page count is not known yet: its first pages.
    for (let page = 1; page <= Math.min(source.page_count ?? LEVEL_READING_LIMITS.pagesPerDocument, LEVEL_READING_LIMITS.pagesPerDocument); page += 1) pages.add(page);
  }
  for (const page of source.page_triage?.pages ?? []) if (page.type === "coupe") pages.add(page.page);
  const sections: number[] = [];
  const others: number[] = [];
  for (const page of pages) {
    const kind = drawingPageKind(source, page);
    if (kind === "coupe") sections.push(page);
    else if (kind !== "synoptique") others.push(page);
  }
  const byPage = (a: number, b: number) => a - b;
  return sections.sort(byPage).concat(others.sort(byPage));
}

async function readSource(context: AuthenticatedTenantContext, projectId: string, planFileId: string): Promise<SourceRow | null> {
  const { data, error } = await context.supabase.rpc("read_takeoff_plan_location_source", { p_project_id: projectId, p_plan_file_id: planFileId });
  if (error) throw mapSupabaseError(error, "Impossible d’identifier la version du plan.");
  return ((data ?? []) as SourceRow[])[0] ?? null;
}

/**
 * Reads the level altitudes of the cadrage's plans and records them as this member's proposal for the affaire.
 * The sheets that could not be read are listed with the reason.
 */
export async function readTakeoffLevelProposal(input: { projectId: string }): Promise<LevelReadingOutcome> {
  const projectId = projectIdSchema.parse(input.projectId);
  const context = await getAuthenticatedContext();
  await assertPreparationProjectAccess(context, projectId, true);
  const { draft } = await loadPreparation(context, projectId);
  // The plan revisions the member chose apply as on the cadrage's panel: a revision set aside is not read.
  const retained = draft.provenance ? resolveDeducedPlanVersions(draft, { combineIdenticalPlans: false }) : draft;
  const plans = retained.sources.filter((source) => source.kind === "plan" && source.plan_set_id && !source.document_id.startsWith("upload:"));
  const started = Date.now();
  const readings: LevelSheetReading[] = [];
  const unread: LevelUnreadSheet[] = [];
  let budget: number = LEVEL_READING_LIMITS.pages;
  for (const source of plans) {
    const wanted = pagesToRead(source);
    if (!wanted.length) continue;
    const name = documentName(source.document_name, "Plan");
    const skip = (reason: string) => unread.push({ document_name: name, page: null, reason });
    if (budget <= 0) { skip("plafond de pages lues atteint"); continue; }
    if (Date.now() - started > LEVEL_READING_LIMITS.deadlineMs) { skip("durée maximale de lecture atteinte"); continue; }
    const pages = wanted.slice(0, Math.min(LEVEL_READING_LIMITS.pagesPerDocument, budget));
    if (pages.length < wanted.length) unread.push({ document_name: name, page: null, reason: `${wanted.length - pages.length} page(s) au-delà du plafond de lecture` });
    budget -= pages.length;
    const { data: file, error } = await context.supabase.from("plan_files")
      .select("id,plan_set_id,file_name,file_path,file_size_bytes,page_count,metadata")
      .eq("tenant_id", context.tenantId).eq("id", source.document_id).maybeSingle();
    if (error) throw mapSupabaseError(error, "Impossible de charger les plans du dossier.");
    const row = file as PlanFileRow | null;
    const identity = row ? await readSource(context, projectId, row.id) : null;
    if (!row || !identity?.current_copy) { skip("plan remplacé ou retiré du dossier : actualisez les documents"); continue; }
    const read = await readPlanBytes(context.tenantId, row);
    if (!read.bytes) { skip(read.notStored ? "copie du plan en cours de préparation" : "PDF introuvable ou trop volumineux"); continue; }
    const contentHash = sha256Hex(read.bytes);
    const remaining = Math.max(10_000, LEVEL_READING_LIMITS.deadlineMs - (Date.now() - started));
    const limits: PdfRenderLimits = { ...takeoffPageTriageRenderLimits(pages.length), maxPages: 2000,
      timeoutMs: Math.min(remaining, takeoffPageTriageRenderLimits(pages.length).timeoutMs) };
    const rendered = await renderPdfPages(read.bytes, {
      pages, maxTextCharsPerPage: 2_000, textItemOverflow: "truncate", maxTextItemsPerPage: 200_000, textItems: TEXT_ITEMS,
      image: null, limits,
    });
    const sheetName = documentName(getPlanFileDisplayName({ file_name: row.file_name, metadata: (row.metadata ?? null) as never }), name);
    const triage = new Map((source.page_triage?.pages ?? []).map((page) => [page.page, page]));
    const seen = new Set<number>();
    for (const page of rendered.pages) {
      seen.add(page.page);
      if (page.failed || !page.textItems) { unread.push({ document_name: sheetName, page: page.page, reason: "page illisible" }); continue; }
      const sheet: LevelSheet = { source_kind: identity.source_kind, source_id: identity.source_id, content_hash: contentHash, page: page.page,
        document_name: sheetName, plan_revision: planRevision(source) };
      readings.push({
        sheet: { ...sheet, plan_file_id: row.id, zone: triageToken(triage.get(page.page)?.zone), sheet_level: triageToken(triage.get(page.page)?.level) },
        candidates: readLevelAltitudes(page.textItems.items),
      });
      // A page too dense for its text bound is read as far as the bound: its other lines may print an altitude.
      if (page.textItems.truncated) unread.push({ document_name: sheetName, page: page.page, reason: "page lue en partie : texte trop dense" });
    }
    for (const page of pages) if (!seen.has(page) && !rendered.missingPages.includes(page)) {
      unread.push({ document_name: sheetName, page, reason: rendered.timedOut ? "durée maximale de lecture atteinte" : "page illisible" });
    }
  }

  // The lines the proposal holds, in reading order; those beyond its bound are dropped from what the screen proposes.
  const { readings: bounded, unread: beyond } = boundLevelReadings(readings, LEVEL_READING_LIMITS.lines);
  unread.push(...beyond);
  const sheets = bounded.map(({ sheet }) => ({ source_kind: sheet.source_kind, source_id: sheet.source_id, content_hash: sheet.content_hash,
    page: sheet.page, document_name: sheet.document_name, plan_revision: sheet.plan_revision }));
  const items = bounded.flatMap(({ sheet, candidates }) => candidates.map((candidate) => ({
    level: candidate.level, altitude_m: candidate.altitude_m, altitude_nature: candidate.altitude_nature, altitude_datum: candidate.altitude_datum,
    source_kind: sheet.source_kind, source_id: sheet.source_id, content_hash: sheet.content_hash, page: sheet.page, text: candidate.text,
    document_name: sheet.document_name,
  })));
  const { data, error } = await createServiceRoleClient().rpc("record_takeoff_level_reading_proposal", {
    p_tenant_id: context.tenantId, p_actor_id: context.userId, p_project_id: projectId,
    p_items: items as unknown as Json, p_sheets: sheets as unknown as Json,
  });
  if (error || !data) throw mapSupabaseError(error ?? { code: "UNKNOWN", message: "proposal missing" }, "Impossible d’enregistrer la lecture des niveaux.");
  const recorded = data as { id: string; expires_at: string };
  return {
    proposal_id: recorded.id, expires_at: recorded.expires_at, levels: proposeLevelStack(bounded), sheets: bounded.length,
    sheets_with_altitude: bounded.filter((reading) => reading.candidates.length > 0).length, unread,
  };
}

const sheetColumns = "source_kind,source_id,content_hash,page,document_name,plan_revision,zone,basis";

/** Reads of the stack before a load gives up while other saves keep landing between them. */
const LEVEL_STACK_LOAD_ATTEMPTS = 3;
/**
 * The rows of one answer: PostgREST's max_rows (supabase/config.toml), which bounds embedded rows too. The links of a
 * stack (up to 2,000 per level) are read in pages of this size; its levels (200 at most, the writer's bound) fit one.
 */
const LEVEL_LINK_PAGE_ROWS = 1000;
type StoredLinkRow = StoredLevelStack["levels"][number]["plans"][number] & { level_id: string };

/**
 * The stored stack of the affaire (generation 0 and no level before its first save), and whether the member may save it.
 * The revision is read before and after the levels: a save landing in between changes it, and the stack is read again,
 * so the levels returned are never older than the revision the next save will expect.
 */
export async function loadTakeoffLevelStack(input: { projectId: string }): Promise<StoredLevelStack & { can_write: boolean }> {
  const projectId = projectIdSchema.parse(input.projectId);
  const context = await getAuthenticatedContext();
  await assertPreparationProjectAccess(context, projectId);
  const revision = async () => {
    const { data, error } = await context.supabase.from("takeoff_level_stacks").select("revision")
      .eq("tenant_id", context.tenantId).eq("project_id", projectId).maybeSingle();
    if (error) throw mapSupabaseError(error, "Impossible de charger les niveaux du bâtiment.");
    return (data as { revision: number } | null)?.revision ?? 0;
  };
  // The links, page by page in a stable order, until a short page: a level may link more pages than one answer holds.
  const readLinks = async () => {
    const links: StoredLinkRow[] = [];
    for (let from = 0; ; from += LEVEL_LINK_PAGE_ROWS) {
      const page = await context.supabase.from("takeoff_level_plans").select(`level_id,${sheetColumns}`)
        .eq("tenant_id", context.tenantId).eq("project_id", projectId)
        .order("level_id").order("document_name").order("page").order("id")
        .range(from, from + LEVEL_LINK_PAGE_ROWS - 1);
      if (page.error) return { links, error: page.error };
      const rows = (page.data ?? []) as unknown as StoredLinkRow[];
      links.push(...rows);
      if (rows.length < LEVEL_LINK_PAGE_ROWS) return { links, error: null };
    }
  };
  for (let attempt = 0; attempt < LEVEL_STACK_LOAD_ATTEMPTS; attempt += 1) {
    const before = await revision();
    const [levels, { links, error: linksError }] = await Promise.all([
      // At most 200 levels (the writer's bound): one answer holds them.
      context.supabase.from("takeoff_building_levels")
        .select("id,building,level,rank,altitude_m,altitude_nature,altitude_datum,altitude_source,proof_source_kind,proof_source_id,proof_content_hash,proof_page,proof_text,proof_document_name")
        .eq("tenant_id", context.tenantId).eq("project_id", projectId).order("building").order("rank"),
      readLinks(),
    ]);
    if (levels.error) throw mapSupabaseError(levels.error, "Impossible de charger les niveaux du bâtiment.");
    if (linksError) throw mapSupabaseError(linksError, "Impossible de charger les niveaux du bâtiment.");
    if (await revision() !== before) continue;
    const byLevel = new Map<string, StoredLevelStack["levels"][number]["plans"]>();
    for (const { level_id: levelId, ...sheet } of links) {
      const plans = byLevel.get(levelId) ?? [];
      plans.push(sheet);
      byLevel.set(levelId, plans);
    }
    const stored = ((levels.data ?? []) as unknown as Array<Omit<StoredLevelStack["levels"][number], "plans">>)
      .map((level) => ({ ...level, plans: byLevel.get(level.id) ?? [] }));
    const canWrite = await assertPreparationProjectAccess(context, projectId, true).then(() => true, () => false);
    return { revision: before, levels: stored, can_write: canWrite };
  }
  throw new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, retryable: true,
    message: "La pile des niveaux est en cours de modification par un autre membre : rechargez-la dans un instant." });
}

const pageSchema = z.strictObject({
  source_kind: z.enum(["intake_document", "plan_file"]), source_id: z.uuid(), content_hash: z.string().regex(/^[0-9a-f]{64}$/),
  page: z.int().min(1).max(100_000),
});
const label = (min: number, max: number) => z.string().max(max).refine((value) => value === value.trim() && value.length >= min && !/\p{Cc}/u.test(value));
const levelPayloadSchema = z.strictObject({
  id: z.uuid().nullable(),
  building: label(0, 40),
  level: label(1, 40),
  rank: z.int().min(0).max(199),
  altitude_m: z.number().min(LEVEL_ALTITUDE_RANGE.min).max(LEVEL_ALTITUDE_RANGE.max).nullable(),
  altitude_nature: z.enum(["fini", "brut", "unknown"]),
  altitude_datum: label(1, 20).nullable(),
  altitude_source: z.enum(["reading", "value", "unknown"]),
  proof: z.union([
    pageSchema.extend({ text: label(1, 200), document_name: label(1, 500).optional() }),
    z.strictObject({ source_kind: z.enum(["intake_document", "plan_file"]).optional(), source_id: z.uuid().optional(),
      page: z.int().min(1).max(100_000).optional(), document_name: z.string().min(1).max(500).optional() }),
  ]).nullable(),
  plans: z.array(pageSchema.extend({ zone: label(1, 40).nullable(), basis: z.enum(["printed", "stands_for"]) })).max(2000),
});
const saveSchema = z.strictObject({
  projectId: z.uuid(),
  expectedRevision: z.int().min(0),
  proposalId: z.uuid().nullable(),
  levels: z.array(levelPayloadSchema).max(200),
});

/** The proposal named by the save has expired: the readings it alone attested need another reading, or become values. */
const READING_EXPIRED_MESSAGE = "La lecture des niveaux a expiré (elle vaut deux heures). Relisez les plans du dossier, ou gardez ces altitudes comme valeurs saisies.";

function saveRefused(error: { message?: string }): never {
  const message = error.message ?? "";
  if (message.includes("TAKEOFF_LEVEL_STACK_CONFLICT")) {
    conflict("La pile des niveaux a été modifiée entre-temps, dans un autre onglet ou par un autre membre. Vos modifications restent affichées : rechargez la pile enregistrée pour les comparer.");
  }
  if (message.includes("TAKEOFF_LEVEL_PROPOSAL_EXPIRED")) {
    readingExpired(READING_EXPIRED_MESSAGE);
  }
  if (message.includes("TAKEOFF_LEVEL_READING_NOT_ATTESTED") || message.includes("TAKEOFF_LEVEL_PLAN_NOT_READ")) {
    readingExpired("La lecture des niveaux ne couvre plus certaines altitudes ou certains plans. Relisez les plans du dossier, ou gardez ces altitudes comme valeurs saisies.");
  }
  if (message.includes("TAKEOFF_LEVEL_READING_REUSED")) {
    throw new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, retryable: false,
      message: "Une même ligne lue ne peut justifier qu’un seul niveau : saisissez l’altitude des autres niveaux." });
  }
  if (message.includes("TAKEOFF_LEVEL_STACK_FORBIDDEN")) {
    throw new TakeoffError({ status: 403, code: TakeoffErrorCode.FORBIDDEN, retryable: false,
      message: "Seuls les chiffreurs de l’affaire enregistrent ses niveaux." });
  }
  if (message.includes("TAKEOFF_LEVEL_STACK_NOT_FOUND")) {
    throw new TakeoffError({ status: 404, code: TakeoffErrorCode.NOT_FOUND, retryable: false, message: "Affaire introuvable." });
  }
  if (message.includes("TAKEOFF_LEVEL_STACK_INVALID")) {
    throw new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, retryable: false,
      message: "Ces niveaux ne peuvent pas être enregistrés : vérifiez les noms, l’ordre et les bâtiments." });
  }
  throw mapSupabaseError({ code: "UNKNOWN", ...error, message }, "Impossible d’enregistrer les niveaux du bâtiment.");
}

/** Saves the stack under the member's session; the writer checks the readings against the named proposal. */
export async function saveTakeoffLevelStack(input: unknown): Promise<StoredLevelStack> {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) {
    throw new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, retryable: false,
      message: "Ces niveaux ne peuvent pas être enregistrés : vérifiez les noms, l’ordre et les bâtiments." });
  }
  const context = await getAuthenticatedContext();
  await assertPreparationProjectAccess(context, parsed.data.projectId, true);
  const { data, error } = await context.supabase.rpc("save_takeoff_level_stack", {
    p_project_id: parsed.data.projectId, p_expected_revision: parsed.data.expectedRevision,
    p_levels: parsed.data.levels as unknown as Json, ...(parsed.data.proposalId && { p_proposal_id: parsed.data.proposalId }),
  });
  if (error) saveRefused(error);
  return data as unknown as StoredLevelStack;
}
