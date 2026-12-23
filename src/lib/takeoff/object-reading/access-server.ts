import "server-only";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { ApiError } from "@/lib/http/api-error";
import { mapSupabaseError, type SupabaseErrorLike } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { mayOperate } from "@/lib/takeoff/count-marks-server";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import type { TakeoffPaymentScope } from "@/lib/takeoff/payment-mandate-server";
import { OBJECT_READING_REFUSALS, objectReadingRefusal, type ObjectReadingRefusal } from "./contracts";

/** 409 for the others: the affaire, the plan or the reading is not in the state the person saw. */
const STATUS: Partial<Record<ObjectReadingRefusal, 403 | 404 | 422>> = {
  TAKEOFF_OBJECTS_DISABLED: 404, TAKEOFF_OBJECTS_NOT_FOUND: 404,
  TAKEOFF_OBJECTS_FORBIDDEN: 403, TAKEOFF_OBJECTS_NOT_PAYER: 403,
  TAKEOFF_OBJECTS_INVALID: 422, TAKEOFF_OBJECTS_NO_KIND: 422, TAKEOFF_OBJECTS_KEY_REQUIRED: 422, TAKEOFF_OBJECTS_SCALE_REQUIRED: 422,
  TAKEOFF_OBJECTS_TOO_MANY_ZONES: 422, TAKEOFF_OBJECTS_NOTHING_TO_READ: 422, TAKEOFF_OBJECTS_CEILING_TOO_HIGH: 422,
  TAKEOFF_OBJECTS_IMAGE_MISSING: 422, TAKEOFF_OBJECTS_EXAMPLE_GONE: 422, TAKEOFF_OBJECTS_EXAMPLE_UNDRAWN: 422,
  TAKEOFF_OBJECTS_POSTE_UNKNOWN: 422,
};

export function objectReadingError(code: ObjectReadingRefusal) {
  return new ApiError({ status: STATUS[code] ?? 409, code, message: OBJECT_READING_REFUSALS[code] });
}

/** A database error, as its own refusal when it names one. */
export function objectReadingFailure(error: SupabaseErrorLike, message: string) {
  const refusal = objectReadingRefusal(error.message);
  return refusal ? objectReadingError(refusal) : mapSupabaseError(error, message);
}

export type ObjectReadingAccess = AffaireAccess & { service: ReturnType<typeof createServiceRoleClient>; scope: TakeoffPaymentScope };

/**
 * Where every route starts: who asks, whether their company has the feature, then the affaire. Switched off, nothing of
 * the request nor of the affaire is read. The database checks the right to write again.
 */
export async function openObjectReading(projectId: string, mode: "read" | "write"): Promise<ObjectReadingAccess> {
  const { tenantId, userId } = await getAuthenticatedTakeoffContext();
  const service = createServiceRoleClient();
  const { data: active, error } = await service.rpc("takeoff_object_reading_is_active", { p_tenant: tenantId });
  if (error) throw mapSupabaseError(error, "Impossible de savoir si le comptage des objets est ouvert.");
  if (!active) throw objectReadingError("TAKEOFF_OBJECTS_DISABLED");
  const access = await requireAffaireAccess(projectId, "read");
  if (mode === "write" && !mayOperate(access)) throw objectReadingError("TAKEOFF_OBJECTS_FORBIDDEN");
  return { ...access, service, scope: { tenantId, userId, projectId: access.project.id } };
}

/** The plan as an analysis or a hand measure of the affaire recorded it: the latest one, or the one of these very bytes. */
export async function recordedPlan({ context, project }: ObjectReadingAccess, planFileId: string, sha256?: string) {
  const plans = context.supabase.from("takeoff_item_answers").select("job_id, plan_logical_id, plan_content_sha256")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq("plan_file_id", planFileId);
  const { data, error } = await (sha256 ? plans.eq("plan_content_sha256", sha256) : plans).order("published_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de retrouver le plan dans le métré.");
  if (!data) throw objectReadingError("TAKEOFF_OBJECTS_PLAN_UNKNOWN");
  return data;
}
