import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { mapSupabaseError } from "@/lib/http/api-response";
import type { Database } from "@/types/database";
import { resolveDpgfItemListSource } from "./item-list-sources-server";
import { resolveSealableItemList } from "./item-list-server";
import { TAKEOFF_FREE_EXTRACTION_ORDER, type TakeoffLaunchOrder } from "./launch-request";
import type { TakeoffPreparation, TakeoffPreparationSource } from "./preparation";
import { proposalPlanScopeDigest } from "./dossier-item-proposal";
import type { Poste } from "./poste-list";

/** Check again just before the worker calls its provider. A free order has no SQL list revision lock. */
export async function automaticSourcesCurrent(service: SupabaseClient<Database>,
  project: { tenantId: string; projectId: string }, revision: number) {
  const [dpgf, latest] = await Promise.all([
    resolveDpgfItemListSource(project, service),
    service.from("takeoff_list_revisions").select("revision")
      .eq("tenant_id", project.tenantId).eq("project_id", project.projectId)
      .order("revision", { ascending: false }).limit(1),
  ]);
  if (latest.error) throw mapSupabaseError(latest.error, "Impossible de vérifier les postes du métré.");
  return !dpgf && (latest.data?.[0]?.revision ?? 0) === revision;
}

/** Explicit methods are sealed on confirmation. Pre-existing and pending launches keep their original contract. */
export async function sealedMeasuringOrder(service: SupabaseClient<Database>, input: {
  tenantId: string; projectId: string; payerId: string; perPlan: boolean;
  plans: readonly TakeoffPreparationSource[];
  method?: TakeoffPreparation["measurement_method"];
  scope?: TakeoffPreparation["scope"];
  /** A targeted read can offer only the plans covered for the pages actually requested. */
  limitToApprovedPlans?: boolean;
}): Promise<{ order: TakeoffLaunchOrder; items: readonly Poste[]; approvedPlanIds?: readonly string[] }
  | { blocked: "ITEM_LIST_TO_PREPARE" | "PREPARATION_NEEDS_REVIEW" }> {
  const free = { order: TAKEOFF_FREE_EXTRACTION_ORDER, items: [] };
  const review = { blocked: "PREPARATION_NEEDS_REVIEW" } as const;
  if (!input.perPlan) return input.method ? review : free;
  const { data: active, error } = await service.rpc("takeoff_item_list_order_is_active");
  if (error) throw mapSupabaseError(error, "Impossible de lire l’activation de la liste des postes.");
  if (active !== true) return input.method ? review : free;
  if (input.method?.kind === "automatic") {
    return await automaticSourcesCurrent(service, input, input.method.list_revision) ? free : review;
  }
  const { scope, ...order } = input;
  const scopeDigests = scope && new Map(order.plans.filter(plan => plan.active && plan.kind === "plan")
    .map(plan => [plan.document_id, proposalPlanScopeDigest(scope, plan)]));
  const expectedFirstDigest = input.method?.list_revision === 0 ? input.method.proposal_digest : undefined;
  if (input.method?.list_revision === 0 && !expectedFirstDigest) return review;
  const sealed = await resolveSealableItemList(service, { ...order, scopeDigests, expectedFirstDigest });
  if (!sealed.order) return expectedFirstDigest ? review : { blocked: "ITEM_LIST_TO_PREPARE" };
  if (input.method) {
    // A usable DPGF can create its first revision at admission, never substitute a concurrent template.
    const expected = input.method.list_revision;
    const firstDpgf = expected === 0 && sealed.order.list.revision === 1 && sealed.items.every(item => item.origin.kind === "dpgf");
    if (!sealed.order.list.item_count || (!firstDpgf && expected !== sealed.order.list.revision)) return review;
  }
  return sealed.order.list.item_count === 0 ? free : {
    order: sealed.order, items: sealed.items, ...(sealed.approvedPlanIds && { approvedPlanIds: sealed.approvedPlanIds }),
  };
}
