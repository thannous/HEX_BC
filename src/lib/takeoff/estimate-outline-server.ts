import "server-only";

import { randomBytes } from "node:crypto";
import { canWriteAffaireItemList, requireAffaireAccess } from "@/lib/affaires/access-server";
import { conflict, forbidden, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { asRecord, toNonEmptyString } from "@/lib/value-guards";
import type { TakeoffAnalysisTarget } from "./analysis-settings-contract";
import { takeoffArrivalReview } from "./arrival-selection";
import { compareAutomaticPlans } from "./automatic-marks";
import { buildEstimateOutline, type EstimateOutline, type OutlineObservation } from "./estimate-outline";
import { readOutlinePreview } from "./estimate-outline-preview-server";
import type { editOutlinePlan } from "./estimate-outline-plans-server";
import { annotateDialogue, publishedZone, receivedFor } from "./estimate-outline-dialogue";
import { readOutlineDraft, outlineFamily } from "./estimate-outline-context";
import { applyOutlineDraft, editOutline, type OutlineEditCommand } from "./estimate-outline-draft";
import { groupOutline } from "./outline-families";
import { assertTakeoffEnabledForPolledRead } from "./feature-flags";
import { readSealedItemListItems } from "./item-list-server";
import { getPlanFileDisplayName } from "./plan-file-display-name";
import { postesAskedBy } from "./poste-reading-bounds";
import { savedReadings } from "./reading-recovery-server";
import { interruptedControl } from "./control-diagnostic";
import { checkUnit } from "./written-quantity";

type Client = Awaited<ReturnType<typeof requireAffaireAccess>>["context"]["supabase"];
const FAILURE = "Impossible de lire la structure provisoire du devis.";

async function readPostes(client: Client, tenantId: string, projectId: string, revisionId: string, requestIds: string[]) {
  // Only the selection is server-only. The request, its revision and the entries themselves are member reads.
  const [revision, selection] = await Promise.all([
    client.from("takeoff_list_revisions").select("item_count")
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("id", revisionId).maybeSingle(),
    selectInChunks(requestIds, chunk => createServiceRoleClient().from("takeoff_launch_requests")
      .select("id,asked:manifest->order->list->asked_item_ids")
      .eq("tenant_id", tenantId).eq("project_id", projectId).in("id", chunk).eq("item_list_revision_id", revisionId)),
  ]);
  if (revision.error || selection.error) throw mapSupabaseError((revision.error ?? selection.error)!, FAILURE);
  if (!revision.data || selection.data.length !== requestIds.length) throw notFound("Liste des postes indisponible.");
  const selected = new Set<string>();
  let all = false;
  for (const { asked } of selection.data) {
    if (asked == null) { all = true; continue; }
    if (!Array.isArray(asked) || !asked.every(id => typeof id === "string")) throw new Error(FAILURE);
    for (const id of asked) selected.add(id);
  }
  const items = await readSealedItemListItems(client, { tenantId, projectId, revisionId, itemCount: revision.data.item_count });
  const scoped = postesAskedBy(items, all ? null : [...selected]);
  if (!scoped) throw new Error(FAILURE);
  return scoped;
}

async function readEstimate(client: Client, tenantId: string, projectId: string, versionId: string, family: Set<string>) {
  const version = await client.from("estimate_versions").select("id")
    .eq("tenant_id", tenantId).eq("project_id", projectId).eq("id", versionId).maybeSingle();
  if (version.error) throw mapSupabaseError(version.error, FAILURE);
  if (!version.data) return [];
  const { data, error } = await readAllRows(() => client.from("estimate_items")
    .select("id,parent_id,item_type,position,title,unit_code,source_job_id", { count: "exact" })
    .eq("tenant_id", tenantId).eq("version_id", versionId).order("position"));
  if (error) throw mapSupabaseError(error, FAILURE);
  // Reusing our own sent lines would replace manual branch identities on the next poll.
  return (data ?? []).filter(row => !row.source_job_id || !family.has(row.source_job_id));
}

async function listResults(client: Client, tenantId: string, projectId: string, jobs: string[], revisionId: string): Promise<OutlineObservation[]> {
  const { data, error } = await readAllRowsInChunks(jobs, ids => client.from("takeoff_item_answers")
    .select("id,job_id,item_id,plan_file_id,plan_logical_id,reading_revision,comparison_only,outcome,quantity,unit,candidate_quantity,candidate_unit,searched_pages",
      { count: "exact" })
    .eq("tenant_id", tenantId).eq("project_id", projectId).eq("list_revision_id", revisionId)
    .in("job_id", ids));
  if (error) throw mapSupabaseError(error, FAILURE);
  const rows = data ?? [];
  const latest = new Map<string, typeof rows[number]>();
  for (const row of rows) {
    const key = JSON.stringify([row.item_id, row.plan_logical_id]);
    if ((latest.get(key)?.reading_revision ?? -1) < row.reading_revision) latest.set(key, row);
  }
  return [...latest.values()].flatMap(row => row.outcome === "not_found" ? [] : [{
    jobId: row.job_id, id: row.id, itemId: row.item_id, label: "", category: null, stage: "published" as const,
    fileId: row.plan_file_id, name: null, page: row.searched_pages.length === 1 ? row.searched_pages[0] : null,
    quantity: row.quantity ?? row.candidate_quantity, unit: row.unit ?? row.candidate_unit,
    note: row.comparison_only ? "Proposition à comparer" : row.outcome === "uncertain" ? "Quantité à confirmer" : "À relire",
  }]);
}

// The control records its reading alongside the evidence. Never promote it to a measured quantity.
function controlNote(row: { quantity: number; unit: string; evidence: string | null }) {
  const value = row.evidence?.split("Contrôle indépendant ").slice(1).at(-1)?.split(" · ")[0];
  if (value === "non vérifiable") return "Contrôle non concluant";
  const parts = value?.match(/^(\d+(?:\.\d+)?) ([^·\n]{1,40})$/u);
  return parts && (Number(parts[1]) !== row.quantity || checkUnit(parts[2]) !== checkUnit(row.unit))
    ? "Écart au contrôle · " + value : null;
}

async function freeResults(client: Client, tenantId: string, jobs: string[]): Promise<OutlineObservation[]> {
  const { data, error } = await readAllRowsInChunks(jobs, ids => client.from("takeoff_items")
    .select("id,job_id,designation,quantity,unit,source_page,source_file_name,metadata,is_excluded,exclusion_reason,is_verified,rules_stale,confidence,evidence",
      { count: "exact" })
    .eq("tenant_id", tenantId).in("job_id", ids));
  if (error) throw mapSupabaseError(error, FAILURE);
  return (data ?? []).flatMap(row => {
    const pending = takeoffArrivalReview(row);
    if (row.is_excluded && !pending) return [];
    const metadata = asRecord(row.metadata);
    const source = asRecord(metadata?.source_document);
    const fileId = toNonEmptyString(source?.plan_file_id);
    return [{
      jobId: row.job_id, id: row.id, itemId: null, label: row.designation, category: toNonEmptyString(metadata?.category),
      stage: row.is_verified ? "verified" as const : "published" as const,
      ...(metadata && "outline_section" in metadata && { suggestion: toNonEmptyString(metadata.outline_section) }),
      fileId, name: source?.kind === "job_upload" ? row.source_file_name : null,
      page: row.source_page, quantity: row.quantity, unit: row.unit,
      note: pending?.reason ?? (row.rules_stale ? "Contrôles à actualiser" : row.is_verified ? null
        : row.confidence !== null && row.confidence < 0.8 ? controlNote(row) ?? "Mesure à contrôler" : "Quantité à vérifier"),
    }];
  });
}

/** Read the selected analysis only, under the same tenant, affaire and job policies as its review. */
export async function readEstimateOutline(projectId: string, target: TakeoffAnalysisTarget, viewerKey: string,
  // Only an edit can attach a plan. The preview and send routes must not load PDF readers or the analysis worker.
  edit?: { expected: number; command: OutlineEditCommand; editPlan: typeof editOutlinePlan }): Promise<EstimateOutline> {
  const { context: { supabase, tenantId, userId }, project: affaire } = await requireAffaireAccess(projectId, edit ? "write" : "read");
  if (viewerKey !== tenantId + ":" + userId) throw forbidden("Votre session a changé. Rechargez la page.");
  await assertTakeoffEnabledForPolledRead(tenantId, { supabase, failedRead: () => new Error(FAILURE) });
  const service = createServiceRoleClient();
  const readJobs = (scope: "id" | "launch_request_id", ids: string[]) => readAllRowsInChunks(ids, chunk => supabase.from("takeoff_jobs")
    .select("id,launch_request_id,launch_unit_key,status,execution_provider,estimate_version_id,next_retry_at,analysis_outcome",
      { count: "exact" })
    .eq("tenant_id", tenantId).eq("project_id", projectId)
    .in(scope, chunk).order("created_at"));
  const jobs = await readJobs(target.kind === "job" ? "id" : "launch_request_id", [target.id]);
  if (jobs.error) throw mapSupabaseError(jobs.error, FAILURE);
  let visible = (jobs.data ?? []).filter(job => job.execution_provider !== "hand");
  const requestId = target.kind === "request" ? target.id : visible[0]?.launch_request_id;
  if (target.kind === "job" && !visible.length) throw notFound("Analyse introuvable.");
  if (target.kind === "job" && requestId) return readEstimateOutline(projectId, { kind: "request", id: requestId }, viewerKey, edit);
  const request = requestId ? await supabase.from("takeoff_launch_requests").select("state,outcome,item_list_revision_id")
    .eq("tenant_id", tenantId).eq("project_id", projectId).eq("id", requestId).maybeSingle() : null;
  if (request?.error) throw mapSupabaseError(request.error, FAILURE);
  if (requestId && !request?.data) throw notFound("Analyse introuvable.");
  const family = await outlineFamily(service, tenantId, projectId, target.id, true);
  if (family.id !== target.id) return readEstimateOutline(projectId, { kind: family.kind, id: family.id }, viewerKey, edit);
  if (family.children?.length) {
    const linked = await readJobs("launch_request_id", family.children);
    if (linked.error) throw mapSupabaseError(linked.error, FAILURE);
    visible.push(...(linked.data ?? []).filter(job => job.execution_provider !== "hand"));
  }
  const replaced = new Set(family.replaced);
  visible = visible.filter(job => !replaced.has(job.id));
  const revision = request?.data?.item_list_revision_id;
  const completed = visible.filter(job => job.status === "completed" || job.status === "applied").map(job => job.id);
  const active = visible.filter(job => job.status === "processing");
  const done = new Set(completed);
  const plans = new Map(visible.flatMap(job => done.has(job.id) && !revision && job.launch_unit_key?.startsWith("plan:")
    ? [[job.id, job.launch_unit_key.slice(5)] as const] : []));
  const versions = [...new Set(visible.flatMap(job => job.estimate_version_id ? [job.estimate_version_id] : []))];
  const [postes, estimate, published, access, saved, canEdit, marks] = await Promise.all([
    revision && requestId ? readPostes(supabase, tenantId, projectId, revision,
      [...new Set([requestId, ...visible.flatMap(job => job.launch_request_id ? [job.launch_request_id] : [])])]) : [],
    !revision && versions.length === 1 ? readEstimate(supabase, tenantId, projectId, versions[0], done) : [],
    revision ? listResults(supabase, tenantId, projectId, completed, revision) : freeResults(supabase, tenantId, completed),
    supabase.rpc("can_access_takeoff_project", { p_project_id: projectId, p_tenant_id: tenantId }),
    readOutlineDraft(service, tenantId, projectId, target),
    canWriteAffaireItemList(projectId),
    readAllRowsInChunks([...plans.keys()], ids => supabase.from("takeoff_results")
      .select("job_id,pages:provider_meta->automatic_marks", { count: "exact" })
      .eq("tenant_id", tenantId).in("job_id", ids), { primaryKey: "job_id" }),
  ]);
  if (marks.error) throw mapSupabaseError(marks.error, FAILURE);
  if (edit && !canEdit) throw forbidden("Modification de la structure non autorisée.");
  // Only a member who may read all the plans can see unpublished fragments.
  const allowed = access?.data === true && !access.error;
  const previews = allowed ? await Promise.all(active.map(job =>
    readOutlinePreview(service, tenantId, projectId, job.id))) : [];
  const stopped = allowed ? visible.filter(job => family.stops?.[job.id] && !previews[active.indexOf(job)]) : [];
  const failures = stopped.filter(job => job.status === "failed").map(job => job.id);
  const [{ saved: recoveries }, diagnostics] = await Promise.all([
    savedReadings(tenantId, userId, failures),
    selectInChunks(failures, chunk => supabase.from("takeoff_results").select("job_id,control:raw_response->control")
      .eq("tenant_id", tenantId).in("job_id", chunk)),
  ]);
  if (diagnostics.error) throw mapSupabaseError(diagnostics.error, FAILURE);
  const controls = stopped.filter(job => job.status === "failed").map(job => {
    const preview = family.stops![job.id];
    const control = diagnostics.data.find(d => d.job_id === job.id)?.control;
    const saved = recoveries.get(job.id);
    return { job: job.id, name: preview.rows[0]?.name ?? "Plan", ...interruptedControl(job.id, preview.rows, control),
      canResume: canEdit && saved?.mode === "automatic" && saved.calls % 2 === 1 };
  });
  for (const job of stopped) {
    const snapshot = family.stops![job.id];
    previews.push({ ...snapshot, rows: snapshot.rows.map(row => row.stage === "first" ? { ...row, note: "Non contrôlé" } : row) });
  }
  const messages = allowed ? family.messages ?? {} : {};
  const conversations = visible.flatMap(job => messages[job.id] ? [messages[job.id]] : []);
  for (const row of published) {
    if (!row.jobId) continue;
    row.received = receivedFor(row, messages[row.jobId]);
    row.zone = publishedZone(row, messages[row.jobId]);
  }
  const observations = [...published, ...previews.flatMap(preview => preview?.rows ?? [])];
  const ids = [...new Set([...plans.values(), ...(saved.outline.plans ?? []).map(plan => plan.file),
    ...(edit?.command.kind === "attach" ? [edit.command.file] : []),
    ...(saved.outline.answers ?? []).flatMap(a => a.file ? [a.file] : []),
    ...conversations.flatMap(m => m.questions.flatMap(q => q.file ? [q.file] : [])), ...observations.flatMap(row => row.fileId ? [row.fileId] : [])])];
  const names = await selectInChunks(ids, chunk => supabase.from("plan_files")
    .select("id,file_name,metadata,plan_sets!inner(project_id)").eq("tenant_id", tenantId)
    .eq("plan_sets.project_id", projectId).in("id", chunk));
  if (names.error) throw mapSupabaseError(names.error, FAILURE);
  const labels = new Map(names.data.map(file => [file.id, getPlanFileDisplayName({ ...file, metadata: asRecord(file.metadata) })]));
  const checks = compareAutomaticPlans((marks.data ?? []).flatMap(({ job_id, pages }) => {
    const fileId = plans.get(job_id);
    const file = fileId && labels.get(fileId);
    return file && fileId && requestId ? [{ request: requestId, fileId, file, pages }] : [];
  }));
  for (const row of observations) {
    if (row.fileId) row.name = labels.get(row.fileId) ?? null;
  }
  const grouped = groupOutline(buildEstimateOutline({ postes, estimate, observations }), saved.outline, affaire.lot_name);
  let outline = grouped.outline;
  // A reply may predate a failed unit's retry. Keep the saved provenance,
  // and project it onto the sole successful successor for this exact file.
  const successors = Map.groupBy([...plans], ([, file]) => file);
  function project() {
    const result = applyOutlineDraft(grouped.base, outline);
    if (allowed) result.count = annotateDialogue(result.sections, {
      ...outline, answers: outline.answers?.map(answer => {
        const jobs = answer.file && replaced.has(answer.job) ? successors.get(answer.file) : null;
        return jobs?.length === 1 ? { ...answer, job: jobs[0][0] } : answer;
      }),
    }, conversations, labels, grouped.aliases);
    return result;
  }
  let structure = project();
  let draftRevision = saved.revision;
  if (edit) {
    const changed = () => conflict("Une autre modification a été enregistrée. Vérifiez le classement puis réessayez.");
    if (edit.expected !== saved.revision) throw changed();
    const command = edit.command;
    outline = command.kind === "attach" || command.kind === "reserve"
      ? await edit.editPlan(projectId, viewerKey, target, revision ?? null, outline, command)
      : editOutline(structure.sections, outline, command, () => randomBytes(12).toString("hex"));
    structure = project();
    const result = await service.rpc("takeoff_outline_draft", {
      p_tenant_id: tenantId, p_project_id: projectId, p_kind: target.kind, p_target_id: target.id,
      p_editor: userId, p_expected: edit.expected, p_outline: outline,
    });
    if (result.error) throw mapSupabaseError(result.error, "Impossible d’enregistrer le classement.");
    if (result.data !== edit.expected + 1) throw changed();
    draftRevision = edit.expected + 1;
  }
  return {
    ...structure, targetId: target.id,
    reviewedPlans: Array.from(plans, ([job, file]) => ({ job, file, name: labels.get(file) ?? "Plan",
      version: visible.find(j => j.id === job)?.estimate_version_id ?? null })),
    aliases: Object.fromEntries(grouped.aliases), canEdit, revision: draftRevision, checks, controls,
    plans: outline.plans?.filter(plan => labels.has(plan.file)).map(({ file }) => {
      const job = visible.find(item => item.launch_unit_key === "plan:" + file);
      const status = !job ? "Rattaché · lecture à confirmer" : done.has(job.id) ? "Lu · à vérifier"
        : job.status === "processing" ? "Lecture en cours" : job.status === "pending" ? "En attente" : "Lecture interrompue";
      return { file, name: labels.get(file) ?? "Plan ajouté", status, launched: Boolean(job) };
    }),
    waiting: request?.data?.state === "blocked" || request?.data?.state === "not_eligible",
    limited: previews.some(preview => preview?.limited),
    live: (target.kind === "request" && ["admitted", "evaluating"].includes(request?.data?.state ?? ""))
      || visible.some(job => job.status === "pending" || job.status === "processing" ||
        (job.status === "failed" && job.next_retry_at && !job.analysis_outcome)),
    interrupted: request?.data?.state === "superseded" || visible.some(job => job.status === "failed" || job.status === "canceled")
      || (!replaced.size && ["partial", "failure", "canceled"].includes(request?.data?.outcome ?? "")),
  };
}
