import { findIntakePlansWithoutWorkingCopy, isSameIntakePlanGeneration, type PlanFileRow, type SyncDocument } from "@/lib/affaires/intake-plan-sync";
import type { AnyTakeoffLaunchManifest } from "@/lib/takeoff/launch-request";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";

/** The dossier's plans and pieces against a request's sealed manifest: what was added, replaced or removed since. */
export function describeDossierChangeSinceAnalysis(manifest: AnyTakeoffLaunchManifest | null,
  current: Array<PlanFileRow & { file_name: string }>,
  documents: Array<{ id: string; file_name: string; plan_copy_generation?: string | null }>) {
  if (!manifest || !Array.isArray(manifest.plans)) return null;
  // The plans a command did not name are compared as the plans it read: the analysis that read them stays.
  const setAside = (manifest.coverage?.plans_omitted ?? []).filter((plan) => plan.reason === "not_requested")
    .map((plan) => ({ plan_file_id: plan.id, name: plan.name, intake_document_id: plan.intake_document_id ?? null,
      generation: plan.generation ?? null }));
  const known: Array<{ plan_file_id: string; name: string; intake_document_id: string | null; generation: string | null }> = [
    ...manifest.plans, ...setAside];
  const sealed = new Map(known.map((plan) => [plan.plan_file_id, plan]));
  const omitted = new Set((manifest.coverage?.plans_omitted ?? []).map((plan) => plan.id));
  const currentIds = new Set(current.map((file) => file.id));
  const nameOf = (file: { file_name: string; metadata: Record<string, unknown> }) => getPlanFileDisplayName(file);
  const sealedDocuments = new Set(known.flatMap((plan) => plan.intake_document_id ? [plan.intake_document_id] : []));
  const added = [
    ...current.filter((file) => !sealed.has(file.id) && !omitted.has(file.id)).map((file) => ({ id: file.id, name: nameOf(file) })),
    ...findIntakePlansWithoutWorkingCopy(documents as unknown as SyncDocument[], current)
      .filter((document) => !sealedDocuments.has(document.id) && !omitted.has(document.id))
      .map((document) => ({ id: document.id, name: document.file_name })),
  ];
  // A dossier piece sealed at one generation and now at another, whether or not its old copy is still in the set: the
  // sealed copy still there is compared with the piece by the dossier sync's own rule (a copy made before generations were
  // recorded included); a sealed copy gone, by the generation sealed with it.
  const documentsById = new Map(documents.map((document) => [document.id, document]));
  const currentById = new Map(current.map((file) => [file.id, file]));
  const replaced = known.flatMap((plan) => {
    const document = plan.intake_document_id ? documentsById.get(plan.intake_document_id) : undefined;
    if (!document) return [];
    const copy = currentById.get(plan.plan_file_id);
    const stale = copy ? !isSameIntakePlanGeneration(copy, document as unknown as SyncDocument)
      : plan.generation !== null && (document.plan_copy_generation ?? null) !== plan.generation;
    return stale ? [{ id: document.id, name: document.file_name }] : [];
  });
  const removed = known.filter((plan) => !currentIds.has(plan.plan_file_id)).map((plan) => ({ id: plan.plan_file_id, name: plan.name }));
  return added.length || replaced.length || removed.length ? { added, replaced, removed } : null;
}
