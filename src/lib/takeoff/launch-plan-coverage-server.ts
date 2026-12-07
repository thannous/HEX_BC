import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { TakeoffLaunchManifest } from "@/lib/takeoff/launch-request";
import type { TakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { recordedCopySources } from "@/lib/takeoff/relaunch-plan-copies-server";
import type { Database } from "@/types/database";
import { readAdmittedPlanRequests } from "./admitted-plan-readings-server";

// Coverage here: the plans a launch manifest leaves out (plans_omitted) and a plan's logical identity across its copies.

type Service = SupabaseClient<Database>;

/** The plan set's copies a preparation does not read: a revision the members set aside, or an identical copy of a plan it reads. */
export function planSetCopiesSetAside(sources: TakeoffPreparationSnapshot["preparation"]["sources"], planSetId: string):
  TakeoffLaunchManifest["coverage"]["plans_omitted"] {
  const read = sources.filter((source) => source.kind === "plan" && source.active);
  return sources.filter((source) => source.kind === "plan" && !source.active && !source.selected_in_plan_set && source.plan_set_id === planSetId)
    .map((source) => ({ id: source.document_id, name: source.document_name,
      reason: (source.alternate_of && read.some((plan) => plan.content_hash && plan.content_hash === source.content_hash)
        ? "identical_copy" : "alternate") as "alternate" | "identical_copy" }));
}

/** A plan's logical identity across its copies: its dossier piece, or the copy itself for a plan uploaded to the plan set. */
export function logicalPlanKey(plan: { id: string; intake_document_id: string | null }) {
  return plan.intake_document_id ? `piece:${plan.intake_document_id}` : `copy:${plan.id}`;
}

type PlanReadBefore = { id: string; name: string; intake_document_id: string | null; generation: string | null };

/**
 * The last successful reading of each plan the affaire's analyses read, whichever request read it: the plans whose unit
 * a request actually read (every plan of a grouped analysis whose one unit was read), and those a request set aside in
 * turn as read before it, each with the dossier piece and generation sealed with it. A plan is one logical plan across
 * its copies (its recorded dossier piece): its latest successful reading is kept, never an older copy beside it. A plan
 * whose latest reading did not succeed (its unit failed, was cancelled, or never started), or that a later analysis did
 * not read at all, keeps the reading of an earlier request; one never read is not among them. Every analysed request of
 * the affaire is read, with its units' jobs, in one statement (one more per thousand requests), and each unit's state is
 * derived from its job by the rule the database applies (deriveTakeoffRequestUnits, held to private.takeoff_unit_state
 * by unit-state-parity.test.ts). A command that does not name them leaves them to the analysis that read them.
 */
export async function readPlansAnalysedBefore(service: Service, tenantId: string, projectId: string): Promise<PlanReadBefore[]> {
  const requests = await readAdmittedPlanRequests(service, tenantId, projectId);
  const readings: PlanReadBefore[] = [];
  const keep = (plan: PlanReadBefore) => { readings.push(plan); };
  for (const { manifest, units } of requests) {
    const succeeded = (units?.units ?? []).filter((unit) => unit.state === "succeeded");
    const wasRead = (planFileId: string) => (units?.format === "per_plan"
      ? succeeded.some((unit) => unit.planFileId === planFileId.toLowerCase()) : succeeded.length > 0);
    for (const plan of manifest.plans) {
      if (wasRead(plan.plan_file_id)) {
        keep({ id: plan.plan_file_id, name: plan.name, intake_document_id: plan.intake_document_id ?? null, generation: plan.generation ?? null });
      }
    }
    for (const plan of manifest.coverage?.plans_omitted ?? []) {
      if (plan.reason !== "not_requested") continue;
      keep({ id: plan.id, name: plan.name, intake_document_id: plan.intake_document_id ?? null, generation: plan.generation ?? null });
    }
  }
  // Each copy's identity is the source the database recorded for it, as for a new manifest: an upload whose metadata
  // named a piece (and whose manifest, sealed before, says so) is its own plan. A copy gone before its source was
  // recorded keeps the identity its manifest sealed.
  const recorded = await recordedCopySources(service, tenantId, projectId, readings.map(({ id }) => id));
  const known = new Map<string, PlanReadBefore>();
  for (const reading of readings) {
    const source = recorded.get(reading.id.toLowerCase());
    const plan = source ? { ...reading, intake_document_id: source.kind === "intake_document" ? source.id : null } : reading;
    const key = logicalPlanKey(plan);
    if (!known.has(key)) known.set(key, plan);
  }
  return [...known.values()];
}

/**
 * The dossier piece and generation behind each working copy of a plan set: its recorded piece (`recordedPlanPieces`) and
 * the generation its metadata from the plan sync names.
 */
export function intakeDocumentsByPlanFile(files: Array<{ id: string; metadata: unknown }>, pieces: ReadonlyMap<string, string>) {
  return new Map(files.flatMap((file) => {
    const piece = pieces.get(file.id.toLowerCase());
    const metadata = (file.metadata ?? {}) as Record<string, unknown>;
    return piece ? [[file.id, { intakeDocumentId: piece,
      generation: typeof metadata.intake_generation === "string" ? metadata.intake_generation : null }] as const] : [];
  }));
}
