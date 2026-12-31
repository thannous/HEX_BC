import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { conflict, forbidden, internalError, mapSupabaseError, notFound, unprocessableEntity } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Json } from "@/types/database";
import { mayOperate } from "./count-marks-server";
import { assertTakeoffEnabled } from "./feature-flags";
import { itemListEntries, withAddedItem } from "./item-list";
import { itemListGestureDigest, readStoredItemList, requireListWriter } from "./item-list-server";
import {
  MANUAL_POSTE_REFUSALS,
  manualPosteResultSchema,
  type ManualPosteRefusal,
  type ManualPosteRequest,
  type ManualPosteResult, type UsePosteOnPlan,
} from "./manual-poste-contracts";

const FAILURE = "Impossible d’ajouter ce poste.";

/** A refusal of the command in the member's words, with its HTTP status. */
function refusal(code: ManualPosteRefusal): never {
  const message = MANUAL_POSTE_REFUSALS[code];
  switch (code) {
    case "TAKEOFF_MANUAL_POSTE_FORBIDDEN": throw forbidden(message, undefined, code);
    case "TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND": throw notFound(message, undefined, code);
    case "TAKEOFF_MANUAL_POSTE_UNIT":
    case "TAKEOFF_MANUAL_POSTE_INVALID": throw unprocessableEntity(message, undefined, code);
    default: throw conflict(message, undefined, code);
  }
}

const DATABASE_REFUSALS: ReadonlyArray<[string, ManualPosteRefusal]> = [
  ["TAKEOFF_ITEM_LIST_FORBIDDEN", "TAKEOFF_MANUAL_POSTE_FORBIDDEN"],
  ["TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND", "TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND"],
  ["TAKEOFF_MANUAL_POSTE_NOT_PUBLISHED", "TAKEOFF_MANUAL_POSTE_NOT_PUBLISHED"],
  ["TAKEOFF_MANUAL_POSTE_PLAN_SENT", "TAKEOFF_MANUAL_POSTE_PLAN_SENT"],
  ["TAKEOFF_MANUAL_POSTE_IN_FLIGHT", "TAKEOFF_MANUAL_POSTE_IN_FLIGHT"],
  ["TAKEOFF_MANUAL_POSTE_SUPERSEDED", "TAKEOFF_MANUAL_POSTE_SUPERSEDED"],
  ["TAKEOFF_MANUAL_POSTE_UNIT", "TAKEOFF_MANUAL_POSTE_UNIT"],
  ["TAKEOFF_MANUAL_POSTE_INVALID", "TAKEOFF_MANUAL_POSTE_INVALID"],
  ["TAKEOFF_ITEM_LIST_INVALID", "TAKEOFF_MANUAL_POSTE_INVALID"],
  ["TAKEOFF_ITEM_LIST_STALE", "TAKEOFF_ITEM_LIST_STALE"],
  ["TAKEOFF_ITEM_LIST_IDENTITY_CONFLICT", "TAKEOFF_ITEM_LIST_STALE"],
  ["TAKEOFF_ITEM_LIST_INTENT_CONFLICT", "TAKEOFF_ITEM_LIST_INTENT_CONFLICT"],
];

/** The gesture as the member made it: what they typed and chose, on which analysis. The list read is not part of it. */
export function manualPosteGesture(input: ManualPosteRequest) {
  return itemListGestureDigest({ kind: "manual_poste", jobId: input.job_id.toLowerCase(), label: input.label.trim(),
    unit: input.unit, measurementBasis: input.measurement_basis ?? null, qualifiers: input.qualifiers ?? {},
    sectionOfItemId: input.section_of_item_id?.toLowerCase() ?? null });
}

/**
 * « Nouveau poste » from the plan: the poste added to the affaire's list and its manual answer in the analysis named, on
 * its plan, in one command of the database (public.create_takeoff_manual_poste). The member is the session's; the
 * database checks the right again under its locks, the analysis published and not sent, and replays the same intention.
 * The list is read here, the revision built as « Ajouter un poste » builds it, every existing entry sent back whole; a
 * revision recorded meanwhile by another writer is read again once.
 */
