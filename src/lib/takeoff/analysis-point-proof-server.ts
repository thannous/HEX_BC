import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { mapSupabaseError } from "@/lib/http/api-response";
import { asRecord } from "@/lib/value-guards";

import type { TakeoffAnalysisPoint, TakeoffAnalysisPointProof, TakeoffAnalysisTarget } from "./analysis-settings-contract";
import { readTakeoffAnalysisSettings } from "./analysis-settings-server";
import { resolveTakeoffLinePage } from "./page-contributions";
import { parsePreparationSnapshot } from "./preparation-source-loader";

type Context = Awaited<ReturnType<typeof requireAffaireAccess>>["context"];
type ProofPage = NonNullable<TakeoffAnalysisPointProof["page"]>;
type ResolvedPage = ProofPage | "unavailable" | null;
const READ_FAILURE = "Impossible de retrouver la feuille de cette lecture.";

async function readAnswerPage({ supabase, tenantId }: Context, projectId: string,
  target: Extract<TakeoffAnalysisPoint["target"], { kind: "answer" }>): Promise<ResolvedPage> {
  const { data: answer, error } = await supabase.from("takeoff_item_answers").select("plan_file_id")
    .eq("tenant_id", tenantId).eq("project_id", projectId).eq("job_id", target.jobId)
    .eq("id", target.answerId).eq("item_id", target.itemId).maybeSingle();
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  if (!answer) return "unavailable";

  const [observations, file] = await Promise.all([
    supabase.from("takeoff_item_answer_observations").select("page, vector_item_id")
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("job_id", target.jobId)
      .eq("answer_id", target.answerId).order("ordinal"),
    supabase.from("plan_files").select("file_name").eq("tenant_id", tenantId).eq("id", answer.plan_file_id).maybeSingle(),
  ]);
  const failure = observations.error ?? file.error;
  if (failure) throw mapSupabaseError(failure, READ_FAILURE);
  const located = observations.data ?? [];
  const page = located.find(({ vector_item_id }) => vector_item_id)?.page ?? located[0]?.page;
  if (!page) return null;
  if (!file.data) return "unavailable";
  return { jobId: target.jobId, fileId: answer.plan_file_id, name: file.data.file_name, number: page,
    vectorItemIds: [...new Set(located.flatMap(row => row.page === page && row.vector_item_id ? [row.vector_item_id] : []))] };
}

async function readFreeItemPage({ supabase, tenantId }: Context, projectId: string,
  target: Extract<TakeoffAnalysisPoint["target"], { kind: "item" }>): Promise<ResolvedPage> {
  const [item, job] = await Promise.all([
    supabase.from("takeoff_items").select("source_page, source_file_name, metadata")
      .eq("tenant_id", tenantId).eq("job_id", target.jobId).eq("id", target.itemId).maybeSingle(),
    supabase.from("takeoff_jobs").select("plan_set_id, preparation_snapshot")
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("id", target.jobId).maybeSingle(),
  ]);
  const error = item.error ?? job.error;
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  if (!item.data || !job.data) return "unavailable";
  const sourceDocument = asRecord(item.data.metadata)?.source_document;
  const { identity } = resolveTakeoffLinePage({ ...item.data, source_document: sourceDocument });
  const page = item.data.source_page;
  if (!page || page < 1) return null;
  const fileId = identity?.document.plan_file_id;
  if (!job.data.plan_set_id || (sourceDocument != null && !fileId)) return "unavailable";
  const name = item.data.source_file_name;
  const sources = parsePreparationSnapshot(job.data.preparation_snapshot)?.preparation.sources.filter(source =>
    source.kind === "plan" && source.active && source.confirmed && source.plan_set_id === job.data?.plan_set_id &&
    source.content_hash && (fileId ? source.document_id === fileId : name ? source.document_name === name : true) &&
    (!source.pages.length || source.pages.includes(page)));
  if (sources?.length !== 1) return "unavailable";
  const source = sources[0]!;
  const { data: file, error: fileError } = await supabase.from("plan_files").select("file_name")
    .eq("tenant_id", tenantId).eq("plan_set_id", job.data.plan_set_id).eq("id", source.document_id).maybeSingle();
  if (fileError) throw mapSupabaseError(fileError, READ_FAILURE);
  if (!file) return "unavailable";
  return { jobId: target.jobId, fileId: source.document_id, name: file.file_name, number: page, vectorItemIds: [target.itemId] };
}

/** Resolve only a point offered by the selected analysis, using the member's own session. */
export async function readTakeoffAnalysisPointProof(projectId: string, analysis: TakeoffAnalysisTarget, pointId: string) {
  const settings = await readTakeoffAnalysisSettings(projectId, analysis);
  const point = settings.review?.points.find(({ id }) => id === pointId);
  if (!point) return null;
  const { context } = await requireAffaireAccess(projectId, "read");
  const resolved = point.target.kind === "answer"
    ? await readAnswerPage(context, projectId, point.target)
    : await readFreeItemPage(context, projectId, point.target);
  return { label: point.label, page: resolved === "unavailable" ? null : resolved,
    unavailable: resolved === "unavailable" } satisfies TakeoffAnalysisPointProof;
}
