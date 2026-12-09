"use server";

import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import { mapSupabaseError } from "@/lib/http/api-response";
import { verticalStatus } from "@/lib/takeoff/vertical-status";
import { verticalReceipt } from "@/lib/takeoff/vertical-send-contracts";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { countTakeoffVerticals, loadPosteVerticalRegister, writePosteVerticalPart } from "@/lib/takeoff/vertical-register-poste-server";

const READ_FAILED = "Impossible de lire les liaisons verticales de l’affaire.";

/** « Liaisons verticales » on a poste: whether the rubric holds a vertical, and the rubric with the poste's qualifiers. */
export async function countTakeoffVerticalsAction(projectId: string) {
  return runSafeTakeoffAction(() => countTakeoffVerticals({ projectId }), READ_FAILED);
}

export async function loadPosteVerticalRegisterAction(projectId: string, itemId: string) {
  return runSafeTakeoffAction(() => loadPosteVerticalRegister({ projectId, itemId }), READ_FAILED);
}

/** Sets, changes or withdraws the poste's vertical part (lot 2c): the server computes its figure again from the rubric. */
export async function writePosteVerticalPartAction(command: unknown) {
  return runSafeTakeoffAction(() => writePosteVerticalPart(command), "Impossible d’enregistrer les liaisons verticales du poste.");
}

export async function readVerticalStatusesAction(projectId: string, itemIds: string[]) {
  return runSafeTakeoffAction(async () => {
    const ctx = await getAuthenticatedContext();
    await assertPreparationProjectAccess(ctx,z.uuid().parse(projectId));
    const { data,error } = await ctx.supabase.rpc("read_takeoff_vertical_statuses",{
      p_tenant:ctx.tenantId,p_project:projectId,p_items:z.array(z.uuid()).max(500).parse(itemIds),
    });
    if (error) throw mapSupabaseError(error,READ_FAILED);
    return z.array(verticalStatus).parse(data);
  }, READ_FAILED);
}

export async function readVerticalReceiptAction(projectId:string, receiptId:string) {
  return runSafeTakeoffAction(async () => {
    const ctx = await getAuthenticatedContext();
    await assertPreparationProjectAccess(ctx,z.uuid().parse(projectId));
    const { data,error } = await ctx.supabase.from("takeoff_item_send_receipts").select("id,version_id,result,command_kind")
      .match({ tenant_id:ctx.tenantId,project_id:projectId,id:z.uuid().parse(receiptId) }).maybeSingle();
    if (error) throw mapSupabaseError(error,READ_FAILED);
    if (!data || (data.command_kind !== "verticals" && data.command_kind !== "copy")) return null;
    const result = z.record(z.string(),z.unknown()).parse(data.result);
    if (data.command_kind === "copy") {
      const copy = z.object({ source_version_id:z.uuid(), copied_from_receipt_id:z.uuid() }).parse(result);
      return { kind:"copy" as const, id:data.id, ...copy };
    }
    const version = await ctx.supabase.from("estimate_versions").select("currency").eq("tenant_id",ctx.tenantId)
      .eq("project_id",projectId).eq("id",data.version_id).single();
    if (version.error) throw mapSupabaseError(version.error,READ_FAILED);
    return { kind:"send" as const, currency:version.data.currency, receipt:verticalReceipt.parse({ ...result, receipt_id:data.id, replayed:true }) };
  }, READ_FAILED);
}
