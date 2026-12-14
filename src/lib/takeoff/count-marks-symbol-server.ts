import "server-only";

import { createHash } from "node:crypto";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { badRequest, conflict, forbidden, notFound } from "@/lib/http/api-error";
import { internalError, mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

import type { countMarkPageFrames } from "./count-mark-geometry-server";
import {
  SYMBOL_SEARCH_LIMITS,
  symbolSearchResultSchema,
  type SymbolSearchReport,
  type SymbolSearchRequest,
  type SymbolSearchResult,
} from "./count-marks-symbol-contracts";
import { readCountMarkSummariesForAccess } from "./count-marks-server";
import type { SearchPageResult } from "./count-marks-symbol-reader-server";
import { readAffaireItemLine } from "./item-table-server";
import { getAuthenticatedTakeoffContext } from "./job-read-server";
import { takeoffPreparationSchema, type TakeoffPreparationSource } from "./preparation";
import { readPreparationRecord, type PreparationRecordRow } from "./preparation-repository";
import { parsePreparationSnapshot } from "./preparation-source-loader";
import { readPlanRevisionSelection } from "./rules/plan-revisions-server";
import { sharedBytes } from "./symbol-thread-protocol";
import { openSymbolReader, symbolSearchBusy, takeSymbolSearchThread, type SymbolThread } from "./symbol-thread-server";
import { isTakeoffCountUnit } from "./units";
import { boxContains } from "./vectors/geometry";
import { readAttestedTakeoffPlan } from "./vectors/read-server";

const FAILURE = "La recherche de symboles n’a pas pu être enregistrée.";
const SCOPE_CHANGED = "Les feuilles ou les révisions retenues ont changé. Rouvrez le poste puis relancez la recherche.";
const UNSUITABLE = "Encadrez de près un seul symbole lisible.";
const MAX_REPORTED_PAGES = 1000;

type Plan = SymbolSearchReport["plans"][number];
type Geometry = Awaited<ReturnType<typeof countMarkPageFrames>>[number]["geometry"];
type SearchResult = SearchPageResult;
const INTERRUPTED = "La recherche de symboles a été interrompue.";
const UNFINISHED = "La recherche de symboles n’a pas pu aboutir. Relancez-la.";

function sealedPlans(snapshot: unknown) {
  try {
    return parsePreparationSnapshot(snapshot)?.preparation.sources.filter((source) => source.kind === "plan") ?? [];
  } catch {
    return [];
  }
}

function currentSymbolSelection(preparation: PreparationRecordRow | null) {
  const draft = takeoffPreparationSchema.safeParse(preparation?.draft);
  const plans = draft.success ? draft.data.sources.filter((source) => source.kind === "plan") : sealedPlans(preparation?.confirmed_snapshot);
  const selected = plans.map((plan) => [
    plan.document_id, plan.document_name, plan.source_version, plan.content_hash, plan.revision, plan.plan_set_id,
    plan.logical_document_id, plan.declared_logical_document_id, plan.inferred_logical_reference, plan.plan_identity,
    plan.active, plan.confirmed, plan.page_count, [...new Set(plan.pages)].sort((a, b) => a - b),
  ]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const decisions = (draft.success ? draft.data.plan_revision_decisions ?? [] : []).map(({ left, right, choice }) => {
    const key = (plan: typeof left) => plan.document_id + ":" + plan.content_hash;
    const pair = [key(left), key(right)];
    if (choice === "distinct") return ["distinct", ...pair.sort()].join("|");
    if (choice === "right") pair.reverse();
    return ["retained", ...pair].join("|");
  }).sort();
  const fallbackRevision = draft.success ? null : preparation?.revision ?? null;
  const scopeKey = createHash("sha256").update(JSON.stringify([selected, decisions, fallbackRevision])).digest("hex");
  return { scopeKey, sources: new Map(plans.map((plan) => [plan.document_id, plan])) };
}

function selectedPages(source: TakeoffPreparationSource, pageCount: number | null) {
  return source.pages.length ? source.pages : pageCount === null ? null
    : Array.from({ length: Math.min(pageCount, MAX_REPORTED_PAGES) }, (_, index) => index + 1);
}

function pageCanHaveVerifiedMarks({ status }: Plan["pages"][number]) {
  return status !== "revision" && status !== "revision_unresolved" && status !== "not_read" && status !== "duplicate" && status !== "outside";
}

async function verifiedSearchTotal(access: AffaireAccess, result: SymbolSearchResult) {
  const { plans, unreadPlans, omittedPlans } = result.report;
  if (omittedPlans || unreadPlans?.length
    || plans.some((plan) => plan.omitted || !plan.pages.length || plan.pages.some(({ status }) => status === "revision_unresolved" || status === "not_read"))
    || (plans.length < 2 && !plans.some((plan) => plan.pages.some(({ status }) => status === "outside" || status === "not_read")))) return null;
  const pages = new Map<string, { answerId: string; page: number; read: boolean }>();
  for (const { answerId, sha256, pages: sheets } of plans) {
    for (const sheet of sheets) {
      if (!pageCanHaveVerifiedMarks(sheet)) continue;
      const { page, status } = sheet;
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

async function isCurrentSearchCopy(access: AffaireAccess, plan: Plan) {
  const { data, error } = await access.context.supabase.rpc("read_takeoff_plan_location_source", {
    p_project_id: access.project.id, p_plan_file_id: plan.fileId,
  });
  if (error) throw mapSupabaseError(error, FAILURE);
  return data?.[0]?.current_copy === true;
}

async function currentSearchPlans(access: AffaireAccess, plans: readonly Plan[], preparation: PreparationRecordRow | null) {
  const counted = plans.filter((plan) => plan.pages.some(pageCanHaveVerifiedMarks));
  if (!counted.length) return true;
  const { context, project } = access;
  const [jobs, retainedRevision] = await Promise.all([
    context.supabase.from("takeoff_jobs").select("id, preparation_snapshot").eq("tenant_id", context.tenantId).eq("project_id", project.id)
      .in("id", [...new Set(counted.map(({ jobId }) => jobId))]),
    readPlanRevisionSelection(context, project.id, preparation),
  ]);
  if (jobs.error) throw mapSupabaseError(jobs.error, FAILURE);
  const sources = new Map((jobs.data ?? []).map((job) => [job.id, sealedPlans(job.preparation_snapshot)]));
  // A freshly filed competing index can leave the saved preparation and the existing plan copy unchanged.
  if (counted.some((plan) => {
    const source = sources.get(plan.jobId)?.find((candidate) => candidate.document_id === plan.fileId && candidate.active && candidate.confirmed);
    return source?.content_hash?.toLowerCase() !== plan.sha256 || retainedRevision(source).length > 0;
  })) return false;
  return (await Promise.all(counted.map((plan) => isCurrentSearchCopy(access, plan)))).every(Boolean);
}

async function readSymbolScopeStamp({ context, project }: AffaireAccess) {
  const { data, error } = await createServiceRoleClient().rpc("read_takeoff_symbol_scope_stamp", {
    p_tenant_id: context.tenantId, p_project_id: project.id,
  });
  if (error) throw mapSupabaseError(error, FAILURE);
  if (!data) throw internalError(FAILURE);
  return data;
}

async function currentSearchResult(access: AffaireAccess, result: SymbolSearchResult, preparation: PreparationRecordRow | null) {
  // Other readers can consult attested plans but may not see a competing index just filed in the dossier.
  const { data: fullVisibility, error } = await access.context.supabase.rpc("can_access_takeoff_project", {
    p_project_id: access.project.id, p_tenant_id: access.context.tenantId,
  });
  if (error) throw mapSupabaseError(error, FAILURE);
  if (fullVisibility !== true) return { ...result, stale: null, verifiedTotal: null };
  const { scopeKey, scopeStamp } = result.report;
  const stale = scopeKey !== currentSymbolSelection(preparation).scopeKey
    || (scopeStamp !== undefined && scopeStamp !== await readSymbolScopeStamp(access))
    || !await currentSearchPlans(access, result.report.plans, preparation);
  return { ...result, stale, verifiedTotal: stale ? null : await verifiedSearchTotal(access, result) };
}

export async function readSymbolSearch(projectId: string, itemId: string) {
  const context = await getAuthenticatedTakeoffContext();
  const { supabase, tenantId } = context;
  const access = await requireAffaireAccess(projectId, "read");
  const { data, error } = await supabase.rpc("read_takeoff_symbol_search", {
    p_tenant_id: tenantId, p_project_id: projectId, p_item_id: itemId,
  });
  if (error) throw mapSupabaseError(error, "Impossible de relire la recherche de symboles.");
  if (data === null) return null;
  const result = symbolSearchResultSchema.parse(data);
  const preparation = await readPreparationRecord(context, projectId);
  return currentSearchResult(access, result, preparation);
}

/** The pages' frames read in the search's thread: a plan's structure is parsed there, not in the server's process. */
function pageFrames(thread: SymbolThread, bytes: Uint8Array, pages: number[], signal: AbortSignal, deadline: number,
  omitUnreadable?: boolean) {
  // A plan's structure is parsed at once: the read is aborted at the search's deadline as when the member leaves, and the
  // search's thread is stopped if it goes on (SEARCH_ABORT_GRACE_MS).
  const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
  return thread.call("frames", { bytes, pages, omitUnreadable }, { signal: AbortSignal.any([signal, AbortSignal.timeout(remaining)]) });
}

/**
 * The search across sheets. Its reading and matching run in a thread of its own (symbol-thread-server.ts): beyond the
 * searches a process runs at once, it is refused at once, to be tried again. `signal` (the member left) stops it: the page
 * under way stops, no other page is read, nothing is saved.
 */
export async function searchCountSymbols(projectId: string, command: SymbolSearchRequest, signal: AbortSignal = new AbortController().signal) {
  const started = performance.now();
  const deadline = started + SYMBOL_SEARCH_LIMITS.elapsedMs;
  const context = await getAuthenticatedTakeoffContext();
  const { supabase, tenantId, userId } = context;
  const access = await requireAffaireAccess(projectId, "write");
  const [detail, preparation, scopeStamp] = await Promise.all([
    readAffaireItemLine(projectId, command.itemId), readPreparationRecord(context, projectId), readSymbolScopeStamp(access),
  ]);
  if (!detail) throw notFound("Poste de métré introuvable.");
  if (!detail.canReview) throw forbidden("Votre rôle ne permet pas de proposer des repères sur ce poste.");
  if (!isTakeoffCountUnit(detail.line.expectedUnit)) throw badRequest("Ce poste doit être compté en pièces.");
  const current = currentSymbolSelection(preparation);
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
    readPlanRevisionSelection(context, projectId, preparation),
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
    const scope = new Set([...row.searched_pages, ...row.unreadable_pages]);
    const saved = current.sources.get(row.plan_file_id);
    const prepared = saved && (saved.content_hash?.toLowerCase() === row.plan_content_sha256
      || (!saved.content_hash && saved.source_version === source?.source_version)) ? saved : undefined;
    const pageCount = prepared?.page_count ?? source?.page_count ?? null;
    const kept = prepared ? selectedPages(prepared, pageCount) : null;
    const pages = [...new Set([...scope, ...(kept ?? [])])].sort((a, b) => a - b);
    const totalPages = prepared && !prepared.pages.length ? Math.max(pages.length, pageCount ?? 0) : pages.length;
    const plan: Plan = {
      answerId: row.id, planKey: row.plan_logical_id, fileId: row.plan_file_id, jobId: row.job_id,
      generation: row.plan_generation, sha256: row.plan_content_sha256, planName: answer.planName, revision: source?.revision ?? null,
      pages: [], ...(totalPages > MAX_REPORTED_PAGES && { omitted: totalPages - MAX_REPORTED_PAGES }),
    };
    return [{ plan, pages: pages.slice(0, MAX_REPORTED_PAGES), scope, source, prepared, kept,
      sent: answer.sent || job?.status === "applied" }];
  });

  const first = entries.find(({ plan }) => plan.answerId === anchor.answerId);
  if (!first?.source || first.source.content_hash !== first.plan.sha256 || retainedRevision(first.source).length
    || first.prepared?.active === false) throw conflict(SCOPE_CHANGED);
  if (!await isCurrentSearchCopy(access, first.plan)) throw conflict(SCOPE_CHANGED);
  // The reading and matching hold a thread of their own while the pages are searched (symbol-thread-server.ts).
  const taken = takeSymbolSearchThread();
  if (!taken) throw symbolSearchBusy();
  const { thread } = taken;
  let reader: Awaited<ReturnType<typeof openSymbolReader>> = null;
  try {
    const sourceBytes = await readAttestedTakeoffPlan(first.plan.jobId, first.plan.fileId, signal).then(sharedBytes, () => null);
    if (signal.aborted) throw conflict(INTERRUPTED);
    if (!sourceBytes) throw conflict("Le plan de l’exemple est indisponible.");
    const sourceFrame = (await pageFrames(thread, sourceBytes, [command.example.page], signal, deadline).catch(() => []))[0];
    if (signal.aborted) throw conflict(INTERRUPTED);
    // A read cut short by the deadline says nothing of the page: the search is out of time, as when its reader cannot open.
    if (!sourceFrame) throw performance.now() >= deadline ? internalError(UNFINISHED) : badRequest("La page de l’exemple n’est pas lisible.");
    // Only the example's bytes live across calls. Keep its parser only for another selected page in that same plan.
    const sourcePages = first.source.pages;
    const multiplePages = !first.sent && first.pages.some(page => page !== sourceFrame.page && first.scope.has(page) &&
      (!first.kept || first.kept.includes(page)) && (!sourcePages.length || sourcePages.includes(page)));
    reader = await openSymbolReader(thread, { bytes: sourceBytes, key: first.plan.answerId, ...sourceFrame, multiplePages },
      command.example.box, deadline, signal).catch(() => { if (signal.aborted) return null; throw internalError(UNFINISHED); });
    if (signal.aborted) throw conflict(INTERRUPTED);
    if (!reader) throw badRequest(UNSUITABLE);
    const search = reader.search;

    const reportedAnswers = new Set(entries.map(({ plan }) => plan.answerId));
    const omittedAnswers = searchAnswers.filter(({ answerId }) => !reportedAnswers.has(answerId));
    // The key of a dossier reading can name its intake piece, not the actual plan file it read.
    const omittedFiles = new Map<string, Set<string>>();
    for (let offset = 0; offset < omittedAnswers.length; offset += 100) {
      const omittedIds = omittedAnswers.slice(offset, offset + 100).map(({ answerId }) => answerId);
      const omitted = await supabase.from("takeoff_item_answers").select("plan_file_id, plan_content_sha256")
        .eq("tenant_id", tenantId).eq("project_id", projectId).eq("item_id", command.itemId).eq("comparison_only", false).in("id", omittedIds);
      if (omitted.error) throw mapSupabaseError(omitted.error, FAILURE);
      for (const { plan_file_id, plan_content_sha256 } of omitted.data ?? []) {
        const hashes = omittedFiles.get(plan_file_id) ?? new Set<string>();
        hashes.add(plan_content_sha256);
        omittedFiles.set(plan_file_id, hashes);
      }
    }
    const unreadSources = [...current.sources.values()].filter((saved) => saved.active
      && !(saved.content_hash ? omittedFiles.get(saved.document_id)?.has(saved.content_hash.toLowerCase()) : omittedFiles.has(saved.document_id))
      && !retainedRevision(saved).some(({ issue }) => issue === "replaced")
      && !entries.some(({ plan, prepared }) => plan.fileId === saved.document_id && prepared));
    const unreadPlans = unreadSources.slice(0, SYMBOL_SEARCH_LIMITS.plans).map((source) => {
      const pages = selectedPages(source, source.page_count);
      const total = source.pages.length || source.page_count || 0;
      return { fileId: source.document_id, planName: source.document_name, revision: source.revision,
        pages: pages?.slice(0, MAX_REPORTED_PAGES) ?? null, ...(total > MAX_REPORTED_PAGES && { omitted: total - MAX_REPORTED_PAGES }) };
    });
    const { planKey, jobId, fileId, planName, revision } = first.plan;
    const { example, exclusions } = command;
    const centre = { x: (example.box.x0 + example.box.x1) / 2, y: (example.box.y0 + example.box.y1) / 2 };
    const inLegend = !example.isEquipment && exclusions.some(({ answerId, page, box }) =>
      answerId === example.answerId && page === example.page && boxContains(box, centre));
    const report: SymbolSearchReport = { scopeKey: current.scopeKey, scopeStamp, example, exclusions, elapsedMs: 0,
      reference: { planKey, jobId, fileId, planName, revision, itemLabel: detail.line.label, inLegend },
      proofTargets: entries.map(({ plan: { answerId, planName, revision } }) => ({ answerId, planName, revision })),
      plans: entries.map(({ plan }) => plan), ...(unreadPlans.length && { unreadPlans }),
      omittedPlans: omittedAnswers.length + unreadSources.length - unreadPlans.length };
    // Results sharing the same bytes and page are the same drawing, including copies stored in another set.
    const seen = new Set<string>();
    const excludedAreas = command.example.isEquipment ? command.exclusions : [command.example, ...command.exclusions];
    const writes: Array<{ answerId: string; page: number; geometry: Geometry; marks: SearchResult["marks"] }> = [];
    let pagesStarted = 0;
    for (const { plan, pages, scope, source, prepared, kept, sent } of entries) {
      if (signal.aborted) throw conflict(INTERRUPTED);
      const selected = kept ? new Set(kept) : null;
      const issues = source ? retainedRevision(source) : [];
      if (prepared?.active === false || issues.some(({ issue }) => issue === "replaced")) {
        plan.pages = pages.map((page) => ({ page, status: "revision", matches: 0 }));
        continue;
      }
      if (!source || source.content_hash !== plan.sha256 || issues.length
        || (plan !== first.plan && !await isCurrentSearchCopy(access, plan))) {
        plan.pages = pages.map((page) => ({ page, status: selected && !selected.has(page) ? "outside" : "revision_unresolved", matches: 0 }));
        continue;
      }
      const sealed = new Set(source.pages);
      const withinSeal = (page: number) => scope.has(page) && (!sealed.size || sealed.has(page));
      let bytes = plan === first.plan ? sourceBytes : undefined;
      let frames: Map<number, Geometry> | undefined;
      for (const page of pages) {
        const row: Plan["pages"][number] = { page, status: "unreadable", matches: 0 };
        plan.pages.push(row);
        if (selected && !selected.has(page)) {
          row.status = "outside";
          continue;
        }
        if (!withinSeal(page)) {
          row.status = selected ? "not_read" : "outside";
          continue;
        }
        if (sent) {
          row.status = "sent";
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
        if (signal.aborted) throw conflict(INTERRUPTED);
        pagesStarted++;
        if (!frames) {
          bytes ??= await readAttestedTakeoffPlan(plan.jobId, plan.fileId, signal).then(sharedBytes, () => undefined);
          if (signal.aborted) throw conflict(INTERRUPTED);
          const wanted = pages.slice(pages.indexOf(page)).filter((number) =>
            withinSeal(number) && (!selected || selected.has(number)) && !seen.has(plan.sha256 + ":" + number))
            .slice(0, SYMBOL_SEARCH_LIMITS.pages - pagesStarted + 1);
          // A single selected page of the original bytes was already measured at open.
          const sourceOnly = plan === first.plan && bytes === sourceBytes && wanted.length === 1 && wanted[0] === sourceFrame.page;
          const found = sourceOnly ? [sourceFrame]
            : bytes ? await pageFrames(thread, bytes, wanted, signal, deadline, true).catch(() => []) : [];
          if (signal.aborted) throw conflict(INTERRUPTED);
          frames = new Map(found.map((frame) => [frame.page, frame.geometry]));
        }
        const geometry = frames.get(page);
        if (!bytes || !geometry) {
          // The frames cut short by the deadline: the page is past the search's time, as the pages after it.
          if (bytes && performance.now() >= deadline) row.status = "limit";
          continue;
        }
        const exclusions = excludedAreas.filter((exclusion) => {
          const excludedPlan = entries.find(({ plan: target }) => target.answerId === exclusion.answerId)?.plan;
          return excludedPlan?.sha256 === plan.sha256 && exclusion.page === page;
        }).map(({ box }) => box);
        // The bytes of one entry are named by its answer: the example's own are known to the reader as such.
        const result = await search({ bytes, key: plan.answerId, page, geometry, answerId: plan.answerId, itemId: command.itemId,
          fileId: plan.fileId, revision: plan.sha256 }, exclusions).catch(() => {
          if (signal.aborted) throw conflict(INTERRUPTED);
          throw internalError(UNFINISHED);
        });
        if (signal.aborted) throw conflict(INTERRUPTED);
        Object.assign(row, { status: result.status, matches: result.marks.length,
          ...(result.doubtful ? { doubtful: result.doubtful } : {}), ...(result.unpresented ? { unpresented: result.unpresented } : {}),
          ...(result.setAside ? { setAside: result.setAside } : {}) });
        if (row.status === "vector" || row.status === "raster" || row.status === "limited") {
          seen.add(key);
          writes.push({ answerId: plan.answerId, page, geometry, marks: result.marks });
        }
      }
    }
    // The pages are searched: the reader lets go of the example's bytes, then the thread is another search's while this
    // one is saved.
    if (signal.aborted) throw conflict(INTERRUPTED);
    await reader.close();
    reader = null;
    taken.release();

    report.elapsedMs = Math.round(performance.now() - started);
    // A member who left meanwhile (the last plan's copy checked, the reader closed) saves nothing.
    if (signal.aborted) throw conflict(INTERRUPTED);
    const { data, error } = await createServiceRoleClient().rpc("save_takeoff_symbol_search", {
      p_tenant_id: tenantId, p_project_id: projectId, p_actor_id: userId, p_item_id: command.itemId,
      p_intent_key: command.intentKey, p_preparation_revision: preparation?.revision ?? 0,
      p_report: report,
      p_pages: writes.map(({ geometry, ...entry }) => ({ ...entry, geometry: { ...geometry, view_box: [...geometry.view_box] } })),
    });
    if (error?.message === "TAKEOFF_SYMBOL_SCOPE_CHANGED") throw conflict(SCOPE_CHANGED);
    if (error) throw mapSupabaseError(error, FAILURE);
    const result = symbolSearchResultSchema.parse(data);
    return currentSearchResult(access, result, await readPreparationRecord(context, projectId));
  } finally {
    // An interrupted search can still own the PDF reader process.
    try {
      await reader?.close();
    } finally {
      taken.release();
    }
  }
}
