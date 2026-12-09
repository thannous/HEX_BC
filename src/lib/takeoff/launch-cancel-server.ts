import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { describeTakeoffLaunchCancel, isTakeoffLaunchRequestCanceled } from "@/lib/takeoff/launch-request";
import { launchError } from "@/lib/takeoff/launch-request-errors-server";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import { isRecord, UUID_PATTERN } from "@/lib/value-guards";
import type { Database } from "@/types/database";

/**
 * « Annuler ce lancement » (migration 20261208222200_takeoff_launch_request_cancel.sql): a member who may pay on the
 * affaire cancels its launch that has not started; it is set aside for good and the takeoff's options launch again. What
 * the screens say of such a launch: who canceled it, as the reader may read that name.
 */

const refusal = (status: 403 | 404 | 409, code: TakeoffErrorCode, message: string) =>
  new TakeoffError({ status, code, retryable: false, message });

export const TAKEOFF_CANCEL_STARTED_MESSAGE = "Le métré a déjà démarré : il ne peut plus être annulé. Suivez-le dans le centre d’activité.";
export const TAKEOFF_CANCEL_NOT_OPEN_MESSAGE = "Ce lancement n’attend plus : rechargez l’affaire pour voir l’état du métré.";

export async function cancelTakeoffLaunchRequest(input: { context: AuthenticatedTenantContext; projectId: string; requestId: string }) {
  const { context } = input;
  // The preparation's write rule first (as the stop): the database then requires a member who may pay on the affaire.
  await assertPreparationProjectAccess(context, input.projectId, true);
  const { data, error } = await createServiceRoleClient().rpc("cancel_takeoff_launch_request", {
    p_tenant_id: context.tenantId, p_project_id: input.projectId, p_actor: context.userId, p_request_id: input.requestId,
  });
  if (error?.message === "TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE") {
    throw refusal(403, TakeoffErrorCode.FORBIDDEN, "Votre rôle ne permet pas d’annuler le lancement du métré de cette affaire.");
  }
  if (error?.message === "TAKEOFF_LAUNCH_REQUEST_NOT_FOUND") {
    throw refusal(404, TakeoffErrorCode.NOT_FOUND, "Ce lancement n’existe plus sur cette affaire. Rechargez l’affaire.");
  }
  if (error) launchError(error, "Impossible d’annuler le lancement du métré.");
  const row = (data as Array<{ outcome: string; request_state: string }> | null)?.[0];
  if (row?.outcome === "started") throw refusal(409, TakeoffErrorCode.CONFLICT, TAKEOFF_CANCEL_STARTED_MESSAGE);
  if (row?.outcome === "not_open") throw refusal(409, TakeoffErrorCode.CONFLICT, TAKEOFF_CANCEL_NOT_OPEN_MESSAGE);
  if (row?.outcome !== "canceled") {
    throw new TakeoffError({ status: 500, code: TakeoffErrorCode.INTERNAL_ERROR, retryable: false,
      message: "Impossible d’annuler le lancement du métré." });
  }
  return { outcome: "canceled" as const, message: describeTakeoffLaunchCancel("vous") };
}

/** The member a canceled request names (reason_details.canceled_by), or null for any other request. */
export function takeoffCancelerOf(request: { state: string; reason_code: string | null; reason_details: unknown }) {
  if (!isTakeoffLaunchRequestCanceled(request.state, request.reason_code) || !isRecord(request.reason_details)) return null;
  const member = request.reason_details.canceled_by;
  return typeof member === "string" && UUID_PATTERN.test(member) ? member.toLowerCase() : null;
}

/**
 * Who canceled each of these requests, as the reader names them: « vous » for themselves, else the name their profile
 * shows to this reader (read with their own session, so under its own policy), else nobody. Never an identifier.
 */
export async function readTakeoffCancelers(member: { supabase: SupabaseClient<Database>; userId: string },
  requests: ReadonlyArray<{ state: string; reason_code: string | null; reason_details: unknown }>): Promise<Map<string, string>> {
  const viewer = member.userId.toLowerCase();
  const others = [...new Set(requests.map(takeoffCancelerOf).filter((id): id is string => id !== null && id !== viewer))];
  const names = new Map<string, string>([[viewer, "vous"]]);
  if (!others.length) return names;
  const { data, error } = await member.supabase.from("profiles").select("id, full_name").in("id", others);
  // A name that cannot be read is not said; the cancel still is.
  if (error) return names;
  for (const profile of data ?? []) {
    const name = profile.full_name?.trim();
    if (name) names.set(profile.id.toLowerCase(), name);
  }
  return names;
}

/** What a canceled request says, naming who canceled it as `readTakeoffCancelers` read it. */
export function describeCanceledTakeoffRequest(request: { state: string; reason_code: string | null; reason_details: unknown },
  cancelers: ReadonlyMap<string, string>) {
  const member = takeoffCancelerOf(request);
  return describeTakeoffLaunchCancel(member ? cancelers.get(member) ?? null : null);
}
