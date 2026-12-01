import "server-only";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { badRequest, conflict, forbidden, notFound } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

import { countMarkPageFrames } from "./count-mark-geometry-server";
import {
  SYMBOL_SEARCH_LIMITS,
  symbolSearchResultSchema,
  type SymbolSearchReport,
  type SymbolSearchRequest,
  type SymbolSearchResult,
} from "./count-marks-symbol-contracts";
import { readCountMarkSummariesForAccess } from "./count-marks-server";
import { makeSymbolReader } from "./count-marks-symbol-reader-server";
import { readAffaireItemLine } from "./item-table-server";
import { getAuthenticatedTakeoffContext } from "./job-read-server";
import { readPreparationRecord } from "./preparation-repository";
import { parsePreparationSnapshot } from "./preparation-source-loader";
import { readPlanRevisionSelection } from "./rules/plan-revisions-server";
import { isTakeoffCountUnit } from "./units";
import { readAttestedTakeoffPlan } from "./vectors/read-server";

const FAILURE = "La recherche de symboles n’a pas pu être enregistrée.";
const SCOPE_CHANGED = "Les feuilles ou les révisions retenues ont changé. Rouvrez le poste puis relancez la recherche.";
const UNSUITABLE = "Encadrez de près un symbole seul et lisible dans la légende.";
const MAX_REPORTED_PAGES = 1000;

type Plan = SymbolSearchReport["plans"][number];
type Geometry = Awaited<ReturnType<typeof countMarkPageFrames>>[number]["geometry"];
type SearchResult = Awaited<ReturnType<NonNullable<Awaited<ReturnType<typeof makeSymbolReader>>>>>;

function sealedPlans(snapshot: unknown) {
  try {
    return parsePreparationSnapshot(snapshot)?.preparation.sources.filter((source) => source.kind === "plan") ?? [];
  } catch {
    return [];
  }
}

async function verifiedSearchTotal(access: AffaireAccess, result: SymbolSearchResult) {
  const { plans, omittedPlans } = result.report;
  if (omittedPlans || plans.some((plan) => plan.omitted)
    || (plans.length < 2 && !plans.some((plan) => plan.pages.some(({ status }) => status === "outside")))) return null;
  const pages = new Map<string, { answerId: string; page: number; read: boolean }>();
  for (const { answerId, sha256, pages: sheets } of plans) {
    for (const { page, status } of sheets) {
      if (status === "revision" || status === "duplicate" || status === "outside") continue;
      const key = sha256 + ":" + page;
      const read = status === "vector" || status === "raster" || status === "limited";
      // Prefer the copy that was actually searched when another copy could not be read.
      if (!pages.has(key) || (read && !pages.get(key)?.read)) pages.set(key, { answerId, page, read });
    }
  }
  if (!pages.size) return null;
  const summaries = await readCountMarkSummariesForAccess(access, [...new Set([...pages.values()].map(({ answerId }) => answerId))]);
  let total = 0;
  for (const { answerId, page } of pages.values()) {
    const summary = summaries[answerId];
    const sheet = summary?.pages.find((entry) => entry.page === page);
    if (!summary?.counted || (sheet?.state !== "verified" && sheet?.state !== "no_mark_retained")) return null;
    total += sheet.retained;
  }
  return total;
}

export async function readSymbolSearch(projectId: string, itemId: string) {
  const { supabase, tenantId } = await getAuthenticatedTakeoffContext();
  const access = await requireAffaireAccess(projectId, "read");
  const { data, error } = await supabase.rpc("read_takeoff_symbol_search", {
    p_tenant_id: tenantId, p_project_id: projectId, p_item_id: itemId,
  });
  if (error) throw mapSupabaseError(error, "Impossible de relire la recherche de symboles.");
  if (data === null) return null;
  const result = symbolSearchResultSchema.parse(data);
  return { ...result, verifiedTotal: await verifiedSearchTotal(access, result) };
}