export async function createManualPosteOnPlan(projectId: string, input: ManualPosteRequest): Promise<ManualPosteResult> {
  const access = await requireAffaireAccess(projectId, "read");
  const { context, project } = access;
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  // The marks' operator rule, for what the screen offers; the command reads the right again.
  if (!mayOperate(access)) refusal("TAKEOFF_MANUAL_POSTE_FORBIDDEN");
  const scope = { tenantId: context.tenantId, projectId: project.id };
  const service = createServiceRoleClient();
  await requireListWriter(service, scope, context.userId);
  const gesture = manualPosteGesture(input);
  const intentKey = input.intent_key.toLowerCase();
  type Outcome = { result: ManualPosteResult } | { refused: ManualPosteRefusal | null; error: { message: string } };
  const command = async (expectedRevision: number, itemId: string, entries: Json): Promise<Outcome> => {
    const { data, error } = await service.rpc("create_takeoff_manual_poste", {
      p_tenant_id: scope.tenantId, p_project_id: scope.projectId, p_actor: context.userId, p_job_id: input.job_id.toLowerCase(),
      p_expected_revision: expectedRevision, p_intent_key: intentKey, p_gesture_sha256: gesture, p_item_id: itemId,
      p_entries: entries,
    });
    if (error) return { refused: DATABASE_REFUSALS.find(([code]) => error.message?.includes(code))?.[1] ?? null, error };
    const [row] = (data ?? []) as Array<{ item_id: string; answer_id: string; revision: number; replayed: boolean }>;
    if (!row) throw internalError(FAILURE);
    return { result: manualPosteResultSchema.parse({ item_id: row.item_id, answer_id: row.answer_id, list_revision: row.revision,
      replayed: row.replayed }) };
  };
  const answered = (outcome: Outcome): ManualPosteResult => {
    if ("result" in outcome) return outcome.result;
    if (outcome.refused) refusal(outcome.refused);
    throw mapSupabaseError(outcome.error as Parameters<typeof mapSupabaseError>[0], FAILURE);
  };
  // The same tap again (a lost answer, a double tap): the list already holds its poste, which the database answers from
  // the intention key alone, before any revision is built (rebuilding it would define the poste a second time).
  const replayed = async () => {
    const { data, error } = await service.from("takeoff_list_revisions").select("revision").eq("tenant_id", scope.tenantId)
      .eq("project_id", scope.projectId).eq("intent_key", intentKey).maybeSingle();
    if (error) throw mapSupabaseError(error, FAILURE);
    return data ? answered(await command(data.revision, intentKey, [] as unknown as Json)) : null;
  };
  for (let attempt = 0; ; attempt += 1) {
    const earlier = await replayed();
    if (earlier) return earlier;
    const stored = await readStoredItemList(service, scope);
    if (!stored) refusal("TAKEOFF_MANUAL_POSTE_NO_LIST");
    const sectionPath = input.section_of_item_id
      ? stored.revision.items.find(({ id }) => id === input.section_of_item_id?.toLowerCase())?.sections ?? null : null;
    // The section chosen left the list since the form read it: the member chooses again (nothing is written).
    if (input.section_of_item_id && !sectionPath) refusal("TAKEOFF_MANUAL_POSTE_SECTION_GONE");
    const known = new Set(stored.revision.items.map(({ id }) => id));
    let next;
    try {
      next = withAddedItem(stored.revision, {
        intentId: intentKey, addedBy: context.userId, addedAt: new Date().toISOString(),
        label: input.label.trim(), expectedUnit: input.unit, measurementBasis: input.measurement_basis ?? null,
        qualifiers: Object.fromEntries(Object.entries(input.qualifiers ?? {}).filter(([, value]) => value)), sectionPath,
      });
    } catch (caught) {
      // The list read already holds this tap's poste, recorded by a concurrent call since the intention was looked for.
      const concurrent = await replayed();
      if (concurrent) return concurrent;
      throw caught;
    }
    const added = next.items.filter(({ id }) => !known.has(id));
    if (added.length !== 1) throw internalError(FAILURE);
    // The recorder requires every existing entry whole, an accepted source key included.
    const previous = new Map(stored.entries.map((entry) => [entry.item_id, entry]));
    const entries = itemListEntries(next).map((entry) => previous.get(entry.item_id) ?? entry);
    const outcome = await command(stored.row.revision, added[0]!.id, entries as unknown as Json);
    // Another writer (or this tap, sent twice) recorded a revision between the read and the command: look again, once.
    if ("refused" in outcome && outcome.refused === "TAKEOFF_ITEM_LIST_STALE" && attempt === 0) continue;
    return answered(outcome);
  }
}

/**
 * Whether the analysis of the plan shown takes a poste pointed on it now, for the member of the session (the command's
 * rule: public.read_takeoff_manual_poste_allowed). A refused read offers nothing; the command decides anyway.
 */
export async function readManualPosteAllowed(projectId: string, jobId: string): Promise<boolean> {
  const { context, project } = await requireAffaireAccess(projectId, "read");
  const { data, error } = await context.supabase.rpc("read_takeoff_manual_poste_allowed", {
    p_tenant_id: context.tenantId, p_project_id: project.id, p_job_id: jobId.toLowerCase() });
  if (error) throw mapSupabaseError(error, "Impossible de vérifier l’analyse de ce plan.");
  return data === true;
}

/** Reuse the item the member saw. Its answer belongs to this job and this item, even after a double tap. */
export async function reusePosteOnPlan(projectId: string, itemId: string, input: UsePosteOnPlan): Promise<ManualPosteResult> {
  const access = await requireAffaireAccess(projectId, "read");
  const { context, project } = access;
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  if (!mayOperate(access)) refusal("TAKEOFF_MANUAL_POSTE_FORBIDDEN");
  const service = createServiceRoleClient();
  await requireListWriter(service, { tenantId: context.tenantId, projectId: project.id }, context.userId);
  const { data, error } = await service.rpc("use_takeoff_poste_on_plan", {
    p_tenant_id: context.tenantId, p_project_id: project.id, p_actor: context.userId,
    p_job_id: input.job_id, p_item_id: itemId, p_expected_revision: input.expected_revision,
  });
  if (error) {
    const code = DATABASE_REFUSALS.find(([key]) => error.message.includes(key))?.[1];
    if (code) refusal(code);
    throw mapSupabaseError(error, FAILURE);
  }
  const row = data?.[0];
  if (!row || row.item_id !== itemId.toLowerCase()) throw internalError(FAILURE);
  return manualPosteResultSchema.parse({ item_id: row.item_id, answer_id: row.answer_id, list_revision: row.revision,
    replayed: row.replayed });
}
