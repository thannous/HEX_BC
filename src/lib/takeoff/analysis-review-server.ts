import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { mapSupabaseError, notFound } from "@/lib/http/api-response";
import { asRecord, toNonEmptyString } from "@/lib/value-guards";
import { assertTakeoffEnabled } from "./feature-flags";
import { readOrdered } from "./item-list-server";
import { loadAnalysisReviewLines } from "./item-table-server";
import { TAKEOFF_ITEM_ANSWER_OUTCOMES } from "./item-answers";
import { readTakeoffVisibleSources } from "./source-visibility-server";
import type { AnalysisReview, AnalysisReviewEvidence, AnalysisReviewPage } from "./analysis-review";
import type { ItemDetailQueueRequest } from "./item-detail-client";

const READ_FAILURE = "Impossible de lire les postes de cette analyse.";
const PAGE_SIZE = 25;

const bases: Record<string, string> = {
  dimensioned: "Cotes explicites",
  calibrated: "Plan calibré",
  documented: "Données documentées",
  documentary_evidence: "Preuves propres à chaque poste",
};

async function reviewScope(projectId: string, jobId: string) {
  const access = await requireAffaireAccess(projectId, "read");
  const { project, context: { supabase, tenantId } } = access;
  await assertTakeoffEnabled(tenantId, { supabase });
  const { data: job, error } = await supabase.from("takeoff_jobs")
    .select("id,source_file_name,created_at,completed_at,launch_request_id,preparation_snapshot")
    .eq("tenant_id", tenantId).eq("project_id", project.id).eq("id", jobId).maybeSingle();
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  if (!job?.launch_request_id) throw notFound("Analyse introuvable.");
  const { data: request, error: requestError } = await supabase.from("takeoff_launch_requests").select("item_list_revision_id")
    .eq("tenant_id", tenantId).eq("project_id", project.id).eq("id", job.launch_request_id).maybeSingle();
  if (requestError) throw mapSupabaseError(requestError, READ_FAILURE);
  if (!request?.item_list_revision_id) throw notFound("Liste de cette analyse introuvable.");
  return { access, job, sealedListId: request.item_list_revision_id };
}