export async function searchCountSymbols(projectId: string, command: SymbolSearchRequest) {
  const started = performance.now();
  const deadline = started + SYMBOL_SEARCH_LIMITS.elapsedMs;
  const context = await getAuthenticatedTakeoffContext();
  const { supabase, tenantId, userId } = context;
  const access = await requireAffaireAccess(projectId, "write");
  const [detail, preparation] = await Promise.all([
    readAffaireItemLine(projectId, command.itemId), readPreparationRecord(context, projectId),
  ]);
  if (!detail) throw notFound("Poste de métré introuvable.");
  if (!detail.canReview) throw forbidden("Votre rôle ne permet pas de proposer des repères sur ce poste.");
  if (!isTakeoffCountUnit(detail.line.expectedUnit)) throw badRequest("Ce poste doit être compté en pièces.");
  const currentSources = new Map(sealedPlans(preparation?.confirmed_snapshot).map((source) => [source.document_id, source]));
  const searchAnswers = detail.line.readings.flatMap(({ answer, planName, sent }) => answer ? [{ ...answer, planName, sent }] : []);
  const anchor = searchAnswers.find(({ answerId }) => answerId === command.example.answerId);
  if (!anchor || anchor.sent) throw conflict(SCOPE_CHANGED);

  // The current answers of this item, using each answer's sealed file and its original page numbers.
  const selected = [anchor, ...searchAnswers.filter(({ answerId }) => answerId !== anchor.answerId)];
  const selection = selected.slice(0, SYMBOL_SEARCH_LIMITS.plans);
  const ids = selection.map(({ answerId }) => answerId);
  const [answers, retainedRevision] = await Promise.all([
    supabase.from("takeoff_item_answers").select("id, job_id, plan_logical_id, plan_file_id, plan_generation, plan_content_sha256, searched_pages, unreadable_pages")
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("item_id", command.itemId).eq("comparison_only", false).in("id", ids),
    readPlanRevisionSelection(context, projectId),
  ]);
  if (answers.error) throw mapSupabaseError(answers.error, FAILURE);
  const rows = new Map((answers.data ?? []).map((answer) => [answer.id, answer]));
  const jobs = await supabase.from("takeoff_jobs").select("id, status, preparation_snapshot")
    .eq("tenant_id", tenantId).eq("project_id", projectId).in("id", selection.map(({ jobId }) => jobId));
  if (jobs.error) throw mapSupabaseError(jobs.error, FAILURE);
  const byJob = new Map((jobs.data ?? []).map((job) => [job.id, job]));
  const entries = selection.flatMap((answer) => {
    const row = rows.get(answer.answerId);
    if (!row) return [];
    const job = byJob.get(row.job_id);
    const source = sealedPlans(job?.preparation_snapshot).find((candidate) =>
      candidate.document_id === row.plan_file_id && candidate.active && candidate.confirmed);
    const pages = [...new Set([...row.searched_pages, ...row.unreadable_pages])].sort((a, b) => a - b);
    const plan: Plan = {
      answerId: row.id, planKey: row.plan_logical_id, fileId: row.plan_file_id, jobId: row.job_id,
      generation: row.plan_generation, sha256: row.plan_content_sha256, planName: answer.planName, revision: source?.revision ?? null,
      pages: [], ...(pages.length > MAX_REPORTED_PAGES && { omitted: pages.length - MAX_REPORTED_PAGES }),
    };
    const confirmed = currentSources.get(plan.fileId);
    return [{ plan, pages: pages.slice(0, MAX_REPORTED_PAGES), source,
      confirmed: confirmed?.content_hash === plan.sha256 ? confirmed : undefined, sent: answer.sent || job?.status === "applied" }];
  });

  const first = entries.find(({ plan }) => plan.answerId === anchor.answerId);
  if (!first?.source || first.source.content_hash !== first.plan.sha256 || retainedRevision(first.source).length
    || first.confirmed?.active === false) throw conflict(SCOPE_CHANGED);

  const readCopy = async (plan: Plan) => {
    const { data, error } = await supabase.rpc("read_takeoff_plan_location_source", {
      p_project_id: projectId, p_plan_file_id: plan.fileId,
    });
    if (error) throw mapSupabaseError(error, FAILURE);
    return data?.[0]?.current_copy === true;
  };
  if (!await readCopy(first.plan)) throw conflict(SCOPE_CHANGED);
  const sourceBytes = await readAttestedTakeoffPlan(first.plan.jobId, first.plan.fileId)
    .then((bytes) => new Uint8Array(bytes), () => null);
  if (!sourceBytes) throw conflict("Le plan de l’exemple est indisponible.");
  const sourceFrame = (await countMarkPageFrames(sourceBytes, [command.example.page]).catch(() => []))[0];
  if (!sourceFrame) throw badRequest("La page de l’exemple n’est pas lisible.");
  const search = await makeSymbolReader({ bytes: sourceBytes, ...sourceFrame }, command.example.box, deadline);
  if (!search) throw badRequest(UNSUITABLE);

  const report: SymbolSearchReport = { example: command.example, exclusions: command.exclusions, elapsedMs: 0,
    plans: entries.map(({ plan }) => plan), omittedPlans: detail.line.readings.length - entries.length };
  // Results sharing the same bytes and page are the same drawing, including copies stored in another set.
  const seen = new Set<string>();
  const writes: Array<{ answerId: string; page: number; geometry: Geometry; marks: SearchResult["marks"] }> = [];
  let pagesStarted = 0;
  for (const { plan, pages, source, confirmed, sent } of entries) {
    if (sent || !source || confirmed?.active === false || source.content_hash !== plan.sha256 || retainedRevision(source).length
      || (plan !== first.plan && !await readCopy(plan))) {
      plan.pages = pages.map((page) => ({ page, status: sent ? "sent" : "revision", matches: 0 }));
      continue;
    }
    const sealed = new Set(source.pages);
    const kept = new Set(confirmed?.pages);
    const withinSelection = (page: number) => (!sealed.size || sealed.has(page)) && (!kept.size || kept.has(page));
    let bytes = plan === first.plan ? sourceBytes : undefined;
    let frames: Map<number, Geometry> | undefined;
    for (const page of pages) {
      const row: Plan["pages"][number] = { page, status: "unreadable", matches: 0 };
      plan.pages.push(row);
      if (!withinSelection(page)) {
        row.status = "outside";
        continue;
      }
      const key = plan.sha256 + ":" + page;
      if (seen.has(key)) {
        row.status = "duplicate";
        continue;
      }
      if (pagesStarted >= SYMBOL_SEARCH_LIMITS.pages || performance.now() >= deadline) {
        row.status = "limit";
        continue;
      }
      pagesStarted++;
      if (!frames) {
        bytes ??= await readAttestedTakeoffPlan(plan.jobId, plan.fileId)
          .then((buffer) => new Uint8Array(buffer), () => undefined);
        const wanted = pages.slice(pages.indexOf(page)).filter((number) =>
          withinSelection(number) && !seen.has(plan.sha256 + ":" + number))
          .slice(0, SYMBOL_SEARCH_LIMITS.pages - pagesStarted + 1);
        const found = bytes ? await countMarkPageFrames(bytes, wanted, { omitUnreadable: true }).catch(() => []) : [];
        frames = new Map(found.map((frame) => [frame.page, frame.geometry]));
      }
      const geometry = frames.get(page);
      if (!bytes || !geometry) continue;
      const exclusions = [command.example, ...command.exclusions].filter((exclusion) => {
        const excludedPlan = entries.find(({ plan: target }) => target.answerId === exclusion.answerId)?.plan;
        return excludedPlan?.sha256 === plan.sha256 && exclusion.page === page;
      }).map(({ box }) => box);
      const result = await search({ bytes, page, geometry, answerId: plan.answerId, itemId: command.itemId,
        fileId: plan.fileId, revision: plan.sha256 }, exclusions);
      Object.assign(row, { status: result.status, matches: result.marks.length });
      if (row.status === "vector" || row.status === "raster" || row.status === "limited") {
        seen.add(key);
        writes.push({ answerId: plan.answerId, page, geometry, marks: result.marks });
      }
    }
  }

  report.elapsedMs = Math.round(performance.now() - started);
  const { data, error } = await createServiceRoleClient().rpc("save_takeoff_symbol_search", {
    p_tenant_id: tenantId, p_project_id: projectId, p_actor_id: userId, p_item_id: command.itemId,
    p_intent_key: command.intentKey, p_preparation_revision: preparation?.revision ?? 0,
    p_report: report,
    p_pages: writes.map(({ geometry, ...entry }) => ({ ...entry, geometry: { ...geometry, view_box: [...geometry.view_box] } })),
  });
  if (error?.message === "TAKEOFF_SYMBOL_SCOPE_CHANGED") throw conflict(SCOPE_CHANGED);
  if (error) throw mapSupabaseError(error, FAILURE);
  const result = symbolSearchResultSchema.parse(data);
  return { ...result, verifiedTotal: await verifiedSearchTotal(access, result) };
}
