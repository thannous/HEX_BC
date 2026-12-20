import "server-only";
import { canWriteAffaireItemList, requireAffaireAccess } from "@/lib/affaires/access-server";
import { conflict, forbidden } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { asRecord } from "@/lib/value-guards";
import type { TakeoffAnalysisTarget } from "./analysis-settings-contract";
import type { OutlineDraft, PlanChange } from "./estimate-outline-draft";
import { isTakeoffPlanDispatchActive } from "./local-dispatcher";
import { readPlanCopyDigest } from "./plan-copy-digest-server";
import { readPlanSheet } from "./plan-sheet-server";

export async function outlinePlanSheet(projectId: string, viewerKey: string) {
  const { context } = await requireAffaireAccess(projectId, "write");
  if (viewerKey !== context.tenantId + ":" + context.userId || !await canWriteAffaireItemList(projectId)) {
    throw forbidden("Ajout de plans non autorisé.");
  }
  const service = createServiceRoleClient();
  const [list, dispatch] = await Promise.all([service.rpc("takeoff_item_list_order_is_active"), isTakeoffPlanDispatchActive(service)]);
  if (list.error) throw list.error;
  const sheet = await readPlanSheet(projectId, null, dispatch && list.data === true);
  if (!sheet?.canPrepare) throw forbidden("Ajout de plans non autorisé.");
  return { sheet, dispatch, context };
}

/** Bind the exact current PDF twice, at attachment and just before its own explicit single-plan confirmation. */
export async function editOutlinePlan(projectId: string, viewerKey: string, target: TakeoffAnalysisTarget,
  listId: string | null, draft: OutlineDraft, command: PlanChange): Promise<OutlineDraft> {
  const { sheet, dispatch, context } = await outlinePlanSheet(projectId, viewerKey);
  const plans = draft.plans ?? [];
  const row = sheet.rows.find(r => r.id === command.file);
  const plan = plans.find(p => p.file === command.file);
  const changed = () => conflict("Le plan ou sa version a changé. Vérifiez le dossier avant de l’ajouter.");
  if (!row || row.uncertainCoverage || !sheet.planSetId || row.attempts.length) throw changed();
  const { tenantId, userId, supabase } = context;
  const file = await supabase.from("plan_files").select("id,plan_set_id,file_path,file_name,file_size_bytes")
    .eq("tenant_id", tenantId).eq("plan_set_id", sheet.planSetId).eq("id", row.id).maybeSingle();
  if (file.error || !file.data) throw changed();
  const digest = await readPlanCopyDigest(context, file.data);
  if (!digest) throw changed();
  if (command.kind === "reserve") {
    if (!plan || plan.digest !== digest || plan.logical !== row.key || !dispatch || sheet.listRevisionId !== listId
      || !row.confirmed || sheet.revision !== command.revision) throw changed();
    return { ...draft, plans: plans.map(p => p === plan ? { ...plan, actor: userId, intent: command.intent } : p) };
  }
  const duplicate = () => conflict("Ce plan est déjà rattaché ou a déjà été lu.");
  if (plans.some(p => p.file === row.id || p.logical === row.key || p.digest === digest)) throw duplicate();
  if (target.kind === "request") {
    const { data, error } = await createServiceRoleClient().from("takeoff_launch_requests").select("plans:manifest->plans")
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("id", target.id).single();
    if (error || !Array.isArray(data.plans)) throw changed();
    if (data.plans.some(p => asRecord(p)?.content_sha256 === digest || asRecord(p)?.logical_id === row.key)) throw duplicate();
  }
  return { ...draft, plans: [...plans, { file: row.id, logical: row.key, digest }] };
}
