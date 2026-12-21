import "server-only";

import { z } from "zod";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { mapSupabaseError } from "@/lib/http/api-response";
import { WAITING_REQUEST_STATES } from "./analysis-preparation-server";
import { isTakeoffLaunchActive } from "./launch-request-server";
import { isTakeoffPlanDispatchActive } from "./local-dispatcher";
import { isItemListSealable, loadAffaireItemList, type AffaireItemListView } from "./item-list-server";
import type { ItemListPrepareReason } from "./item-list-sources-server";
import { fetchPlanSetsForProject } from "./plans";
import { createEmptyTakeoffPreparation, takeoffPreparationSourceSchema, type TakeoffPreparationSource } from "./preparation";
import { readPreparationSourceRows } from "./preparation-repository";
import { PreparationPlanSealError, sealPreparationSources } from "./preparation-server";

/** What the preparation's « Postes à mesurer » shows: the list a launch would read, and the three ways to set one. */
export type PreparationItemList = {
  /** A launch of these plans finds a list to seal (resolveSealableItemList, the seal's own rule). */
  ready: boolean;
  /** The list retained: where it comes from, its revision and its count. A usable DPGF not recorded yet counts as one. */
  current: { origin: string; revision: number | null; itemCount: number } | null;
  dpgf: { state: "usable"; filename: string } | { state: "prepare"; reason: ItemListPrepareReason }
    | { state: "choose" } | { state: "empty" } | { state: "none" };
  canWrite: boolean;
  /** A proposal from the plans can be asked (no usable DPGF, a right to write, a plan set with files). */
  canProposeFromPlans: boolean;
  revision: number;
  proposalDigest?: string;
  planSets: { id: string; name: string }[];
  templateOptions?: AffaireItemListView["templateOptions"];
  templateOptionsUnavailable?: AffaireItemListView["templateOptionsUnavailable"];
};

