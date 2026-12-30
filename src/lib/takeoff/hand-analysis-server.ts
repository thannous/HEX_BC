import "server-only";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { conflict, forbidden, internalError, mapSupabaseError, notFound, unprocessableEntity } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Json } from "@/types/database";
import { sameInstruction } from "@/lib/affaires/scope-instruction";
import { readScopeBrief } from "./scope-brief-server";
import { evaluateTakeoffPreparation, takeoffPreparationSchema } from "./preparation";
import { areasForPlan, takeoffPlanAreasSchema } from "./plan-areas";
import { mayOperate } from "./count-marks-server";
import { assertTakeoffEnabled, isTakeoffHandAnalysisEnabled } from "./feature-flags";
import {
  HAND_ANALYSIS_INTENT,
  HAND_ANALYSIS_REFUSALS,
  handAnalysisResultSchema,
  type HandAnalysisPlan,
  type HandAnalysisPlans,
  type HandAnalysisRefusal,
  type HandAnalysisRequest,
  type HandAnalysisResult,
} from "./hand-analysis-contracts";
import { buildHandAnalysisSnapshot, type HandAnalysisPlanFile } from "./hand-analysis";
import { readPlanCopyBytes } from "./plan-copy-digest-server";
import { getPlanFileDisplayName } from "./plan-file-display-name";
import { openPreparedPlan } from "./preparation-source-loader";
import { sha256Hex } from "./sha256";

const FAILURE = "Impossible d’ouvrir ce plan à la mesure à la main.";
const READ_FAILURE = "Impossible de lire les plans à mesurer à la main.";
const PLAN_FILE_SELECT = "id, plan_set_id, file_path, file_name, file_size_bytes, file_hash, page_count, updated_at, metadata";
/** The most pages a plan opened by hand may have (the bound of a publication's pages). */
const MAX_PAGES = 2000;

/** A refusal of the command in the member's words, with its HTTP status. */
function refusal(code: HandAnalysisRefusal, details?: Record<string, unknown>): never {
  const message = HAND_ANALYSIS_REFUSALS[code];
  switch (code) {
    case "TAKEOFF_HAND_ANALYSIS_DISABLED":
    case "TAKEOFF_HAND_ANALYSIS_FORBIDDEN": throw forbidden(message, undefined, code);
    case "TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND": throw notFound(message, undefined, code);
    case "TAKEOFF_HAND_ANALYSIS_UNREADABLE":
    case "TAKEOFF_HAND_ANALYSIS_TOO_LONG":
    case "TAKEOFF_HAND_ANALYSIS_INVALID": throw unprocessableEntity(message, undefined, code);
    default: throw conflict(message, details, code);
  }
}

