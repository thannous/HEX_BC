import "server-only";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { conflict, forbidden, internalError, mapSupabaseError, notFound, unprocessableEntity } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Json } from "@/types/database";
import { mayOperate } from "./count-marks-server";
import { assertTakeoffEnabled, isTakeoffHandAnalysisEnabled } from "./feature-flags";
import {
  HAND_ANALYSIS_REFUSALS,
  handAnalysisResultSchema,
  type HandAnalysisPlan,
  type HandAnalysisPlans,
  type HandAnalysisRefusal,
  type HandAnalysisRequest,
  type HandAnalysisResult,
} from "./hand-analysis-contracts";
import { buildHandAnalysisSnapshot, retainedHandAnalysisPages, type HandAnalysisPlanFile } from "./hand-analysis";
import { readPlanCopyBytes } from "./plan-copy-digest-server";
import { getPlanFileDisplayName } from "./plan-file-display-name";
import { takeoffPreparationSchema } from "./preparation";
import { readPreparationRecord } from "./preparation-repository";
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
  ["TAKEOFF_PREPARATION_REQUIRED", "TAKEOFF_HAND_ANALYSIS_FORBIDDEN"],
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

/** The draft of « Préparer le métré », when the affaire has one: the pages its member retained for each plan. */
async function readRetainedDraft(access: AffaireAccess) {
  const record = await readPreparationRecord(access.context, access.project.id);
  const parsed = record ? takeoffPreparationSchema.safeParse(record.draft) : null;
  return parsed?.success ? parsed.data : null;
}

/**
 * The affaire's plans for « Mesurer ce plan à la main », for the member of the session: each current copy with what the
 * command would answer them now (public.read_takeoff_hand_analysis_plans, the command's own rule). Nothing is offered
 * when the company's flag is off or the member is not the affaire's operator: the screens then stay as they were.
 */
export async function readHandAnalysisPlans(projectId: string): Promise<HandAnalysisPlans> {
  const access = await requireAffaireAccess(projectId, "read");
  const { context, project } = access;
  if (!(await offered(access)) || !mayOperate(access)) return { offered: false, plans: [] };
  const { data, error } = await createServiceRoleClient().rpc("read_takeoff_hand_analysis_plans", {
    p_tenant_id: context.tenantId, p_project_id: project.id, p_actor: context.userId });
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  const rows = (data ?? []) as Array<{ plan_file_id: string; plan_logical_id: string | null; refusal: string | null; job_id: string | null }>;
  const [files, draft] = await Promise.all([readPlanFiles(access, rows.map((row) => row.plan_file_id)), readRetainedDraft(access)]);
  const byId = new Map(files.map((file) => [file.id, file]));
  const plans = rows.flatMap((row): HandAnalysisPlan[] => {
    const file = byId.get(row.plan_file_id);
    // A copy the dossier replaced is not a plan to open: its current copy is listed in its place.
    if (!file || row.refusal === "TAKEOFF_HAND_ANALYSIS_PLAN_REPLACED" || row.refusal === "TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND") return [];
    const code = row.refusal && row.refusal in HAND_ANALYSIS_REFUSALS ? row.refusal as HandAnalysisRefusal : null;
    return [{
      plan_file_id: file.id, plan_key: row.plan_logical_id, name: getPlanFileDisplayName(file),
      page_count: file.page_count, pages: retainedHandAnalysisPages(draft, file),
      state: !row.refusal ? "open" : code === "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED" ? "analysed" : "unavailable",
      job_id: code === "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED" ? row.job_id : null,
      reason: !row.refusal || code === "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED" ? null
        : code ? HAND_ANALYSIS_REFUSALS[code] : HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_INVALID,
    }];
  });
  return { offered: true, plans: plans.sort((a, b) => a.name.localeCompare(b.name, "fr", { numeric: true })) };
}

/**
 * « Mesurer ce plan à la main »: the plan copy named opened for measuring without any automatic reading, in one command
 * of the database (public.open_takeoff_hand_analysis). The member is the session's. The server reads the copy's stored
 * bytes itself: their digest seals the copy and their page count bounds its pages; nothing of either comes from the
 * browser. The database checks the right again under its locks, refuses a plan that already has an analysis, and replays
 * the same intention.
 */
export async function openHandAnalysis(projectId: string, input: HandAnalysisRequest): Promise<HandAnalysisResult> {
  const access = await requireAffaireAccess(projectId, "read");
  const { context, project } = access;
  if (!(await offered(access))) refusal("TAKEOFF_HAND_ANALYSIS_DISABLED");
  // The marks' operator rule, for what the screen offers; the command reads the right again.
  if (!mayOperate(access)) refusal("TAKEOFF_HAND_ANALYSIS_FORBIDDEN");
  const [file] = await readPlanFiles(access, [input.plan_file_id.toLowerCase()]);
  if (!file) refusal("TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND");
  const bytes = await readPlanCopyBytes(context, file);
  if (!bytes) refusal("TAKEOFF_HAND_ANALYSIS_UNREADABLE");
  let pageCount: number;
  try {
    pageCount = (await openPreparedPlan(bytes, [])).pdf.getPageCount();
  } catch {
    refusal("TAKEOFF_HAND_ANALYSIS_UNREADABLE");
  }
  if (pageCount < 1) refusal("TAKEOFF_HAND_ANALYSIS_UNREADABLE");
  if (pageCount > MAX_PAGES) refusal("TAKEOFF_HAND_ANALYSIS_TOO_LONG");
  // The pages the confirmation named are those retained now, and pages this plan has.
  const pages = retainedHandAnalysisPages(await readRetainedDraft(access), file);
  if (JSON.stringify(pages) !== JSON.stringify(input.pages) || pages?.some((page) => page > pageCount)) {
    refusal("TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED");
  }
  const contentSha256 = sha256Hex(bytes);
  const snapshot = buildHandAnalysisSnapshot({ file, contentSha256, pages: pages ?? [], confirmedBy: context.userId,
    confirmedAt: new Date().toISOString() });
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
  const [row] = (data ?? []) as Array<{ job_id: string; plan_logical_id: string; answer_count: number; replayed: boolean }>;
  if (!row) throw internalError(FAILURE);
  return handAnalysisResultSchema.parse({ job_id: row.job_id, plan_key: row.plan_logical_id, answer_count: row.answer_count,
    replayed: row.replayed });
}
