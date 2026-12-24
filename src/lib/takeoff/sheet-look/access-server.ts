import "server-only";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { isLocalChatGptEnabled } from "@/lib/ai/chatgpt-local-auth";
import { ApiError, notFound } from "@/lib/http/api-error";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { mayOperate } from "@/lib/takeoff/count-marks-server";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import type { TakeoffPaymentScope } from "@/lib/takeoff/payment-mandate-server";
import { SHEET_LOOK_REFUSALS, sheetLookRefusal, type SheetLookRefusal } from "./contracts";
import { sheetCardOpen } from "./offered-server";

/** 409 for the others: the plan, the price or the look is not in the state the person saw. */
const STATUS: Partial<Record<SheetLookRefusal, 403 | 404 | 422>> = {
  TAKEOFF_LOOKS_DISABLED: 404, TAKEOFF_LOOKS_PLAN_UNKNOWN: 404,
  TAKEOFF_LOOKS_FORBIDDEN: 403,
  TAKEOFF_LOOKS_INVALID: 422, TAKEOFF_LOOKS_NOTHING: 422, TAKEOFF_LOOKS_SCANNED: 422, TAKEOFF_LOOKS_LEFT_OUT: 422,
  TAKEOFF_LOOKS_MASKED: 422, TAKEOFF_LOOKS_OVER_COMPANY_MAXIMUM: 422, TAKEOFF_LOOKS_KEY_REQUIRED: 422,
};

export function sheetLookError(code: SheetLookRefusal, message: string = SHEET_LOOK_REFUSALS[code]) {
  return new ApiError({ status: STATUS[code] ?? 409, code, message });
}

/**
 * A database error, as its own refusal when it names one. Otherwise the sentence and the code only, here and in the log: the
 * details of an error on this table may quote a row, with the token of the process that asks.
 */
export function sheetLookFailure(error: { code?: string; message: string }, message: string) {
  const refusal = sheetLookRefusal(error.message);
  if (refusal) return sheetLookError(refusal);
  console.error("takeoff.sheet_look.database_failed", { code: error.code || null });
  return new ApiError({ status: 500, code: "INTERNAL_ERROR", message });
}

export type SheetLookAccess = AffaireAccess & { service: ReturnType<typeof createServiceRoleClient>; scope: TakeoffPaymentScope };

/**
 * Where every verb starts: who asks, whether their company has the card, then the affaire. Switched off, or on a hosted MergeOne,
 * which has no member's key, nothing of the request nor of the affaire is read. The database checks the right to write again.
 */
export async function openSheetLooks(projectId: string, mode: "read" | "write"): Promise<SheetLookAccess> {
  const { tenantId, userId } = await getAuthenticatedTakeoffContext();
  if (!isLocalChatGptEnabled()) throw notFound("Ressource introuvable.");
  if (!await sheetCardOpen(tenantId)) throw sheetLookError("TAKEOFF_LOOKS_DISABLED");
  const access = await requireAffaireAccess(projectId, "read");
  if (mode === "write" && !mayOperate(access)) throw sheetLookError("TAKEOFF_LOOKS_FORBIDDEN");
  return { ...access, service: createServiceRoleClient(), scope: { tenantId, userId, projectId: access.project.id } };
}
