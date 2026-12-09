"use server";

import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import type { RegisterPayload } from "@/lib/takeoff/vertical-register";
import { loadTakeoffVerticalRegister, saveTakeoffVerticalRegister } from "@/lib/takeoff/vertical-register-server";

/** « Liaisons verticales » of the affaire: the stored rubric with its stack's levels, and the save. */
export async function loadTakeoffVerticalRegisterAction(projectId: string) {
  return runSafeTakeoffAction(() => loadTakeoffVerticalRegister({ projectId }), "Impossible de charger les liaisons verticales.");
}

export async function saveTakeoffVerticalRegisterAction(input: RegisterPayload & {
  projectId: string; expectedRevision: number; expectedStackRevision: number;
}) {
  return runSafeTakeoffAction(() => saveTakeoffVerticalRegister(input), "Impossible d’enregistrer les liaisons verticales.");
}