/** The plans a launch would read, as the page holds them: what the seal compares with an approval from the plans. */
export const preparationItemListPlansSchema = z.array(z.object({
  document_id: z.string().trim().min(1).max(4000),
  plan_set_id: z.string().trim().min(1).max(4000).nullable(),
  content_hash: z.string().regex(/^[a-f0-9]{64}$/i).nullable(),
  pages: z.array(z.number().int().positive()).max(2000),
  scope_digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict()).max(200);
export type PreparationItemListPlans = z.infer<typeof preparationItemListPlansSchema>;

function originOf(list: AffaireItemListView): string {
  const current = list.current;
  if (current?.templateApplication) {
    return `${current.templateApplication.kind === "personal" ? "Gabarit personnel" : "Gabarit d’entreprise"} ${current.templateApplication.title}`;
  }
  const kinds = new Set((current?.items ?? list.proposal?.items ?? []).map(({ origin }) => origin.kind));
  if (kinds.has("dossier")) return "Proposée depuis les plans";
  if (kinds.has("dpgf")) return list.sources.kind === "dpgf" ? `DPGF « ${list.sources.filename} »` : "DPGF";
  if (kinds.has("template")) return "Gabarit";
  return "Saisie à la main";
}

/** Whether the measuring order applies to a launch from the page now: launch, dispatch plan by plan and the order on. */
async function isItemListOrderActive(service: ReturnType<typeof createServiceRoleClient>) {
  const [launch, dispatch] = await Promise.all([isTakeoffLaunchActive(service), isTakeoffPlanDispatchActive(service)]);
  if (!launch || !dispatch) return false;
  const { data: active, error } = await service.rpc("takeoff_item_list_order_is_active");
  if (error) throw mapSupabaseError(error, "Impossible de lire l’activation de la liste des postes.");
  return active === true;
}

/** A request of the affaire launched and not started that waits on its list, read with the member's own session. */
async function hasRequestWaitingOnItemList(context: AuthenticatedTenantContext, projectId: string) {
  const { data, error } = await context.supabase.from("takeoff_launch_requests").select("id")
    .eq("tenant_id", context.tenantId).eq("project_id", projectId)
    .in("state", [...WAITING_REQUEST_STATES]).eq("reason_code", "ITEM_LIST_TO_PREPARE").limit(1);
  if (error) throw mapSupabaseError(error, "Impossible de lire le métré en attente de l’affaire.");
  return (data?.length ?? 0) > 0;
}

/**
 * The plans with the hashes their launch would seal. A preparation's plans hold none until their first sealing (the
 * launch's confirmation), while a list proposed from the plans recorded the hashes its own sealing read: each plan
 * without one is read as the launch's sealing reads it (`sealPreparationSources`), through the member's own session and
 * only for a plan of this affaire and plan set. A plan that holds a hash keeps it, nothing read; one the sealing cannot
 * read keeps none, as its launch would stop on it.
 */
async function withSealedPlanHashes(context: AuthenticatedTenantContext, projectId: string,
  plans: readonly TakeoffPreparationSource[]): Promise<readonly TakeoffPreparationSource[]> {
  const rows = await readPreparationSourceRows(context, projectId);
  const affairePlans = new Map(rows.sources.filter(({ kind }) => kind === "plan").map((source) => [source.document_id, source]));
  const draft = createEmptyTakeoffPreparation();
  draft.sources = plans.flatMap((plan) => {
    const source = plan.kind === "plan" && plan.active && !plan.content_hash ? affairePlans.get(plan.document_id) : undefined;
    return source && source.plan_set_id === plan.plan_set_id ? [{ ...source, active: true, pages: [...plan.pages] }] : [];
  });
  if (!draft.sources.length) return plans;
  try {
    await sealPreparationSources(draft, { supabase: context.supabase, affaire: { tenantId: context.tenantId, projectId },
      sources: rows.sources, documents: rows.documents, onReferenceIssue: "omit" });
  } catch (error) {
    // The plans read before it keep their hash.
    if (!(error instanceof PreparationPlanSealError)) throw error;
  }
  const hashes = new Map(draft.sources.flatMap(({ document_id, content_hash }) => content_hash ? [[document_id, content_hash]] : []));
  return plans.map((plan) => !plan.content_hash && hashes.has(plan.document_id) ? { ...plan, content_hash: hashes.get(plan.document_id)! } : plan);
}

/**
 * The item list of an affaire as its preparation needs it, or null when no launch from the page reads one: the measuring
 * order applies to a launch request read plan by plan, once the owner activated it (item-list-seal-server.ts). A request
 * already waiting on its list reads one whatever the flags say now (analysis-preparation-server.ts): its list is shown.
 */
export async function loadPreparationItemList(projectId: string, plans: PreparationItemListPlans): Promise<PreparationItemList | null> {
  const service = createServiceRoleClient();
  if (!(await isItemListOrderActive(service))) {
    const { context } = await requireAffaireAccess(projectId, "read");
    if (!(await hasRequestWaitingOnItemList(context, projectId))) return null;
  }
  // Read first under the member's own access: the seal's rule below reads with the service.
  const [list, planSets] = await Promise.all([
    loadAffaireItemList(projectId, { includePersonalTemplates: true }),
    fetchPlanSetsForProject(projectId).catch(() => []),
  ]);
  const { context } = await requireAffaireAccess(projectId, "read");
  const ready = await isItemListSealable(service, {
    tenantId: context.tenantId, projectId: list.projectId, payerId: context.userId,
    plans: plans.map((plan) => takeoffPreparationSourceSchema.parse({ document_id: plan.document_id, document_name: plan.document_id,
      kind: "plan", revision: null, source_version: "", pages: plan.pages, active: true, confirmed: false,
      plan_set_id: plan.plan_set_id, content_hash: plan.content_hash })),
    // Read-only hint. Admission derives these again from the sealed preparation.
    scopeDigests: new Map(plans.map(plan => [plan.document_id, plan.scope_digest])),
    hashPlans: (unhashed) => withSealedPlanHashes(context, list.projectId, unhashed),
  });
  const usable = list.sources.kind === "dpgf" && !list.canProposeFromPlans;
  const proposed = usable ? list.proposal?.items.length ?? null : null;
  const withFiles = planSets.filter(({ file_count }) => file_count > 0).map(({ id, name }) => ({ id, name }));
  return {
    ready,
    current: list.current ? { origin: originOf(list), revision: list.current.revision, itemCount: list.current.items.length }
      : proposed !== null ? { origin: originOf(list), revision: null, itemCount: proposed } : null,
    dpgf: list.sources.kind === "dpgf" ? (usable ? { state: "usable", filename: list.sources.filename } : { state: "empty" })
      : list.sources.kind === "prepare" ? { state: "prepare", reason: list.sources.reason }
      : list.sources.kind === "choose" ? { state: "choose" } : { state: "none" },
    canWrite: list.canWrite,
    canProposeFromPlans: list.canProposeFromPlans && list.canWrite && withFiles.length > 0,
    revision: list.current?.revision ?? 0,
    ...(!list.current && usable && list.proposal && { proposalDigest: list.proposal.digest }),
    planSets: withFiles,
    ...(list.templateOptions !== undefined && { templateOptions: list.templateOptions }),
    ...(list.templateOptionsUnavailable && { templateOptionsUnavailable: list.templateOptionsUnavailable }),
  };
}
