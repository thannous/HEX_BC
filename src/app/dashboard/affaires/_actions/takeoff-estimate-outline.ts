"use server";

import { z } from "zod";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import type { TakeoffAnalysisTarget } from "@/lib/takeoff/analysis-settings-contract";
import { readEstimateOutline } from "@/lib/takeoff/estimate-outline-server";
import { editOutlinePlan, outlinePlanSheet } from "@/lib/takeoff/estimate-outline-plans-server";
import { outlineCommand, planChange, type OutlineEditCommand } from "@/lib/takeoff/estimate-outline-draft";

const address = z.object({ kind: z.enum(["request", "job"]), id: z.uuid() });

/** Same viewer and plan access as the outline. Keep unpublished quantities out of the global poll. */
export async function readInterruptedControlsAction(projectId: string, target: TakeoffAnalysisTarget, viewerKey: string) {
  return runSafeTakeoffAction(async () => {
    const outline = await readEstimateOutline(z.uuid().parse(projectId), address.parse(target),
      z.string().min(1).max(128).parse(viewerKey));
    return outline.controls ?? [];
  }, "Précisions du contrôle momentanément indisponibles.");
}

export async function readEstimateOutlineAction(projectId: string, target: TakeoffAnalysisTarget, viewerKey: string) {
  return runSafeTakeoffAction(() => readEstimateOutline(z.uuid().parse(projectId),
    address.parse(target), z.string().min(1).max(128).parse(viewerKey)),
  "Lecture de la structure momentanément indisponible.");
}

export async function editEstimateOutlineAction(projectId: string, target: TakeoffAnalysisTarget, viewerKey: string,
  expected: number, command: OutlineEditCommand) {
  return runSafeTakeoffAction(() => readEstimateOutline(z.uuid().parse(projectId), address.parse(target),
    z.string().min(1).max(128).parse(viewerKey), {
      editPlan: editOutlinePlan,
      expected: z.int().nonnegative().parse(expected), command: z.union([outlineCommand, planChange]).parse(command),
    }), "Classement non enregistré. Vérifiez le nom et réessayez.");
}

export async function outlinePlansAction(projectId: string, viewerKey: string) {
  return runSafeTakeoffAction(async () => {
    const { sheet, dispatch } = await outlinePlanSheet(z.uuid().parse(projectId), z.string().max(128).parse(viewerKey));
    return { sheet, dispatch };
  }, "Impossible de charger les plans du dossier.");
}