async function readPage(
  scope: Awaited<ReturnType<typeof reviewScope>>, planKey: string, selection: ItemDetailQueueRequest, expectedRevision?: string | null,
): Promise<AnalysisReviewPage> {
  const { access, job, sealedListId } = scope;
  const { project, context: { tenantId, supabase } } = access;
  const inProject = { tenant_id: tenantId, project_id: project.id };
  const [answered, list] = await Promise.all([
    readOrdered((from, to) => supabase.from("takeoff_item_answers").select("item_id,outcome", { count: "exact" })
      .match(inProject).eq("job_id", job.id).eq("plan_logical_id", planKey)
      .order("item_id").range(from, to)),
    supabase.from("takeoff_list_revisions").select("id").match(inProject).order("revision", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (list.error) throw mapSupabaseError(list.error, READ_FAILURE);
  const listRevisionId = list.data?.id ?? null;
  if (expectedRevision !== undefined && listRevisionId !== expectedRevision) {
    return { listRevisionId, page: { lines: [], total: 0, offset: 0, limit: PAGE_SIZE, focusFound: false },
      canReview: false, names: {}, plans: [], evidence: {}, withdrawnCount: 0, notFoundCount: 0, firstNotFoundItemId: null, firstFoundItemId: null };
  }
  const outcomes = new Map(answered.map(({ item_id, outcome }) => [item_id, outcome]));
  const entries = listRevisionId ? await readOrdered((from, to) => supabase.from("takeoff_list_revision_entries")
    .select("item_id", { count: "exact" }).match(inProject).eq("revision_id", listRevisionId).order("position").range(from, to)) : [];
  const orderedIds = entries.map(({ item_id }) => item_id).filter((id) => outcomes.has(id));
  const measuredIds = orderedIds.filter((id) => outcomes.get(id) === "measured");
  const uncertainIds = orderedIds.filter((id) => outcomes.get(id) === "uncertain");
  const notFoundIds = orderedIds.filter((id) => outcomes.get(id) === "not_found");
  const itemIds = [...measuredIds, ...uncertainIds, ...notFoundIds];
  const notFoundItems = { notFoundCount: notFoundIds.length, firstNotFoundItemId: notFoundIds[0] ?? null,
    firstFoundItemId: measuredIds[0] ?? uncertainIds[0] ?? null };
  const withdrawnCount = outcomes.size - orderedIds.length;
  const focused = selection.kind === "focus" ? itemIds.indexOf(selection.itemId) : -1;
  const offset = selection.kind === "page" ? selection.offset : focused < 0 ? 0 : Math.floor(focused / PAGE_SIZE) * PAGE_SIZE;
  const pageIds = itemIds.slice(offset, offset + PAGE_SIZE);
  if (pageIds.length === 0) {
    return { listRevisionId, page: { lines: [], total: itemIds.length, offset, limit: PAGE_SIZE, focusFound: false },
      canReview: false, names: {}, plans: [], evidence: {}, withdrawnCount, ...notFoundItems };
  }

  const page = await loadAnalysisReviewLines(access, planKey, pageIds);
  // A concurrent list revision cannot change the lines offered to this already open review.
  if (page.list?.revisionId !== listRevisionId) {
    return { listRevisionId: page.list?.revisionId ?? null, page: { lines: [], total: 0, offset: 0, limit: PAGE_SIZE, focusFound: false },
      canReview: false, names: {}, plans: [], evidence: {}, withdrawnCount: 0, notFoundCount: 0, firstNotFoundItemId: null, firstFoundItemId: null };
  }
  const linesById = new Map(page.lines.map((line) => [line.itemId, line]));
  const lines = pageIds.flatMap((id) => {
    const line = linesById.get(id);
    return line ? [line] : [];
  });
  const historicalIds = lines.filter((line) => !line.readings.some(({ planKey: key, answer }) =>
    key === planKey && answer?.jobId === job.id)).map(({ itemId }) => itemId);
  const evidence: Record<string, AnalysisReviewEvidence> = {};

  if (historicalIds.length > 0) {
    const [answers, references] = await Promise.all([
      supabase.from("takeoff_item_answers").select("item_id,plan_file_id,outcome,quantity,unit,reasons,searched_pages,observations:takeoff_item_answer_observations!takeoff_item_answer_observations_answer_fkey(id,ordinal,page,evidence,method)")
        .match(inProject).eq("job_id", job.id).eq("plan_logical_id", planKey).in("item_id", historicalIds),
      supabase.from("takeoff_list_revision_entries").select("item_id,reference_quantity,expected_unit")
        .match(inProject).eq("revision_id", sealedListId).in("item_id", historicalIds),
    ]);
    if (answers.error) throw mapSupabaseError(answers.error, READ_FAILURE);
    if (references.error) throw mapSupabaseError(references.error, READ_FAILURE);
    const visible = await readTakeoffVisibleSources({ supabase, tenantId, projectId: project.id,
      ids: (answers.data ?? []).map(({ plan_file_id }) => plan_file_id) });
    const byItem = new Map((references.data ?? []).map((reference) => [reference.item_id, reference]));
    for (const answer of answers.data ?? []) {
      if (visible !== "all" && !visible.planFiles.has(answer.plan_file_id)) continue;
      const outcome = TAKEOFF_ITEM_ANSWER_OUTCOMES.find((entry) => entry === answer.outcome);
      if (!outcome) continue;
      const reference = byItem.get(answer.item_id);
      evidence[answer.item_id] = {
        outcome,
        quantity: answer.quantity !== null && answer.unit ? { value: answer.quantity, unit: answer.unit } : null,
        reference: reference?.reference_quantity == null ? null : { value: reference.reference_quantity, unit: reference.expected_unit },
        reason: toNonEmptyString(asRecord(Array.isArray(answer.reasons) ? answer.reasons[0] : null)?.text),
        pages: answer.searched_pages ?? [],
        observations: [...(answer.observations ?? [])].sort((a, b) => a.ordinal - b.ordinal)
          .map(({ id, page, evidence, method }) => ({ id, page, evidence, method })),
      };
    }
  }

  return { listRevisionId, page: { lines, total: itemIds.length, offset, limit: PAGE_SIZE, focusFound: focused >= 0 && linesById.has(itemIds[focused]) },
    canReview: page.canReview, names: page.names, plans: page.plans, evidence, withdrawnCount, ...notFoundItems };
}

export async function readAnalysisReviewPage(
  projectId: string, jobId: string, planKey: string, selection: ItemDetailQueueRequest, expectedRevision: string | null,
) {
  return readPage(await reviewScope(projectId, jobId), planKey, selection, expectedRevision);
}

export async function openAnalysisReview(
  projectId: string, jobId: string, planKey: string, versionId: string | null, itemId: string | null,
): Promise<AnalysisReview> {
  const scope = await reviewScope(projectId, jobId);
  const { job, access: { project, context: { tenantId, supabase } } } = scope;
  const [initial, list] = await Promise.all([
    readPage(scope, planKey, itemId ? { kind: "focus", itemId } : { kind: "page", offset: 0 }),
    supabase.from("takeoff_list_revisions").select("revision,sources").eq("tenant_id", tenantId).eq("project_id", project.id)
      .eq("id", scope.sealedListId).maybeSingle(),
  ]);
  if (list.error) throw mapSupabaseError(list.error, READ_FAILURE);
  const source = asRecord(list.data?.sources);
  const title = toNonEmptyString(source?.title);
  const filename = toNonEmptyString(source?.filename);
  const listSource = source?.kind === "template" && title
    ? `Gabarit ${title}${typeof source.version === "number" ? ` · version ${source.version}` : ""}`
    : source?.kind === "dpgf" ? filename ? `DPGF · ${filename}` : "DPGF du dossier" : null;
  const prep = asRecord(asRecord(job.preparation_snapshot)?.preparation);
  const basis = toNonEmptyString(asRecord(prep?.conventions)?.measurement_basis);
  return { jobId: job.id, requestId: job.launch_request_id ?? undefined, planKey, planName: job.source_file_name, at: job.completed_at ?? job.created_at, versionId,
    method: basis ? bases[basis] ?? null : null, listSource, listRevision: list.data?.revision ?? null, initial };
}
