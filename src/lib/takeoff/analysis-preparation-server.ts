import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { describeWaitingReading, type WaitingReadingList } from "@/lib/takeoff/analysis-preparation";
import type { TakeoffAnalysisPreparation } from "@/lib/takeoff/analysis-settings-contract";
import { sealedBriefPlansSchema } from "@/lib/takeoff/brief-plan-choice";
import { briefTakeoffFramingSchema, scopeBriefTakeoffDraft } from "@/lib/takeoff/brief-takeoff-framing";
import { readDossierPlanSet } from "@/lib/takeoff/launch-dossier-server";
import { takeoffPreparationSchema, type TakeoffPreparation } from "@/lib/takeoff/preparation";
import { loadPreparation } from "@/lib/takeoff/preparation-server";
import { asRecord } from "@/lib/value-guards";
import type { Database } from "@/types/database";

type Client = SupabaseClient<Database>;
type Scope = { tenantId: string; projectId: string };
const FAILURE = "Impossible de lire la préparation de cette analyse.";

/** The states of a request that has not started: no analysis of it exists yet. */
export const WAITING_REQUEST_STATES = ["evaluating", "not_eligible", "blocked"] as const;
const WAITING_STATES = new Set<string>(WAITING_REQUEST_STATES);

export type WaitingRequestRow = { id: string; state: string; reason_code: string | null; item_list_revision_id: string | null };

export function isWaitingRequest(request: Pick<WaitingRequestRow, "state">) {
  return WAITING_STATES.has(request.state);
}

/**
 * The preparation a waiting request will seal, as its evaluation reads it: the one it sealed, else the one confirmed with
 * it (`brief_framing`), else the affaire's saved preparation for the dossier's plans, read with the member's own session.
 */
async function readRequestPreparation(member: Client, scope: Scope, sealed: { preparation_snapshot: unknown; brief_framing: unknown },
  selected: string[] | null): Promise<TakeoffPreparation | null> {
  const snapshot = takeoffPreparationSchema.safeParse(asRecord(sealed.preparation_snapshot)?.preparation);
  if (snapshot.success) return snapshot.data;
  const framing = briefTakeoffFramingSchema.safeParse(sealed.brief_framing);
  if (framing.success) return framing.data.preparation;
  if (sealed.brief_framing != null) return null;
  const planSet = await readDossierPlanSet(createServiceRoleClient(), scope.tenantId, scope.projectId);
  const { draft } = await loadPreparation({ supabase: member, tenantId: scope.tenantId }, scope.projectId, planSet?.id);
  return selected ? scopeBriefTakeoffDraft(draft, selected) : draft;
}

/**
 * Whether the request will seal a list of items rather than a free extraction: the condition of the preparation's own
 * « Postes à mesurer » (preparation-item-list-server.ts), a launch request read plan by plan once the owner activated the
 * measuring order. A request already waiting on its list reads one whatever the flags say now.
 */
async function readsItemList(service: Client, reasonCode: string | null) {
  if (reasonCode === "ITEM_LIST_TO_PREPARE") return true;
  const flags = await Promise.all(["takeoff_launch_is_active", "takeoff_plan_dispatch_is_active", "takeoff_item_list_order_is_active"]
    .map(async (name) => {
      const { data, error } = await service.rpc(name as "takeoff_launch_is_active");
      if (error) throw mapSupabaseError(error, FAILURE);
      return data === true;
    }));
  return flags.every(Boolean);
}

/** The list the request sealed, else the affaire's latest one: the list the reading will read. */
async function readWaitingList(member: Client, scope: Scope, revisionId: string | null): Promise<WaitingReadingList> {
  const query = member.from("takeoff_list_revisions").select("item_count, sources")
    .eq("tenant_id", scope.tenantId).eq("project_id", scope.projectId);
  const { data, error } = await (revisionId ? query.eq("id", revisionId)
    : query.order("revision", { ascending: false }).limit(1)).maybeSingle();
  if (error) throw mapSupabaseError(error, FAILURE);
  return data ? { itemCount: data.item_count, sources: data.sources } : null;
}

/**
 * What the card of a reading launched but not started says: its preparation, the list it will read and why it waits.
 * Called once the member's own session has read the request (the endpoint's authorization): the request's sealed
 * columns, which no member reads, are then read by the server for that request only, and only their summary is returned
 * (counts and the preparation's own words, never a piece's name).
 */
export async function readWaitingRequestPreparation(member: Client, scope: Scope,
  request: WaitingRequestRow, viewerId?: string): Promise<TakeoffAnalysisPreparation | null> {
  if (!isWaitingRequest(request)) return null;
  const service = createServiceRoleClient();
  const { data: sealed, error } = await service.from("takeoff_launch_requests")
    .select("preparation_snapshot, brief_framing, selected_plans")
    .eq("tenant_id", scope.tenantId).eq("project_id", scope.projectId).eq("id", request.id).maybeSingle();
  if (error) throw mapSupabaseError(error, FAILURE);
  if (!sealed) return null;
  const plans = sealedBriefPlansSchema.safeParse(sealed.selected_plans);
  const selected = sealed.selected_plans != null && plans.success ? Object.keys(plans.data) : null;
  const [preparation, list, canCancel] = await Promise.all([
    readRequestPreparation(member, scope, sealed, selected),
    // A free extraction reads no list: none is said, not even the affaire's last one.
    readsItemList(service, request.reason_code)
      .then((reads) => reads ? readWaitingList(member, scope, request.item_list_revision_id) : undefined),
    // « Annuler ce lancement »: the database's own rule (a member who may pay on the affaire).
    viewerId ? service.rpc("takeoff_launch_request_can_cancel", { p_request_id: request.id, p_actor: viewerId })
      .then(({ data, error: canCancelError }) => {
        if (canCancelError) throw mapSupabaseError(canCancelError, FAILURE);
        return data === true;
      }) : false,
  ]);
  if (!preparation) return null;
  const said = describeWaitingReading({ preparation, selectedPlanIds: selected ? new Set(selected) : null, list,
    reasonCode: request.reason_code });
  return canCancel ? { ...said, canCancel: true } : said;
}
