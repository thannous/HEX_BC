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
  type ManualPosteResult,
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
    unit: input.unit, sectionOfItemId: input.section_of_item_id?.toLowerCase() ?? null });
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
  for (let attempt = 0; ; attempt += 1) {
    const stored = await readStoredItemList(service, scope);
    if (!stored) refusal("TAKEOFF_MANUAL_POSTE_NO_LIST");
    const sectionPath = input.section_of_item_id
      ? stored.revision.items.find(({ id }) => id === input.section_of_item_id?.toLowerCase())?.sections ?? null : null;
    // The section chosen left the list since the form read it: the member chooses again (nothing is written).
    if (input.section_of_item_id && !sectionPath) refusal("TAKEOFF_MANUAL_POSTE_SECTION_GONE");
    const known = new Set(stored.revision.items.map(({ id }) => id));
    const next = withAddedItem(stored.revision, {
      intentId: input.intent_key.toLowerCase(), addedBy: context.userId, addedAt: new Date().toISOString(),
      label: input.label.trim(), expectedUnit: input.unit, measurementBasis: null, qualifiers: {}, sectionPath,
    });
    const added = next.items.filter(({ id }) => !known.has(id));
    if (added.length !== 1) throw internalError(FAILURE);
    // The recorder requires every existing entry whole, an accepted source key included.
    const previous = new Map(stored.entries.map((entry) => [entry.item_id, entry]));
    const entries = itemListEntries(next).map((entry) => previous.get(entry.item_id) ?? entry);
    const { data, error } = await service.rpc("create_takeoff_manual_poste", {
      p_tenant_id: scope.tenantId, p_project_id: scope.projectId, p_actor: context.userId, p_job_id: input.job_id.toLowerCase(),
      p_expected_revision: stored.row.revision, p_intent_key: input.intent_key.toLowerCase(), p_gesture_sha256: gesture,
      p_item_id: added[0]!.id, p_entries: entries as unknown as Json,
    });
    if (error) {
      const said = DATABASE_REFUSALS.find(([code]) => error.message?.includes(code))?.[1];
      // Another writer recorded a revision between the read and the command: read the list again, once.
      if (said === "TAKEOFF_ITEM_LIST_STALE" && attempt === 0) continue;
      if (said) refusal(said);
      throw mapSupabaseError(error, FAILURE);
    }
    const [row] = (data ?? []) as Array<{ item_id: string; answer_id: string; revision: number; replayed: boolean }>;
    if (!row) throw internalError(FAILURE);
    return manualPosteResultSchema.parse({ item_id: row.item_id, answer_id: row.answer_id, list_revision: row.revision,
      replayed: row.replayed });
  }
}
