import "server-only";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { asRecord } from "@/lib/value-guards";
import { readTakeoffActivityMarker } from "./activity-marker-server";
import { readTakeoffAnalysisReview } from "./analysis-review-preview-server";
import { isTakeoffEnabled, getTakeoffLevelCProcessingConfigForTenant } from "./feature-flags";
import { readHandAnalysisPlans } from "./hand-analysis-server";
import { readStoredItemList } from "./item-list-server";
import { objectReadingOffered } from "./object-reading/offered-server";
import { hasSkippedPlan, readPlanPreparationSnapshot } from "./plan-preparation-snapshot-server";
import { readAffaireTakeoffLaunchState, sealedPlanSetId } from "./launch-request-server";
import { loadTakeoffLevelStack } from "./level-stack-server";
import { getPlanFileDisplayName } from "./plan-file-display-name";
import { manifestReadingFiles, tracedReadingFiles, type ReadingFile } from "./plan-reading-provenance";
import { compareAutomaticPlans } from "./automatic-marks";
import { planReadingChoicesSchema, recoveryChoices } from "./plan-reading-choices";
import {
  comparePlanOrder,
  planReadingState,
  planSheetLocation,
  planSheetOrder,
  type PlanAttempt,
  type PlanSheet,
  type PlanSheetRow,
} from "./plan-sheet";
import type { TakeoffPreparationSnapshot } from "./preparation";
import { currentPlanCopies, recordedCopySources } from "./relaunch-plan-copies-server";
import { readItemListWriter } from "./request-activity-server";
import { resolveTakeoffRequestUnitState } from "./request-activity";
import { recoveryOf } from "./reading-recovery";
import { savedReadings } from "./reading-recovery-server";
import { describeTakeoffJobFailure, storedTakeoffFailureMessage } from "./visible-status";
import { describeStage, readingLine } from "./reading-progress";

