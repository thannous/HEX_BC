import "server-only";

import { headers } from "next/headers";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { assertLocalChatGptHost, isLocalChatGptEnabled } from "@/lib/ai/chatgpt-local-auth";
import { ApiError, notFound } from "@/lib/http/api-error";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { mayOperate } from "@/lib/takeoff/count-marks-server";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import type { TakeoffPaymentScope } from "@/lib/takeoff/payment-mandate-server";
import { SHEET_LOOK_REFUSALS, sheetLookRefusal, type SheetLookRefusal } from "./contracts";
import { sheetLookOpen } from "./offered-server";
import type { LookKind } from "./reader";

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
 * Where every verb starts: who asks, whether their company has this look, then the affaire. Switched off, or on a hosted MergeOne,
 * which has no member's key, nothing of the request nor of the affaire is read. The database checks the right to write again.
 */
async function openToCompany(kind: LookKind) {
  const context = await getAuthenticatedTakeoffContext();
  if (!isLocalChatGptEnabled()) throw notFound("Ressource introuvable.");
  if (!await sheetLookOpen(context.tenantId, kind)) throw sheetLookError("TAKEOFF_LOOKS_DISABLED");
  return context;
}

/** The key is on this machine only, and so is what draws: asked before anything is read. */
export async function assertAskedHere() {
  const asked = await headers();
  try {
    assertLocalChatGptHost(asked.get("host"), asked.get("x-forwarded-proto"));
  } catch {
    throw sheetLookError("TAKEOFF_LOOKS_NOT_LOCAL");
  }
}

/** Whether a screen offers this look: the member's own machine, a company that has it, their right to ask. Throws as its reads do; the routes decide again. */
export async function offersSheetLook(projectId: string, kind: LookKind): Promise<boolean> {
  await assertAskedHere();
  const { tenantId } = await getAuthenticatedTakeoffContext();
  return await sheetLookOpen(tenantId, kind) && mayOperate(await requireAffaireAccess(projectId, "read"));
}

type Mode = "read" | "write";
async function openAffaire({ tenantId, userId }: Pick<TakeoffPaymentScope, "tenantId" | "userId">, projectId: string, mode: Mode): Promise<SheetLookAccess> {
  const access = await requireAffaireAccess(projectId, "read");
  if (mode === "write" && !mayOperate(access)) throw sheetLookError("TAKEOFF_LOOKS_FORBIDDEN");
  return { ...access, service: createServiceRoleClient(), scope: { tenantId, userId, projectId: access.project.id } };
}

/** The cards of an affaire. */
export const openSheetLooks = async (projectId: string, mode: Mode) => openAffaire(await openToCompany("card"), projectId, mode);

export type DrawingCheckAccess = SheetLookAccess & { jobId: string };
/** The checks of a reading, by its takeoff: its affaire decides who sees them and who asks. */
export async function openDrawingChecks(jobId: string, mode: Mode): Promise<DrawingCheckAccess> {
  const context = await openToCompany("check");
  const { data: job, error } = await context.supabase.from("takeoff_jobs").select("id, project_id").eq("id", jobId).eq("tenant_id", context.tenantId).maybeSingle();
  if (error) throw sheetLookFailure(error, "Impossible de lire ce métré.");
  if (!job) throw notFound("Métré introuvable.");
  return { ...await openAffaire(context, job.project_id, mode), jobId: job.id };
}
