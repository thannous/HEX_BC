"use server";

import { z } from "zod";
import { ApiError, unprocessableEntity } from "@/lib/http/api-response";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { pageIdentity, riserHeightsRequest, type Page, type RiserHeights } from "@/lib/takeoff/reperage/model";
import { withRiserRuns } from "@/lib/takeoff/reperage/riser-register";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { inspectSheet, verifiedScale, pageUrl, readReperage, writeError } from "@/lib/takeoff/reperage/server";
import { toRegisterPayload } from "@/lib/takeoff/vertical-register";
import { loadTakeoffVerticalRegister } from "@/lib/takeoff/vertical-register-server";
import type { Json } from "@/types/database";

const failureMessage = "Impossible de terminer cette étape. Rechargez le plan de repérage puis réessayez.";

async function runReperageAction<T>(operation: () => Promise<T>) {
  const result = await runSafeTakeoffAction(operation, failureMessage);
  if (!result.ok && (result.error.status === 401 || result.error.code === "VALIDATION_ERROR"))
    return {
      ...result,
      error: {
        ...result.error,
        message:
          result.error.status === 401
            ? "Votre session a expiré. Reconnectez-vous pour retrouver le plan de repérage."
            : "La demande est invalide. Vérifiez les champs du plan de repérage.",
      },
    };
  return result;
}
export async function loadReperage(project: string) {
  return runReperageAction(() => readReperage(z.uuid().parse(project)));
}
export async function reperagePageUrl(project: string, building: string, page: Page) {
  return runReperageAction(() => pageUrl(z.uuid().parse(project), building, pageIdentity.parse(page)));
}
export async function inspectReperageSheet(project: string, building: string, page: Page) {
  return runReperageAction(() => inspectSheet(z.uuid().parse(project), building, pageIdentity.parse(page)));
}
export async function writeReperage(
  project: string,
  building: string,
  kind: "marks" | "calages",
  ops: Json[],
  stack: number,
  register: number,
) {
  return runReperageAction(async () => {
    const ctx = await getAuthenticatedContext();
    const args = {
      p_project_id: z.uuid().parse(project),
      p_ops: ops,
      p_stack_revision: stack,
      p_register_revision: register,
    };
    const op = ops.length === 1 ? ops[0] : null;
    const measured =
      kind === "calages" &&
      op &&
      typeof op === "object" &&
      !Array.isArray(op) &&
      (op.op === "choose_reference" || op.op === "validate_two_marks") &&
      op.seal;
    let result;
    if (measured) {
      const reading = verifiedScale(ctx, project, pageIdentity.parse(op.page), op);
      result = await createServiceRoleClient().rpc("record_takeoff_measured_calage", {
        p_actor_id: ctx.userId,
        p_tenant_id: ctx.tenantId,
        p_project_id: args.p_project_id,
        p_building: building,
        p_op: { ...op, ...reading },
        p_stack_revision: stack,
      });
    } else {
      result =
        kind === "marks"
          ? await ctx.supabase.rpc("apply_takeoff_vertical_marks", args)
          : await ctx.supabase.rpc("apply_takeoff_page_calages", {
              ...args,
              p_building: building,
            });
    }
    const { error } = result;
    if (error) throw writeError(error);
    return readReperage(project, ctx);
  });
}

/** The confirmed verticals: their marks, and the tronçons of the risers with them, all written or none. */
export async function confirmDetectedVerticals(project: string, ops: Json, heights: RiserHeights[] = []) {
  return runReperageAction(async () => {
    const ctx = await getAuthenticatedContext();
    const args = { p_project_id: z.uuid().parse(project), p_ops: ops };
    const risers = riserHeightsRequest.parse(heights);
    let result;
    if (risers.length) {
      // Rebuilt from the rubric as stored: the writer refuses it when that is no longer the one the screen read.
      const { shafts, verticals } = toRegisterPayload(withRiserRuns(await loadTakeoffVerticalRegister({ projectId: project }), risers));
      result = await ctx.supabase.rpc("confirm_takeoff_risers", { ...args, p_shafts: shafts, p_verticals: verticals });
    } else result = await ctx.supabase.rpc("confirm_takeoff_detected_verticals", args);
    const { error } = result;
    if (error?.code === "PGRST202")
      throw new ApiError({
        status: 503,
        code: "SCHEMA_REQUIRED",
        message: "La confirmation des verticales détectées est temporairement indisponible.",
      });
    if (error?.code === "57014") throw unprocessableEntity("Trop de colonnes à la fois : rien n’est écrit. Ajoutez-les en plusieurs fois.");
    if (error?.message === "REPERAGE_ALLOWANCE_EXISTS" || error?.message === "REPERAGE_ROUTE")
      throw unprocessableEntity(
        (error.details ? error.details + " · " : "") +
          "Un tronçon recouvre une partie de l’intervalle ou porte déjà un complément. Vérifiez-le dans la rubrique.",
      );
    if (error) throw writeError(error);
  });
}
