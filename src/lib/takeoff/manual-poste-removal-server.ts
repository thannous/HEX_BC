import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { conflict, forbidden, internalError, mapSupabaseError, notFound, unprocessableEntity } from "@/lib/http/api-response";
import { assertTakeoffEnabled } from "./feature-flags";
import {
  MANUAL_POSTE_REMOVAL_REFUSALS,
  manualPosteRemovalPreviewSchema,
  manualPosteRemovalResultSchema,
  type ManualPosteRemovalPreview,
  type ManualPosteRemovalRefusal,
  type ManualPosteRemovalRequest,
  type ManualPosteRemovalResult,
} from "./manual-poste-contracts";

const FAILURE = "Impossible de supprimer ce poste.";

/** A refusal of the removal in the member's words, with its HTTP status. */
export function manualPosteRemovalRefusal(code: ManualPosteRemovalRefusal): never {
  const message = MANUAL_POSTE_REMOVAL_REFUSALS[code];
  switch (code) {
    case "TAKEOFF_ITEM_LIST_FORBIDDEN": throw forbidden(message, undefined, code);
    case "TAKEOFF_POSTE_REMOVAL_NOT_FOUND": throw notFound(message, undefined, code);
    case "TAKEOFF_POSTE_REMOVAL_INVALID": throw unprocessableEntity(message, undefined, code);
    default: throw conflict(message, undefined, code);
  }
}

/**
 * The database's codes, the marks' writer's included (it runs inside the command): its right refused is the list's,
 * its revision moved is the counts changed.
 */
const DATABASE_REFUSALS: ReadonlyArray<[string, ManualPosteRemovalRefusal]> = [
  ["TAKEOFF_ITEM_LIST_FORBIDDEN", "TAKEOFF_ITEM_LIST_FORBIDDEN"],
  ["TAKEOFF_MARKS_FORBIDDEN", "TAKEOFF_ITEM_LIST_FORBIDDEN"],
  ["TAKEOFF_POSTE_REMOVAL_NOT_FOUND", "TAKEOFF_POSTE_REMOVAL_NOT_FOUND"],
  ["TAKEOFF_MARKS_ITEM_REMOVED", "TAKEOFF_POSTE_REMOVAL_NOT_FOUND"],
  ["TAKEOFF_POSTE_REMOVAL_NOT_MANUAL", "TAKEOFF_POSTE_REMOVAL_NOT_MANUAL"],
  ["TAKEOFF_POSTE_REMOVAL_RETAINED", "TAKEOFF_POSTE_REMOVAL_RETAINED"],
  ["TAKEOFF_POSTE_REMOVAL_SENT", "TAKEOFF_POSTE_REMOVAL_SENT"],
  ["TAKEOFF_MARKS_PLAN_SENT", "TAKEOFF_POSTE_REMOVAL_SENT"],
  ["TAKEOFF_ITEM_LIST_STALE", "TAKEOFF_ITEM_LIST_STALE"],
  ["TAKEOFF_ITEM_LIST_IDENTITY_CONFLICT", "TAKEOFF_ITEM_LIST_STALE"],
  ["TAKEOFF_POSTE_REMOVAL_CHANGED", "TAKEOFF_POSTE_REMOVAL_CHANGED"],
  ["TAKEOFF_MARKS_REVISION_CONFLICT", "TAKEOFF_POSTE_REMOVAL_CHANGED"],
  ["TAKEOFF_MARKS_ANSWER_REPLACED", "TAKEOFF_POSTE_REMOVAL_CHANGED"],
  ["TAKEOFF_ITEM_LIST_INTENT_CONFLICT", "TAKEOFF_ITEM_LIST_INTENT_CONFLICT"],
  ["TAKEOFF_POSTE_REMOVAL_INVALID", "TAKEOFF_POSTE_REMOVAL_INVALID"],
];

export function knownRemovalRefusal(message: string | undefined): ManualPosteRemovalRefusal | null {
  return DATABASE_REFUSALS.find(([code]) => message?.includes(code))?.[1] ?? null;
}

const previewRowSchema = manualPosteRemovalPreviewSchema.omit({ reason: true });

/**
 * What removing the poste would take with it (its live tracés, its marks on its current readings) and, when it stays, why:
 * the database's rule, read with the member's session in the company they work in now. A poste the member cannot read is
 * not found. Nothing is written; the command decides again under its locks.
 */
export async function readManualPosteRemoval(projectId: string, itemId: string): Promise<ManualPosteRemovalPreview> {
  const { context, project } = await requireAffaireAccess(projectId, "read");
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  const { data, error } = await context.supabase.rpc("read_takeoff_manual_poste_removal", {
    p_tenant_id: context.tenantId, p_project_id: project.id, p_item_id: itemId.toLowerCase() });
  if (error) throw mapSupabaseError(error, "Impossible de vérifier ce poste.");
  if (!data) manualPosteRemovalRefusal("TAKEOFF_POSTE_REMOVAL_NOT_FOUND");
  const row = previewRowSchema.parse(data);
  const refusal = row.refusal === null ? null : knownRemovalRefusal(row.refusal) ?? "TAKEOFF_POSTE_REMOVAL_INVALID";
  // A poste no longer in the list is not found, as one the member cannot read.
  if (refusal === "TAKEOFF_POSTE_REMOVAL_NOT_FOUND") manualPosteRemovalRefusal(refusal);
  return { ...row, refusal, reason: refusal ? MANUAL_POSTE_REMOVAL_REFUSALS[refusal] : null };
}

/**
 * « Supprimer ce poste »: the poste, its tracés and its marks removed in one command of the database, with the member's
 * session (its right, the company it works in now, the list's revision read and the counts confirmed are checked there,
 * after its locks). The same intention key answers the same removal.
 */
export async function removeManualPoste(projectId: string, itemId: string,
  input: ManualPosteRemovalRequest): Promise<ManualPosteRemovalResult> {
  const { context, project } = await requireAffaireAccess(projectId, "read");
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  const { data, error } = await context.supabase.rpc("remove_takeoff_manual_poste", {
    p_tenant_id: context.tenantId, p_project_id: project.id, p_item_id: itemId.toLowerCase(),
    p_expected_revision: input.expected_revision, p_intent_key: input.intent_key.toLowerCase(),
    p_traces: input.traces, p_marks: input.marks,
  });
  if (error) {
    const refused = knownRemovalRefusal(error.message);
    if (refused) manualPosteRemovalRefusal(refused);
    throw mapSupabaseError(error, FAILURE);
  }
  const parsed = manualPosteRemovalResultSchema.safeParse(data);
  if (!parsed.success) throw internalError(FAILURE);
  return parsed.data;
}
