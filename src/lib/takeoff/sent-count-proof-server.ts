import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { mapSupabaseError } from "@/lib/http/api-response";
import { itemDetailCountProofKey, type ItemDetailAddress } from "./item-detail-address";
import { UUID_PATTERN } from "@/lib/value-guards";

export async function readSentCountProofKey(projectId: string, address: ItemDetailAddress) {
  const key = itemDetailCountProofKey(address);
  const { planKey, versionId, jobId, answerId, itemId, page, marksRevision } = address;
  if (!key || !planKey || !UUID_PATTERN.test(planKey) || !versionId || !jobId || !answerId || page === null) return null;
  const { context, project } = await requireAffaireAccess(projectId, "read");
  const { data, error } = await context.supabase.from("takeoff_item_send_parts")
    .select("id,target:takeoff_item_send_targets!takeoff_item_send_parts_target_fkey!inner(estimate_item_id)")
    .match({ tenant_id: context.tenantId, project_id: project.id, version_id: versionId, job_id: jobId,
      answer_id: answerId, item_id: itemId, plan_logical_id: planKey, marks_revision: marksRevision })
    .eq("state", "live").eq("kind", "verified_count").eq("quantity", 1).filter("pages", "eq", `{${page}}`)
    .eq("target.item_id", itemId).not("target.estimate_item_id", "is", null)
    .limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de relire la preuve du comptage envoyé.");
  return data ? key : null;
}
