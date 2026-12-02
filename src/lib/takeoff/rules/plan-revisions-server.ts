import "server-only";

import { takeoffPreparationSchema } from "@/lib/takeoff/preparation";
import { readPreparationPlanFiles, readPreparationRecord, type PreparationRecordRow } from "@/lib/takeoff/preparation-repository";
import { toPreparationPlanSource } from "@/lib/takeoff/preparation-sources";
import { planRevisionSelection } from "@/lib/takeoff/rules/plan-revisions";

export async function readPlanRevisionSelection(context: Parameters<typeof readPreparationRecord>[0], projectId: string,
  preparation?: PreparationRecordRow | null) {
  const [record, files] = await Promise.all([
    preparation === undefined ? readPreparationRecord(context, projectId) : preparation, readPreparationPlanFiles(context, projectId),
  ]);
  const parsed = takeoffPreparationSchema.safeParse(record?.draft);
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
