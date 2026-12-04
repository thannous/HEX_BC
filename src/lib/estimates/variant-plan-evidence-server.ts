import "server-only";

import type { EstimateDiffResult, EstimateVersionDetailsForDiff } from "@/lib/estimates/diff";
import { assertEstimateVersionUnchanged } from "@/lib/estimates/read-all-items-server";
import { readFeatureEnabled } from "@/lib/feature-flags";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { matchesAttestedPlanFile, sealedTakeoffPlanSources } from "@/lib/takeoff/attested-plan-source";
import { TAKEOFF_MODULE_ENABLED_FLAG_KEY } from "@/lib/takeoff/constants";
import { takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";
import { recordedCopySources } from "@/lib/takeoff/relaunch-plan-copies-server";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

type Version = EstimateVersionDetailsForDiff["version"];
type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Scope = { tenant_id: string; project_id: string };
const errorMessage = "Impossible de retrouver les équipements sur le plan.";

async function readAttestedPlanNames(supabase: Client, scope: Scope, answers: readonly { job_id: string; plan_file_id: string }[]) {
  const jobs = answers.map(({ job_id }) => job_id);
  const [files, jobRows, itemSends, sends] = await Promise.all([
    readAllRowsInChunks(answers.map(({ plan_file_id }) => plan_file_id), (ids) => supabase.from("plan_files")
      .select("id,plan_set_id,file_name,file_path,metadata", { count: "exact" }).eq("tenant_id", scope.tenant_id).in("id", ids)),
    readAllRowsInChunks(jobs, (ids) => supabase.from("takeoff_jobs")
      .select("id,plan_set_id,estimate_version_id,preparation_snapshot", { count: "exact" }).match(scope).in("id", ids)),
    readAllRowsInChunks(jobs, (ids) => supabase.from("takeoff_item_send_receipts")
      .select("id,job_id", { count: "exact" }).match(scope).in("job_id", ids).eq("command_kind", "send")),
    readAllRowsInChunks(jobs, (ids) => supabase.from("takeoff_send_receipts")
      .select("id,job_id", { count: "exact" }).eq("tenant_id", scope.tenant_id).in("job_id", ids).eq("command_kind", "send")),
  ]);
  for (const result of [files, jobRows, itemSends, sends]) {
    if (result.error) throw mapSupabaseError(result.error, errorMessage);
  }
  const sentJobs = new Set([...(itemSends.data ?? []), ...(sends.data ?? [])].map(({ job_id }) => job_id));
  const sealed = (jobRows.data ?? []).flatMap(({ id, plan_set_id, estimate_version_id, preparation_snapshot }) => {
    if (!plan_set_id || (estimate_version_id && !sentJobs.has(id))) return [];
    try {
      return sealedTakeoffPlanSources(plan_set_id, preparation_snapshot).map((source) => ({ jobId: id, planSetId: plan_set_id, source }));
    } catch {
      return [];
    }
  });
  if (!sealed.length) return new Map<string, { fileId: string; name: string }>();

  // The reader names dossier pieces by the database's copy registry, including older copies no longer in storage.
  const sources = await recordedCopySources(createServiceRoleClient(), scope.tenant_id, scope.project_id,
    sealed.map(({ source }) => source.document_id));
  const byKey = new Map<string, (typeof sealed)[number] | null>();
  for (const copy of sealed) {
    const fileId = copy.source.document_id.toLowerCase();
    const recorded = sources.get(fileId);
    for (const key of new Set([fileId, recorded?.kind === "intake_document" ? recorded.id : fileId])) {
      const address = `${copy.jobId}:${key}`;
      byKey.set(address, byKey.has(address) ? null : copy);
    }
  }
  const filesById = new Map(files.data?.map((row) => [row.id, row]));
  const names = new Map<string, { fileId: string; name: string }>();
  for (const [key, copy] of byKey) {
    if (!copy) continue;
    const file = filesById.get(copy.source.document_id);
    if (file?.plan_set_id !== copy.planSetId || !matchesAttestedPlanFile(scope.tenant_id, copy.planSetId, file.id, copy.source, file)) continue;
    const metadata = file.metadata && typeof file.metadata === "object" && !Array.isArray(file.metadata) ? file.metadata : null;
    names.set(key, { fileId: file.id, name: getPlanFileDisplayName({ file_name: copy.source.document_name || file.file_name, metadata }) });
  }
  return names;
}

export type VariantPlanEvidence = {
  key: string;
  href: string | null;
  fileName: string | null;
  page: number;
  state: "available" | "changed" | "unknown" | "unavailable";
  scope: "before" | "after" | "both";
};

export async function readVariantPlanEvidence({ supabase, before, after, entries }: {
  supabase: Client;
  before: Version;
  after: Version;
  entries: EstimateDiffResult["entries"];
}) {
  const byEntry = new Map<string, VariantPlanEvidence[]>();
  const versions = [before.id, after.id];
  const lineIds = entries.flatMap(({ beforeItem, afterItem }) => [beforeItem, afterItem]
    .flatMap((line) => line?.item_type === "line" ? [line.id] : []));
  if (!lineIds.length) return byEntry;
  if (!takeoffModuleDefault()) {
    const flag = await readFeatureEnabled(after.tenant_id, TAKEOFF_MODULE_ENABLED_FLAG_KEY, { supabase });
    if (flag.failed) throw new Error(errorMessage);
    if (!flag.enabled) return byEntry;
  }

  const scope = { tenant_id: after.tenant_id, project_id: after.project_id };
  const targets = await readAllRowsInChunks(lineIds, (ids) => supabase.from("takeoff_item_send_targets")
    .select("id,estimate_item_id,version_id,item_id", { count: "exact" }).match(scope)
    .in("version_id", versions).in("estimate_item_id", ids));
  if (targets.error) throw mapSupabaseError(targets.error, errorMessage);
  const targetsById = new Map(targets.data?.map((row) => [row.id, row]));
  const parts = await readAllRowsInChunks([...targetsById.keys()], (ids) => supabase.from("takeoff_item_send_parts")
    .select("id,target_id,answer_id,job_id,item_id,plan_logical_id,pages,version_id,marks_revision", { count: "exact" })
    .match(scope).in("version_id", versions).in("target_id", ids).eq("state", "live")
    .eq("quantity", 1).eq("kind", "verified_count"));
  if (parts.error) throw mapSupabaseError(parts.error, errorMessage);
  // A grouped count or a part covering several pages cannot identify one equipment location.
  const individual = (parts.data ?? []).filter(({ pages }) => pages.length === 1);
  if (!individual.length) return byEntry;

  const answerIds = individual.map(({ answer_id }) => answer_id);
  const [answers, markStates] = await Promise.all([
    readAllRowsInChunks(answerIds, (ids) => supabase.from("takeoff_item_answers")
      .select("id,item_id,job_id,plan_logical_id,plan_file_id", { count: "exact" })
      .match(scope).in("id", ids).eq("comparison_only", false)),
    readAllRowsInChunks(answerIds,
      (ids) => supabase.from("takeoff_count_answer_states").select("answer_id,revision", { count: "exact" }).match(scope).in("answer_id", ids),
      { primaryKey: "answer_id" }),
  ]);
  if (answers.error) throw mapSupabaseError(answers.error, errorMessage);
  if (markStates.error) throw mapSupabaseError(markStates.error, errorMessage);

  const planNames = await readAttestedPlanNames(supabase, scope, answers.data ?? []);
  await Promise.all([assertEstimateVersionUnchanged({ supabase, version: before }), assertEstimateVersionUnchanged({ supabase, version: after })]);

  const answersById = new Map(answers.data?.map((row) => [row.id, row]));
  const marksByAnswer = new Map(markStates.data?.map(({ answer_id, revision }) => [answer_id, revision]));
  const byLine = new Map<string, Map<string, VariantPlanEvidence>>();
  for (const part of individual) {
    const target = targetsById.get(part.target_id);
    if (!target?.estimate_item_id || target.item_id !== part.item_id || target.version_id !== part.version_id) continue;
    const answer = answersById.get(part.answer_id);
    const copy = planNames.get(`${part.job_id}:${part.plan_logical_id}`);
    const fileName = answer?.item_id === part.item_id && answer.job_id === part.job_id && answer.plan_logical_id === part.plan_logical_id
      && copy?.fileId === answer.plan_file_id ? copy.name : null;
    const [page] = part.pages;
    const currentRevision = marksByAnswer.get(part.answer_id);
    const sentRevision = part.marks_revision;
    const state = !fileName ? "unavailable" : sentRevision === null || currentRevision === undefined ? "unknown"
      : sentRevision === currentRevision ? "available" : "changed";
    const key = JSON.stringify([part.answer_id, page, sentRevision]);
    const line = byLine.get(target.estimate_item_id) ?? new Map<string, VariantPlanEvidence>();
    const href = state === "available" ? takeoffItemDetailHref({ projectId: scope.project_id, itemId: part.item_id, planKey: part.plan_logical_id,
      jobId: part.job_id, answerId: part.answer_id, page, versionId: part.version_id, marksRevision: sentRevision }) : null;
    line.set(key, { key, href, fileName, page, state, scope: part.version_id === before.id ? "before" : "after" });
    byLine.set(target.estimate_item_id, line);
  }
  for (const entry of entries) {
    const older = byLine.get(entry.beforeItem?.id ?? "");
    const newer = byLine.get(entry.afterItem?.id ?? "");
    if (!older && !newer) continue;
    const proofs = new Map([...(older ?? []), ...(newer ?? [])]);
    byEntry.set(entry.key, [...proofs.values()].map<VariantPlanEvidence>((proof) => older?.has(proof.key) && newer?.has(proof.key)
      ? { ...proof, scope: "both" } : proof)
      .sort((left, right) => (left.fileName ?? "").localeCompare(right.fileName ?? "", "fr") || left.page - right.page));
  }
  return byEntry;
}
