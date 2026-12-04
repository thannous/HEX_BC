import { buildPlanFileStoragePath, sanitizePlanPdfFilename } from "./plan-file-display-name";
import { parsePreparationSnapshot } from "./preparation-source-loader";

export function sealedTakeoffPlanSources(planSetId: string, snapshot: unknown) {
  return (parsePreparationSnapshot(snapshot)?.preparation.sources ?? []).filter((source) => source.kind === "plan"
    && source.active && source.confirmed && source.plan_set_id === planSetId);
}

export function matchesAttestedPlanFile(tenantId: string, planSetId: string, fileId: string,
  source: { content_hash?: string | null; file_path?: string | null }, file: { file_name: string; file_path: string }) {
  return Boolean(source.content_hash && file.file_path === source.file_path
    && file.file_path === buildPlanFileStoragePath({ tenantId, setId: planSetId, fileId, fileName: sanitizePlanPdfFilename(file.file_name) }));
}
