import "server-only";

import {
  TAKEOFF_ITEMS_SELECT,
  type AuthenticatedTakeoffContext,
  type TakeoffItemRow,
} from "@/lib/takeoff/job-read-server";
import {
  TAKEOFF_ITEM_CONCURRENCY_ERROR,
  type TakeoffItemPatchUpdate,
} from "@/lib/takeoff/item-patch-preparation";
import { mapApplyTakeoffRpcError } from "@/lib/takeoff/apply-errors";
import type { TakeoffItemBulkSelection } from "@/lib/takeoff/types";

type TakeoffItemPatchScope = {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  jobId: string;
  itemId: string;
};

type TakeoffItemPatchRowResult =
  | { success: false; error: string }
  | { success: true; item: TakeoffItemRow };

export async function readTakeoffItemForPatch(
  input: TakeoffItemPatchScope
): Promise<TakeoffItemPatchRowResult> {
  const { data, error } = await input.supabase
    .from("takeoff_items" as never)
    .select(TAKEOFF_ITEMS_SELECT as never)
    .eq("id" as never, input.itemId as never)
    .eq("job_id" as never, input.jobId as never)
    .eq("tenant_id" as never, input.tenantId as never)
    .maybeSingle();

  if (error) return { success: false, error: "Impossible de charger l'item." };
  if (!data) return { success: false, error: "Item introuvable." };
  return { success: true, item: data as TakeoffItemRow };
}

const TAKEOFF_ITEM_COLUMNS = TAKEOFF_ITEMS_SELECT.split(",").map((column) => column.trim());

/**
 * Saves one line as it was read (its updated_at), through update_takeoff_item_for_review: the version's lock first,
 * then the line's (TI-677). The rules' peer invalidation locks every other line of the version; two saves that each
 * held their own line first could deadlock. The row comes back with the review's columns (TAKEOFF_ITEMS_SELECT).
 */
export async function updateTakeoffItemWithExpectedTimestamp(
  input: TakeoffItemPatchScope & {
    expectedUpdatedAt: string;
    expectedRulesEvaluatedAt?: string;
    selection?: TakeoffItemBulkSelection;
    updatePayload: TakeoffItemPatchUpdate;
  }
): Promise<TakeoffItemPatchRowResult> {
  const { data, error } = await input.supabase.rpc("update_takeoff_item_for_review" as never, {
    p_tenant_id: input.tenantId,
    p_job_id: input.jobId,
    p_item_id: input.itemId,
    p_expected_updated_at: input.expectedUpdatedAt,
    p_fields: input.selection ? { ...input.updatePayload, bulk_selection: input.selection } : input.updatePayload,
    ...(input.expectedRulesEvaluatedAt ? { p_expected_rules_evaluated_at: input.expectedRulesEvaluatedAt } : {}),
  } as never);

  if (error?.code === "22023" && error.message === "TAKEOFF_REDUCTION_INVALID") {
    return { success: false, error: "Ce retrait ne correspond plus à la longueur ou à la cible affichée. Rechargez la revue." };
  }
  if (error?.message === "TAKEOFF_ALTERNATIVE_SOURCES_CONFLICT") {
    return { success: false, error: mapApplyTakeoffRpcError(error, { jobId: input.jobId }).message };
  }
  if (error?.message === "TAKEOFF_BULK_LINE_NOT_PENDING") {
    return { success: false, error: "Cette ligne n’attend plus d’inclusion dans cette sélection." };
  }
  if (error?.message === "TAKEOFF_BULK_ESTIMATED_JOB_REQUIRED") {
    return { success: false, error: "L’inclusion des estimations est réservée à un métré préparé comme estimation." };
  }
  if (error?.message === "TAKEOFF_BULK_QUANTITY_ENTRY_REQUIRED") {
    return { success: false, error: "Saisissez la quantité et sa justification dans la revue." };
  }
  if (error?.message === "TAKEOFF_BULK_LOCALIZED_PROOF_REQUIRED") {
    return { success: false, error: "Renseignez la page source et une preuve avant d’inclure la ligne." };
  }
  if (error) return { success: false, error: "Impossible de mettre à jour l'item." };
  const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  if (!row) return { success: false, error: TAKEOFF_ITEM_CONCURRENCY_ERROR };
  return { success: true, item: Object.fromEntries(TAKEOFF_ITEM_COLUMNS.map((column) => [column, row[column]])) as TakeoffItemRow };
}
