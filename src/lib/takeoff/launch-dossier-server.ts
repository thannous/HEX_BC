import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { PlanFileRow } from "@/lib/affaires/intake-plan-sync";
import { DOCUMENT_SELECT, normalizeDocumentRow } from "@/lib/affaires/intake-rows";
import type { AuthenticatedTenantContext as Context } from "@/lib/auth/tenant-context";
import { readAllRows } from "@/lib/supabase/read-all";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Database } from "@/types/database";
import { BRIEF_PLAN_CHANGED, type BriefPlanSelection } from "./brief-plan-choice";
import { buildBriefTakeoffFraming, scopeBriefTakeoffDraft, type BriefTakeoffChoice } from "./brief-takeoff-framing";
import { selectProjectImportPlanSet } from "./default-import-plan-set";
import { databaseError } from "./launch-payer-server";
import { evaluateTakeoffPreparation, scopeForSelectedPlans } from "./preparation";
import { resolveDeducedPlanVersions } from "./preparation-from-dossier";
import { loadPreparation } from "./preparation-server";

type Service = SupabaseClient<Database>;

export type DossierPlanSet = { id: string; files: Array<PlanFileRow & { file_name: string }> };

export async function readDossierPlanSet(service: Service, tenantId: string, projectId: string): Promise<DossierPlanSet | null> {
  const sets = await readAllRows(() => service.from("plan_sets")
    .select("id, estimate_version_id, name, metadata, updated_at, plan_files(count)" as never, { count: "exact" })
    .eq("tenant_id", tenantId).eq("project_id", projectId).order("id"));
  if (sets.error) databaseError(sets.error, "Impossible de lire les plans de l’affaire.");
  const chosen = selectProjectImportPlanSet(((sets.data ?? []) as unknown as Array<{ id: string; estimate_version_id: string | null; name: string;
    metadata: unknown; updated_at: string; plan_files?: Array<{ count: number }> }>)
    .map((set) => ({ ...set, file_count: set.plan_files?.[0]?.count ?? 0 })));
  if (!chosen) return null;
  return { id: chosen.id, files: await readPlanSetFiles(service, tenantId, chosen.id) };
}

export async function readPlanSetFiles(service: Service, tenantId: string, planSetId: string) {
  const files = await readAllRows(() => service.from("plan_files").select("id, file_path, file_name, file_size_bytes, metadata", { count: "exact" })
    .eq("tenant_id", tenantId).eq("plan_set_id", planSetId).order("id"));
  if (files.error) databaseError(files.error, "Impossible de lire les plans de l’affaire.");
  return (files.data ?? []).map((file) => ({ ...file,
    metadata: (file.metadata && typeof file.metadata === "object" && !Array.isArray(file.metadata) ? file.metadata : {}) as Record<string, unknown> }));
}

export async function readDossierDocuments(service: Service, tenantId: string, projectId: string) {
  const rows = await readAllRows(() => service.from("affaire_intake_documents").select(DOCUMENT_SELECT as never, { count: "exact" })
    .eq("tenant_id", tenantId).eq("project_id", projectId).is("deleted_at", null).order("id" as never));
  if (rows.error) databaseError(rows.error, "Impossible de lire le dossier de l’affaire.");
  return ((rows.data ?? []) as unknown[]).map(normalizeDocumentRow).filter((row) => row !== null);
}

export async function readBriefTakeoffFraming(context: Context, projectId: string, plans: BriefPlanSelection, choice: BriefTakeoffChoice) {
  const service = createServiceRoleClient();
  const [planSet, current] = await Promise.all([
    readDossierPlanSet(service, context.tenantId, projectId),
    service.rpc("takeoff_brief_plan_options", { p_tenant_id: context.tenantId, p_project_id: projectId }),
  ]);
  if (current.error) databaseError(current.error, "Impossible de vérifier les versions des plans choisis.");
  const versions = new Map(current.data.map((plan) => [plan.plan_file_id, plan.plan_version]));
  if (!planSet || !plans.length || plans.some((plan) => versions.get(plan.id) !== plan.version
    || !planSet.files.some((file) => file.id === plan.id))) {
    return { ready: false as const, messages: [BRIEF_PLAN_CHANGED] };
  }
  const loaded = await loadPreparation(context, projectId, planSet.id);
  if (choice.useSavedPreparation) {
    // Resolve revisions before checking the scope. A different copy must not extend a selected plan's pages.
    const preparation = resolveDeducedPlanVersions(loaded.draft, { combineIdenticalPlans: false });
    const selected = new Set(plans.map(({ id }) => id));
    preparation.sources = preparation.sources.filter((source) => source.kind !== "plan" || (source.active && selected.has(source.document_id)));
    preparation.scope = scopeForSelectedPlans(preparation.scope, preparation.sources);
    if (preparation.sources.filter((source) => source.kind === "plan").length !== plans.length) {
      return { ready: false as const, messages: [BRIEF_PLAN_CHANGED] };
    }
    if (loaded.revision === null || JSON.stringify(preparation.objective) !== JSON.stringify(choice.objective)
      || preparation.destination.kind !== "analysis_only" || preparation.destination.estimate_version_id !== null) {
      return { ready: false as const, messages: ["Vérifiez la préparation enregistrée et la destination des résultats."] };
    }
    const readiness = evaluateTakeoffPreparation(preparation, { requireExplicitConfirmations: true });
    return readiness.can_launch ? {
      ready: true as const, framing: { choice, preparation, preparationRevision: loaded.revision },
    } : { ready: false as const, messages: readiness.blockers.map((blocker) => blocker.message) };
  }
  const draft = scopeBriefTakeoffDraft(loaded.draft, plans.map(({ id }) => id));
  if (draft.sources.filter((source) => source.kind === "plan").length !== plans.length) {
    return { ready: false as const, messages: [BRIEF_PLAN_CHANGED] };
  }
  const mayReuseBasis = loaded.draft.conventions.confirmed && plans.every(({ id }) => !loaded.changedSourceIds.includes(id)
    && loaded.draft.sources.some((source) => source.document_id === id && source.active));
  if (!mayReuseBasis) {
    draft.conventions.measurement_basis = "unknown";
    draft.conventions.calibration = null;
  }
  const framing = buildBriefTakeoffFraming(draft, choice, loaded.revision);
  const readiness = evaluateTakeoffPreparation(framing.preparation);
  return readiness.can_launch ? { ready: true as const, framing }
    : { ready: false as const, messages: readiness.blockers.map((blocker) => blocker.message) };
}
