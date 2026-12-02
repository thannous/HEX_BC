import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { takeoffPreparationSchema } from "@/lib/takeoff/preparation";
import { readPreparationPlanFiles, readPreparationRecord, type PreparationRecordRow } from "@/lib/takeoff/preparation-repository";
import { toPreparationPlanSource, type PreparationPlanFile } from "@/lib/takeoff/preparation-sources";
import { planRevisionSelection } from "@/lib/takeoff/rules/plan-revisions";

import type { Database } from "@/types/database";

function selectRevisions(rawDraft: unknown, files: PreparationPlanFile[]) {
  const parsed = takeoffPreparationSchema.safeParse(rawDraft);
  const draft = parsed.success ? parsed.data : null;
  const saved = new Map(draft?.sources.map((source) => [source.document_id, source]));
  const plans = files.filter((file) => String(file.metadata?.intake_cleanup_pending) !== "true").map((file) => {
    const source = toPreparationPlanSource(file);
    const prepared = saved.get(source.document_id);
    const hash = file.file_hash && /^[a-f0-9]{64}$/i.test(file.file_hash) ? file.file_hash.toLowerCase() : null;
    if (prepared?.kind === "plan" && prepared.source_version === source.source_version) {
      return { ...prepared, content_hash: prepared.content_hash?.toLowerCase() ?? hash };
    }
    return { ...source, content_hash: hash };
  });
  return planRevisionSelection(plans, draft?.plan_revision_decisions ?? []);
}

export async function readPlanRevisionSelection(context: Parameters<typeof readPreparationRecord>[0], projectId: string,
  preparation?: PreparationRecordRow | null) {
  const [record, files] = await Promise.all([
    preparation === undefined ? readPreparationRecord(context, projectId) : preparation, readPreparationPlanFiles(context, projectId),
  ]);
  return selectRevisions(record?.draft, files);
}

export async function readRulePlanRevisionSnapshot(supabase: SupabaseClient<Database>, tenantId: string, projectId: string) {
  const { data, error } = await supabase.rpc("read_takeoff_rule_revision_inputs" as never,
    { p_tenant_id: tenantId, p_project_id: projectId } as never);
  const snapshot = data as { stamp: string; draft: unknown; files: PreparationPlanFile[] } | null;
  if (error || !snapshot || !/^[0-9a-f]{64}$/.test(snapshot.stamp) || !Array.isArray(snapshot.files)) {
    throw new Error("Impossible de lire les révisions des plans pour les règles.", { cause: error });
  }
  return { stamp: snapshot.stamp, select: selectRevisions(snapshot.draft, snapshot.files) };
}