/** The database's refusals, by the code its message carries. A list revised under the command is the list changed. */
const DATABASE_REFUSALS: ReadonlyArray<[string, HandAnalysisRefusal]> = [
  ...(Object.keys(HAND_ANALYSIS_REFUSALS) as HandAnalysisRefusal[]).map((code) => [code, code] as [string, HandAnalysisRefusal]),
  ["TAKEOFF_LAUNCH_DOSSIER_CHANGED", "TAKEOFF_HAND_ANALYSIS_LIST_CHANGED"],
  ["TAKEOFF_PREPARATION_SOURCE_STALE", "TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED"],
  // The job's attestation refuses a snapshot that no longer matches the copy: a change meanwhile, never a right.
  ["TAKEOFF_PREPARATION_REQUIRED", "TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED"],
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function offered(access: AffaireAccess) {
  const { context } = access;
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  return await isTakeoffHandAnalysisEnabled(context.tenantId, { supabase: context.supabase });
}

/** The plan copies named, as the member's session reads them, inside a plan set of this affaire. */
async function readPlanFiles(access: AffaireAccess, ids: readonly string[]): Promise<HandAnalysisPlanFile[]> {
  const { context, project } = access;
  const files: HandAnalysisPlanFile[] = [];
  for (let start = 0; start < ids.length; start += 100) {
    const { data, error } = await context.supabase.from("plan_files").select(PLAN_FILE_SELECT)
      .eq("tenant_id", context.tenantId).in("id", ids.slice(start, start + 100));
    if (error) throw mapSupabaseError(error, READ_FAILURE);
    files.push(...((data ?? []) as unknown as HandAnalysisPlanFile[]));
  }
  if (!files.length) return [];
  const { data: sets, error } = await context.supabase.from("plan_sets").select("id").eq("tenant_id", context.tenantId)
    .eq("project_id", project.id).is("estimate_version_id", null).in("id", [...new Set(files.map((file) => file.plan_set_id))]);
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  const own = new Set((sets ?? []).map(({ id }) => id));
  return files.filter((file) => own.has(file.plan_set_id));
}

/** A row of public.read_takeoff_hand_analysis_plans: a copy, the command's refusal, and what the confirmed preparation names. */
type PlanRow = {
  plan_file_id: string; plan_logical_id: string | null; refusal: string | null; job_id: string | null;
  content_sha256: string | null; pages: number[] | null; page_count: number | null;
};

/** What the command would answer the member of the session for each plan copy of the affaire, read in one statement. */
async function readPlanRows(access: AffaireAccess): Promise<PlanRow[]> {
  const { context, project } = access;
  const { data, error } = await createServiceRoleClient().rpc("read_takeoff_hand_analysis_plans", {
    p_tenant_id: context.tenantId, p_project_id: project.id, p_actor: context.userId });
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  return (data ?? []) as PlanRow[];
}

/**
 * The analysis this intention key already opened, if any (a retry after a lost answer): answered as the command replays
 * it, whatever the screen's rule says now (the plan is analysed since, by this very gesture). Another plan or other pages
 * under the key is a conflict, as in the command.
 */
async function readReplay(access: AffaireAccess, input: HandAnalysisRequest): Promise<HandAnalysisResult | null> {
  const { context, project } = access;
  const service = createServiceRoleClient();
  const { data: request, error } = await service.from("takeoff_launch_requests").select("id, intent, manifest")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq("origin", "manual")
    .eq("intent_key", input.intent_key.toLowerCase()).maybeSingle();
  if (error) throw mapSupabaseError(error, FAILURE);
  if (!request) return null;
  const manifest = request.manifest as {
    plans?: Array<{ plan_file_id?: string; logical_id?: string; pages?: number[] }>;
    preparation?: { revision?: number };
  } | null;
  const sealed = manifest?.plans?.[0];
  if (request.intent !== HAND_ANALYSIS_INTENT || sealed?.plan_file_id?.toLowerCase() !== input.plan_file_id.toLowerCase()
    || (input.preparation_revision !== undefined && manifest?.preparation?.revision !== input.preparation_revision)
    || JSON.stringify(sealed?.pages?.length ? sealed.pages : null) !== JSON.stringify(input.pages)) {
    refusal("TAKEOFF_HAND_ANALYSIS_INTENT_REUSED");
  }
  const { data: job, error: jobError } = await service.from("takeoff_jobs").select("id")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq("launch_request_id", request.id).maybeSingle();
  if (jobError) throw mapSupabaseError(jobError, FAILURE);
  if (!job) throw internalError(FAILURE);
  const { data: publication, error: publicationError } = await service.from("takeoff_item_answer_publications")
    .select("answer_count").eq("job_id", job.id).maybeSingle();
  if (publicationError) throw mapSupabaseError(publicationError, FAILURE);
  return handAnalysisResultSchema.parse({ job_id: job.id, plan_key: sealed?.logical_id ?? null,
    answer_count: publication?.answer_count ?? 0, replayed: true });
}

async function confirmedRecord(access: AffaireAccess) {
  const { data, error } = await createServiceRoleClient().from("takeoff_preparations").select("revision, confirmed_snapshot")
    .eq("tenant_id", access.context.tenantId).eq("project_id", access.project.id).maybeSingle();
  if (error) throw mapSupabaseError(error, FAILURE);
  return data;
}

/** The revision of the affaire's preparation the plan was confirmed in: sealed, and checked again under its lock. */
async function readConfirmedPreparation(access: AffaireAccess) {
  const data = await confirmedRecord(access);
  if (!data) refusal("TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED");
  const brief = await readScopeBrief({ tenantId: access.context.tenantId, supabase: createServiceRoleClient() }, access.project.id);
  const snapshot = data.confirmed_snapshot as { preparation?: {
    scope?: { plan_areas?: unknown; instruction?: unknown }; sources?: Array<{ plan_scope?: unknown; reviewed_views?: unknown; view_scales?: unknown; drawing_view?: { scaleSheets?: unknown } }>;
  } } | null;
  const raw = snapshot?.preparation;
  const prepared = raw?.scope?.instruction || raw?.sources?.some(plan =>
    plan.plan_scope || plan.reviewed_views || plan.view_scales || plan.drawing_view?.scaleSheets)
    ? takeoffPreparationSchema.parse(raw) : undefined;
  const scope = prepared?.scope;
  if (!sameInstruction(brief.instruction, scope?.instruction)) refusal("TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED");
  // Check the whole dossier before projecting it onto a single, potentially complementary view.
  if (prepared && !evaluateTakeoffPreparation(prepared, { sealed: true }).can_launch) refusal("TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED");
  const stored = snapshot?.preparation?.scope?.plan_areas;
  const areas = stored === undefined ? [] : takeoffPlanAreasSchema.parse(stored);
  return { revision: data.revision, areas, prepared };
}

/** The pages the confirmed preparation retains, ascending; null for the whole plan. */
function retainedPages(row: PlanRow): number[] | null {
  return row.pages?.length ? [...row.pages] : null;
}

/**
 * The affaire's plans for « Mesurer ce plan à la main », for the member of the session: each current copy with what the
 * command would answer them now (public.read_takeoff_hand_analysis_plans, the command's own rule), and the pages its
 * confirmed preparation retains. Nothing is offered when the company's flag is off or the member is not the affaire's
 * operator: the screens then stay as they were.
 */
export async function readHandAnalysisPlans(projectId: string): Promise<HandAnalysisPlans> {
  const access = await requireAffaireAccess(projectId, "read");
  if (!(await offered(access)) || !mayOperate(access)) return { offered: false, plans: [] };
  const rows = await readPlanRows(access);
  const files = await readPlanFiles(access, rows.map((row) => row.plan_file_id));
  const byId = new Map(files.map((file) => [file.id, file]));
  const record = rows.some(row => !row.refusal) ? await confirmedRecord(access) : null;
  const snapshot = record?.confirmed_snapshot as { preparation?: unknown } | null;
  const prepared = takeoffPreparationSchema.safeParse(snapshot?.preparation);
  const references = new Set(prepared.data?.sources.filter(source => source.plan_scope === "reference")
    .map(source => source.document_id));
  const plans = rows.flatMap((row): HandAnalysisPlan[] => {
    const file = byId.get(row.plan_file_id);
    // A copy the dossier replaced is not a plan to open: its current copy is listed in its place.
    if (!file || row.refusal === "TAKEOFF_HAND_ANALYSIS_PLAN_REPLACED" || row.refusal === "TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND") return [];
    const reference = !row.refusal && references.has(file.id);
    const code = row.refusal && row.refusal in HAND_ANALYSIS_REFUSALS ? row.refusal as HandAnalysisRefusal : null;
    return [{
      plan_file_id: file.id, plan_key: row.plan_logical_id, name: getPlanFileDisplayName(file),
      page_count: row.page_count ?? file.page_count, pages: retainedPages(row),
      state: !row.refusal && !reference ? "open" : code === "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED" ? "analysed" : "unavailable",
      job_id: code === "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED" ? row.job_id : null,
      reason: reference ? "Référence uniquement. Modifiez le périmètre pour mesurer ce plan."
        : !row.refusal || code === "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED" ? null
        : code ? HAND_ANALYSIS_REFUSALS[code] : HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_INVALID,
    }];
  });
  return { offered: true, plans: plans.sort((a, b) => a.name.localeCompare(b.name, "fr", { numeric: true })) };
}

/**
 * « Mesurer ce plan à la main »: the plan copy named opened for measuring without any automatic reading, in one command
 * of the database (public.open_takeoff_hand_analysis). The member is the session's. Only the copy the affaire's confirmed
 * preparation names may be opened, with the pages it retains, as a hand tracé is laid on it. The server reads the copy's
 * stored bytes itself: their digest must be the one the confirmation verified, and their page count bounds the pages;
 * nothing of either comes from the browser. The database checks all of it again under its locks, refuses a plan that
 * already has an analysis, and replays the same intention.
 */
export async function openHandAnalysis(projectId: string, input: HandAnalysisRequest): Promise<HandAnalysisResult> {
  const access = await requireAffaireAccess(projectId, "read");
  const { context, project } = access;
  if (!(await offered(access))) refusal("TAKEOFF_HAND_ANALYSIS_DISABLED");
  // The marks' operator rule, for what the screen offers; the command reads the right again.
  if (!mayOperate(access)) refusal("TAKEOFF_HAND_ANALYSIS_FORBIDDEN");
  const replayed = await readReplay(access, input);
  if (replayed) return replayed;
  const planFileId = input.plan_file_id.toLowerCase();
  const [[file], row] = await Promise.all([readPlanFiles(access, [planFileId]),
    readPlanRows(access).then((rows) => rows.find((entry) => entry.plan_file_id === planFileId))]);
  if (!file || !row) refusal("TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND");
  // What the screen would say now (a plan analysed since, no longer confirmed, a reading started): said before any read.
  if (row.refusal) {
    const code = row.refusal in HAND_ANALYSIS_REFUSALS ? row.refusal as HandAnalysisRefusal : "TAKEOFF_HAND_ANALYSIS_INVALID";
    refusal(code, code === "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED" && row.job_id ? { jobId: row.job_id } : undefined);
  }
  // The pages the confirmation named are those the confirmed preparation retains now.
  const pages = retainedPages(row);
  if (JSON.stringify(pages) !== JSON.stringify(input.pages)) refusal("TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED");
  const bytes = await readPlanCopyBytes(context, file);
  if (!bytes) refusal("TAKEOFF_HAND_ANALYSIS_UNREADABLE");
  const contentSha256 = sha256Hex(bytes);
  if (contentSha256 !== row.content_sha256) refusal("TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED");
  let pageCount: number;
  try {
    pageCount = (await openPreparedPlan(bytes, [])).pdf.getPageCount();
  } catch {
    refusal("TAKEOFF_HAND_ANALYSIS_UNREADABLE");
  }
  if (pageCount < 1) refusal("TAKEOFF_HAND_ANALYSIS_UNREADABLE");
  if (pageCount > MAX_PAGES) refusal("TAKEOFF_HAND_ANALYSIS_TOO_LONG");
  // A last page the preparation knows is the copy's own; the pages retained are pages it has.
  if ((row.page_count !== null && row.page_count !== pageCount) || pages?.some((page) => page > pageCount)) {
    refusal("TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED");
  }
  const confirmed = await readConfirmedPreparation(access);
  // Before the database checks this revision again under lock, compare it with
  // what the member actually confirmed. The contours may change on the same PDF.
  if (input.preparation_revision !== undefined && input.preparation_revision !== confirmed.revision) {
    refusal("TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED");
  }
  const source = confirmed.prepared?.sources.find(entry => entry.document_id === file.id && entry.active
    && entry.kind === "plan" && entry.content_hash === contentSha256);
  if (confirmed.prepared && (!source || source.plan_scope === "reference")) refusal("TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED");
  const planAreas = areasForPlan(confirmed.areas, file.id, contentSha256);
  if (planAreas.some((area) => area.page > pageCount || (pages && !pages.includes(area.page)))) refusal("TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED");
  const snapshot = buildHandAnalysisSnapshot({ file, contentSha256, pages: pages ?? [], confirmedBy: context.userId,
    confirmedAt: new Date().toISOString(), preparationRevision: confirmed.revision, planAreas, scope: confirmed.prepared?.scope, source });
  const { data, error } = await createServiceRoleClient().rpc("open_takeoff_hand_analysis", {
    p_tenant_id: context.tenantId, p_project_id: project.id, p_actor: context.userId,
    p_intent_key: input.intent_key.toLowerCase(), p_plan_file_id: file.id, p_content_sha256: contentSha256,
    p_page_count: pageCount, p_pages: pages ?? [], p_snapshot: snapshot as unknown as Json,
  });
  if (error) {
    const code = DATABASE_REFUSALS.find(([name]) => error.message?.includes(name))?.[1];
    if (code) {
      const jobId = typeof error.details === "string" && UUID.test(error.details) ? error.details : null;
      refusal(code, code === "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED" && jobId ? { jobId } : undefined);
    }
    throw mapSupabaseError(error, FAILURE);
  }
  const [opened] = (data ?? []) as Array<{ job_id: string; plan_logical_id: string; answer_count: number; replayed: boolean }>;
  if (!opened) throw internalError(FAILURE);
  // A concurrent request can win after the first lookup. The command matches
  // the file and pages, so verify the revision of the winning snapshot too.
  if (opened.replayed && input.preparation_revision !== undefined) {
    const winner = await readReplay(access, input);
    if (!winner || winner.job_id !== opened.job_id) throw internalError(FAILURE);
    return winner;
  }
  return handAnalysisResultSchema.parse({ job_id: opened.job_id, plan_key: opened.plan_logical_id,
    answer_count: opened.answer_count, replayed: opened.replayed });
}