const READ_ERROR = "Impossible de charger les plans du métré.";
export async function readPlanSheet(
  projectId: string,
  defaultPlanSetId: string | null,
  listActive: boolean,
): Promise<PlanSheet | null> {
  const { context } = await requireAffaireAccess(projectId, "read");
  const { supabase, tenantId } = context;
  if (!(await isTakeoffEnabled(tenantId, { supabase }))) return null;
  const scope = { tenantId, projectId };
  const { marker, facts } = await readTakeoffActivityMarker(context, projectId);
  const shown = facts?.shown;
  const [record, lists, stack, hand, objectsOffered, config, history, launch] = await Promise.all([
    supabase
      .from("takeoff_preparations")
      .select("revision,confirmed_at,confirmed_snapshot,draft")
      .eq("tenant_id", tenantId)
      .eq("project_id", projectId)
      .maybeSingle(),
    listActive ? readStoredItemList(supabase, scope) : null,
    loadTakeoffLevelStack({ projectId }),
    readHandAnalysisPlans(projectId),
    objectReadingOffered(tenantId),
    getTakeoffLevelCProcessingConfigForTenant(tenantId),
    readAllRows(() =>
      supabase
        .from("takeoff_jobs")
        .select(
          "id,estimate_version_id,plan_set_id,launch_unit_key,launch_request_id,status,execution_provider,analysis_outcome,analysis_finished_at,completed_at,created_at,error_code,error_message,next_retry_at,started_at,reading_progress,provider_batch_state,source_file_path,revision:preparation_snapshot->preparation_revision,objective:preparation_snapshot->preparation->objective,method:preparation_snapshot->preparation->measurement_method->>kind,choices:preparation_snapshot->plan_reading_choices",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        .eq("project_id", projectId)
        .order("created_at", { ascending: false }),
    ),
    shown && (shown.action === "take_on" || shown.action === "resume")
      ? readAffaireTakeoffLaunchState(context, projectId, { active: true, shown }) : null,
  ]);
  if (record.error || history.error) throw mapSupabaseError((record.error ?? history.error)!, READ_ERROR);
  const prepared = record.data;
  const saved = prepared?.confirmed_at ? prepared.confirmed_snapshot as unknown as TakeoffPreparationSnapshot : null;
  const snapshot = prepared && history.data?.length && (!saved || hasSkippedPlan(saved))
    ? await readPlanPreparationSnapshot(tenantId, projectId, prepared.revision, saved) ?? saved : saved;
  const draft = record.data?.draft as unknown as TakeoffPreparationSnapshot["preparation"] | null;
  const sources = snapshot?.preparation?.sources ?? draft?.sources ?? [];
  const planSetId =
    sealedPlanSetId(snapshot) ?? sources.find((s) => s.kind === "plan" && s.active)?.plan_set_id ?? defaultPlanSetId;
  const sortedJobs = (history.data ?? []).sort(
    (a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
  );
  const held = launch?.request;
  const automatic = snapshot?.preparation?.measurement_method?.kind === "automatic";
  const launchList = automatic ? null : lists;
  const predecessor = sortedJobs.find((job) => job.execution_provider !== "hand");
  const result: PlanSheet = {
    ...(held && !held.admittedAt && held.actionLabel && { held: { requestId: held.id,
      reason: held.reason && held.message ? { code: held.reason, message: held.message } : null,
      action: { kind: held.action, label: held.actionLabel, mandateRevision: held.mandateRevision },
    } }),
    marker,
    planSetId,
    revision: record.data?.revision ?? null,
    objective: snapshot?.preparation?.objective ?? null,
    predecessor: predecessor?.id ?? null,
    ...(predecessor?.launch_request_id && { outlineRequestId: predecessor.launch_request_id }),
    tokenCeiling: config.maxTotalTokens,
    listRevisionId: launchList?.row.id ?? null,
    items: launchList?.entries.map((item) => ({ id: item.item_id, label: item.label })) ?? [],
    rows: [],
    canPrepare: stack.can_write,
    handOffered: hand.offered,
    objectsOffered,
  };
  if (!planSetId) return result;
  const { data: files, error } = await readAllRows(() =>
    supabase
      .from("plan_files")
      .select("id,file_name,file_path,page_count,metadata,created_at,plan_sets!inner(project_id)", { count: "exact" })
      .eq("tenant_id", tenantId)
      .eq("plan_sets.project_id", projectId)
      .eq("plan_set_id", planSetId)
      .order("created_at"),
  );
  if (error) throw mapSupabaseError(error, READ_ERROR);
  if (!files?.length) return result;
  const attempts = new Map<string, PlanAttempt[]>();
  const fileAtPath = new Map(files.map((file) => [file.file_path, file.id]));
  const service = createServiceRoleClient();
  const requests = await readAllRowsInChunks(
    sortedJobs.flatMap((job) => job.launch_request_id ? [job.launch_request_id] : []),
    (chunk) => service.from("takeoff_launch_requests")
      .select("id,item_list_revision_id,plans:manifest->plans,asked:manifest->order->list->asked_item_ids", { count: "exact" })
      .eq("tenant_id", tenantId)
      .eq("project_id", projectId)
      .in("id", chunk),
  );
  if (requests.error) throw mapSupabaseError(requests.error, READ_ERROR);
  const requestById = new Map(requests.data?.map((request) => [request.id, request]));
  // Jobs launched together share one sealed manifest. Index its files once,
  // keeping the first occurrence just like the unindexed single-plan lookup.
  const manifests = new Map<string, { files: ReadingFile[]; byId: Map<string, ReadingFile> }>();
  const declared = new Set<string>();
  for (const request of requestById.values()) {
    const listed = manifestReadingFiles(request.plans);
    const byId = new Map<string, ReadingFile>();
    for (const file of listed) if (!byId.has(file.id)) byId.set(file.id, file);
    manifests.set(request.id, { files: listed, byId });
    if (request.item_list_revision_id && Array.isArray(request.plans)) {
      for (const plan of request.plans) {
        const logicalId = asRecord(plan)?.logical_id;
        if (typeof logicalId === "string") declared.add(logicalId.toLowerCase());
      }
    }
  }
  // A sealed launch already carries the files for all its units. Only
  // legacy or unmatched jobs need the (often identical) list of sources
  // from their individual snapshots. Read it under the same member scope.
  const unsealed = sortedJobs.filter(job => !job.launch_request_id || job.plan_set_id !== planSetId ||
    !manifests.get(job.launch_request_id)?.files.length).map(job => job.id);
  const legacy = await readAllRowsInChunks(unsealed, chunk => supabase
    .from("takeoff_jobs")
    .select("id,sources:preparation_snapshot->preparation->sources", { count: "exact" })
    .eq("tenant_id", tenantId)
    .eq("project_id", projectId)
    .in("id", chunk));
  if (legacy.error) throw mapSupabaseError(legacy.error, READ_ERROR);
  const fallback = new Map(legacy.data?.map(row => [row.id, row.sources]));
  if (unsealed.some(id => !fallback.has(id))) throw new Error(READ_ERROR);
  const ids = new Set(files.map((file) => file.id));
  const fileNames = files.map((f) => ({
    id: f.id,
    createdAt: f.created_at,
    names: [f.file_name, getPlanFileDisplayName({ ...f, metadata: asRecord(f.metadata) })],
  }));
  const jobFiles = sortedJobs.map((job) => {
    const request = job.launch_request_id ? requestById.get(job.launch_request_id) : null;
    const prior = fallback.get(job.id);
    const jobSources = (Array.isArray(prior) ? prior : []) as unknown as typeof sources;
    const unit = job.launch_unit_key?.startsWith("plan:") ? job.launch_unit_key.slice(5) : null;
    const manifest = request && job.plan_set_id === planSetId ? manifests.get(request.id) : null;
    let scoped: ReadingFile[] = manifest?.files.length
      ? manifest.files
      : jobSources.filter(s => s.kind === "plan" && s.active && s.plan_set_id === planSetId).map((p) => ({
          id: p.document_id,
          name: p.document_name,
          pages: p.pages,
        }));
    if (unit && job.plan_set_id === planSetId)
      scoped = [
        (manifest?.files.length ? manifest.byId.get(unit) : scoped.find(p => p.id === unit)) ?? {
          id: unit,
          name: null,
          pages: [],
        },
      ];
    const incomplete = !scoped.length && job.plan_set_id === planSetId && !unit && !jobSources.length;
    const direct = job.source_file_path ? fileAtPath.get(job.source_file_path) : undefined;
    if (!scoped.length && direct) scoped.push({ id: direct, pages: [], name: null });
    return { job, request, scoped, incomplete, unknown: new Set<string>() };
  });
  // Grouped jobs created before sealed manifests still carry the PDF identity on their observations and vector pages.
  const legacyIds = jobFiles.filter((entry) => entry.incomplete).map((entry) => entry.job.id);
  const [items, vectors] = await Promise.all([
    readAllRowsInChunks(legacyIds, (chunk) =>
      supabase
        .from("takeoff_items")
        .select("id,job_id,source_file_name,plan_file_id:metadata->source_document->>plan_file_id", { count: "exact" })
        .eq("tenant_id", tenantId)
        .in("job_id", chunk),
    ),
    readAllRowsInChunks(legacyIds, (chunk) =>
      supabase
        .from("takeoff_vector_pages")
        .select("id,job_id,source_file_name,plan_file_id", { count: "exact" })
        .eq("tenant_id", tenantId)
        .in("job_id", chunk),
    ),
  ]);
  if (items.error || vectors.error) throw mapSupabaseError((items.error ?? vectors.error)!, READ_ERROR);
  const traces = Map.groupBy([...(items.data ?? []), ...(vectors.data ?? [])], (entry) => entry.job_id);
  for (const { job, scoped, incomplete, unknown } of jobFiles) {
    if (incomplete) {
      const resolved = tracedReadingFiles(traces.get(job.id) ?? [], fileNames, job.created_at);
      for (const id of resolved.unknown) unknown.add(id);
      for (const file of resolved.files) {
        const existing = scoped.find((p) => p.id === file.id);
        if (existing) existing.name = file.name;
        else scoped.push(file);
      }
    }
    scoped.forEach((p) => ids.add(p.id));
  }
  const [copies, origins, recoveries] = await Promise.all([
    currentPlanCopies(
      service,
      context,
      projectId,
      planSetId,
      files.map((f) => f.id),
      "exact",
    ),
    recordedCopySources(service, tenantId, projectId, [...ids]),
    savedReadings(tenantId, context.userId, sortedJobs.filter(job => job.status === "failed").map(job => job.id)),
  ]);
  const maySend =
    requests.data?.some((request) => request.item_list_revision_id) &&
    (await readItemListWriter(service, tenantId, projectId, context.userId));
  const logical = (id: string) => origins.get(id)?.id ?? id;
  for (const { job, request, scoped, incomplete } of jobFiles) {
    const state = resolveTakeoffRequestUnitState(job);
    const failed = state === "failed" || state === "not_started" || (job.status === "failed" && !job.launch_request_id && !job.next_retry_at);
    const choices = planReadingChoicesSchema.safeParse(job.choices);
    for (const plan of scoped) {
      const key = logical(plan.id);
      const entries = attempts.get(key) ?? [];
      if (entries.at(-1)?.id === job.id) continue;
      const saved = recoveries.saved.get(job.id);
      const restored = saved && request && recoveryChoices(job.choices, request.asked, request.item_list_revision_id);
      const stop = recoveries.stops.get(job.id);
      entries.push({
        ...(failed && stop && { stage: describeStage(stop) }),
        ...(failed && !entries.length && saved && restored && (job.method === "automatic") === automatic &&
          (request?.item_list_revision_id ?? null) === result.listRevisionId && saved.planId === plan.id && saved.revision === result.revision &&
          files.some(file => file.id === plan.id) && { recovery: recoveryOf(saved) }),
        anchor:
          scoped.length > 1 || incomplete
            ? {
                id: plan.id,
                name:
                  plan.name &&
                  !scoped.some((other) => other.id !== plan.id && other.name === plan.name) &&
                  !fileNames.some((other) => other.id !== plan.id && other.names.includes(plan.name!))
                    ? plan.name
                    : null,
              }
            : null,
        sendAction:
          maySend && request?.item_list_revision_id && scoped.length === 1
            ? job.status === "completed" && !job.estimate_version_id
              ? "send"
              : job.status === "applied" && job.estimate_version_id
                ? "redistribute"
                : null
            : null,
        itemLabels: [],
        ...(!failed && (state === "queued" || state === "running") && { stage: readingLine(job, "", null).label }),
        id: job.id,
        requestId: job.launch_request_id,
        versionId: job.estimate_version_id,
        listRevisionId: request?.item_list_revision_id ?? null,
        createdAt: job.created_at,
        endedAt: job.analysis_finished_at ?? job.completed_at,
        state:
          job.execution_provider === "hand"
            ? "hand"
            : failed
              ? "failed"
              : state === "succeeded" || state === "canceled"
                ? state
                : "running",
        reason: failed ? storedTakeoffFailureMessage(job.error_code, job.error_message) ?? describeTakeoffJobFailure(job.error_code) : null,
        revision: typeof job.revision === "number" ? job.revision : null,
        objective: job.objective as PlanAttempt["objective"],
        choices: choices.success ? choices.data : restored?.itemIds ? restored : null,
        pages: plan.pages,
      });
      attempts.set(key, entries);
    }
  }
  const customized = [...attempts.values()].flat().filter((a) => a.choices?.itemIds?.length && a.listRevisionId);
  const groups = [...Map.groupBy(customized, (a) => a.listRevisionId!)];
  const historicReads = await Promise.all(groups.map(([revision, group]) => readAllRowsInChunks(
    group.flatMap((a) => a.choices!.itemIds!),
    (chunk) =>
      supabase
        .from("takeoff_list_revision_entries")
        .select("item_id,label", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("project_id", projectId)
        .eq("revision_id", revision)
        .in("item_id", chunk),
    { primaryKey: "item_id" },
  )));
  for (const [index, [, group]] of groups.entries()) {
    const historicItems = historicReads[index];
    if (historicItems.error) throw mapSupabaseError(historicItems.error, READ_ERROR);
    const labels = new Map((historicItems.data ?? []).map((item) => [item.item_id, item.label]));
    for (const attempt of group) attempt.itemLabels = attempt.choices!.itemIds!.map((id) => labels.get(id) ?? id);
  }
  const active = new Set(copies.scope);
  const placed = files
    .flatMap((file, index) => {
      const source = sources.find((s) => s.document_id === file.id);
      if (!active.has(file.id) || (source?.active === false && !source.selected_in_plan_set)) return [];
      const key = logical(file.id);
      const name = getPlanFileDisplayName({
        ...file,
        metadata: asRecord(file.metadata),
      });
      const placements = stack.levels.flatMap((l) => l.plans
        .filter((p) => p.source_id === key || p.source_id === file.id)
        .map((p) => ({ building: l.building, level: l.level, rank: l.rank, zone: p.zone })));
      const [level] = placements;
      const order = planSheetOrder(name, level?.level ?? source?.plan_identity?.level, level?.zone);
      const row: PlanSheetRow = {
        id: file.id,
        key,
        name,
        location: planSheetLocation(name, placements, source?.plan_identity),
        uncertainCoverage: jobFiles.some(
          ({ job, scoped, incomplete, unknown }) =>
            incomplete &&
            job.execution_provider !== "hand" &&
            (file.created_at <= job.created_at || unknown.has(file.id)) &&
            !scoped.some((p) => logical(p.id) === key),
        ),
        attempts: attempts.get(key) ?? [],
        pages: source?.pages ?? [],
        pageCount: source?.sealed_page_count ?? file.page_count,
        confirmed: !!snapshot && source?.active === true,
        hand: hand.plans.find((p) => p.plan_file_id === file.id) ?? null,
        pending: null,
        proposals: [],
      };
      return [
        {
          row,
          index,
          rank: order.rank ?? level?.rank ?? Infinity,
          zone: order.zone,
        },
      ];
    })
    .sort(comparePlanOrder);
  result.rows = placed.map(({ row }) => row);
  // The launch dialog must not offer items without list ordering. Read only the member's
  // existing list for the summary and resume label, as in the list of postes.
  if ((!listActive || automatic) && result.rows.some((row) => row.attempts.some((a) => a.listRevisionId && a.state === "succeeded"))) {
    const stored = lists ?? await readStoredItemList(supabase, scope);
    if (stored) result.reviewList = { revisionId: stored.row.id, items: stored.entries.map(({ item_id, label }) => ({ id: item_id, label })) };
  }
  const effective = result.rows.flatMap((row) => {
    const { effective: job } = planReadingState(row.attempts);
    return job ? [{ row, job }] : [];
  });
  // Proof belongs to the successful job, even after a new draft has invalidated the launch snapshot.
  // Attempts follow a logical plan across revisions, but marks belong only to the file actually read.
  const automaticFiles = new Map(sortedJobs.filter(job => job.method === "automatic").map(job => [job.id, job.launch_unit_key]));
  const jobs = new Map(effective.flatMap(({ row, job }) => job.requestId && !job.listRevisionId && automaticFiles.get(job.id) === "plan:" + row.id
    ? [[job.id, { request: job.requestId, fileId: row.id, file: row.name }] as const] : []));
  if (jobs.size) {
    const marks = await readAllRowsInChunks([...jobs.keys()], chunk => supabase.from("takeoff_results")
      .select("job_id,pages:provider_meta->automatic_marks", { count: "exact" })
      .eq("tenant_id", tenantId).in("job_id", chunk), { primaryKey: "job_id" });
    if (marks.error) throw mapSupabaseError(marks.error, READ_ERROR);
    result.automaticChecks = compareAutomaticPlans((marks.data ?? []).flatMap(({ job_id, pages }) => {
      const plan = jobs.get(job_id);
      return plan ? [{ ...plan, pages }] : [];
    }));
  }
  const proposals = await readAllRowsInChunks(
    effective.flatMap(({ row }) =>
      row.attempts.filter((a) => a.listRevisionId && a.state === "succeeded").map((a) => a.id),
    ),
    (chunk) =>
      supabase
        .from("takeoff_item_answers")
        .select("id,item_id,job_id,plan_logical_id,quantity,unit,searched_pages,comparison_only,reading_revision", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("project_id", projectId)
        .or("comparison_only.eq.true,replaces_answer_id.not.is.null")
        .in("job_id", chunk),
  );
  if (proposals.error) throw mapSupabaseError(proposals.error, READ_ERROR);
  const decisions = await readAllRowsInChunks(
    (proposals.data ?? []).map((p) => p.item_id),
    (chunk) =>
      supabase
        .from("takeoff_item_review_events")
        .select("id,item_id,plan_logical_id,note:after->>note", {
          count: "exact",
        })
        .eq("event", "entered")
        .like("after->>note", "Relecture de % · réponse %")
        .eq("tenant_id", tenantId)
        .eq("project_id", projectId)
        .in("item_id", chunk),
  );
  if (decisions.error) throw mapSupabaseError(decisions.error, READ_ERROR);
  // An adoption can leave older comparisons in history. Only propose readings newer than the retained one.
  const retainedRevisions = new Map<string, number>();
  for (const answer of proposals.data ?? []) {
    if (answer.comparison_only) continue;
    const key = [answer.item_id, answer.plan_logical_id].join("/");
    retainedRevisions.set(key, Math.max(retainedRevisions.get(key) ?? 0, answer.reading_revision));
  }
  const byJob = Map.groupBy((proposals.data ?? []).filter((answer) => answer.comparison_only &&
    answer.reading_revision > (retainedRevisions.get([answer.item_id, answer.plan_logical_id].join("/")) ?? 0)),
    (answer) => answer.job_id);
  const accepted = new Set(
    (decisions.data ?? []).map((entry) =>
      [entry.plan_logical_id, entry.item_id, entry.note?.split(" · réponse ").at(-1)].join("/"),
    ),
  );
  // Historical sheets can name many files outside the sealed list readings.
  // A missing manifest key is only a hint: the member's table facets (same
  // takeoff_item_table_pairs as the scoped reader) decide which have no pair.
  const uncertain = effective.flatMap(({ row, job }) =>
    job.listRevisionId && !declared.has(row.key.toLowerCase()) ? [row.key.toLowerCase()] : []);
  const absent = new Set<string>();
  if (uncertain.length >= 8) {
    const present = await readAllRowsInChunks(uncertain, chunk => supabase
      .rpc("count_takeoff_item_table", { p_tenant_id: tenantId, p_project_id: projectId }, { count: "exact" })
      .select("value").eq("facet", "plan").in("value", chunk), { primaryKey: "value" });
    if (present.error) throw mapSupabaseError(present.error, READ_ERROR);
    for (const key of uncertain) absent.add(key);
    for (const { value } of present.data ?? []) absent.delete(value.toLowerCase());
  }
  const labels = new Map((result.reviewList?.items ?? result.items).map((item) => [item.id, item.label]));
  await readCounters(effective, async ({ row, job }) => {
    for (const attempt of row.attempts) {
      if (byJob.has(attempt.id)) attempt.sendAction = null;
    }
    const pending = new Set<string>();
    const offered = new Set<string>();
    // Keep the most recent proposal for each poste, even when the last request asked for other postes.
    for (const attempt of row.attempts) {
      for (const answer of byJob.get(attempt.id) ?? []) {
        if (answer.plan_logical_id !== row.key || offered.has(answer.item_id)) continue;
        offered.add(answer.item_id);
        if (accepted.has([row.key, answer.item_id, answer.id].join("/"))) continue;
        row.proposals.push({
          id: answer.id,
          jobId: attempt.id,
          itemId: answer.item_id,
          label: labels.get(answer.item_id) ?? "Poste de la liste précédente",
          quantity: answer.quantity,
          unit: answer.unit,
          pages: answer.searched_pages,
        });
        pending.add(answer.item_id);
      }
    }
    if (!job.listRevisionId) {
      const review = await readTakeoffAnalysisReview(
        supabase,
        { ...scope, jobIds: [job.id], file: job.anchor },
        null,
      );
      row.pending = (review?.pending ?? 0) + pending.size;
      return;
    }
    if (absent.has(row.key.toLowerCase())) {
      row.pending = pending.size;
      return;
    }
    // Ask the same scoped table as the review. Previous successes still own items omitted from a partial relaunch.
    let offset = 0;
    for (;;) {
      const { data, error } = await supabase
        .rpc("read_takeoff_item_table", {
          p_tenant_id: tenantId,
          p_project_id: projectId,
          p_plan_logical_id: row.key,
          p_states: ["measured", "uncertain"],
          p_decisions: ["pending"],
          p_offset: offset,
          p_limit: 1000,
        })
        // In a single logical plan each measured or uncertain item has one
        // reading (takeoff_item_reading_pairs). Leave its answer and proof in SQL.
        .select("item_id,matching_items,sent:readings->0->sent");
      if (error) throw mapSupabaseError(error, READ_ERROR);
      for (const record of data ?? []) {
        if (record.sent === false) pending.add(record.item_id);
      }
      offset += data?.length ?? 0;
      if (!data?.length || offset >= data[0].matching_items) break;
    }
    row.pending = pending.size;
  });
  return result;
}

// Leave capacity for an operator's preview and writes when refreshing a
// dossier with many readings. Finish outstanding reads before reporting a failure.
async function readCounters<T>(plans: T[], read: (plan: T) => Promise<void>) {
  let next = 0;
  let failed = false;
  const workers = await Promise.allSettled(Array.from({ length: Math.min(8, plans.length) }, async () => {
    try {
      while (!failed && next < plans.length) await read(plans[next++]);
    } catch (error) {
      failed = true;
      throw error;
    }
  }));
  for (const result of workers) if (result.status === "rejected") throw result.reason;
}
