"use server";

import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { countTakeoffVerticals, loadPosteVerticalRegister } from "@/lib/takeoff/vertical-register-poste-server";

const READ_FAILED = "Impossible de lire les liaisons verticales de l’affaire.";

/** « Liaisons verticales » on a poste: whether the rubric holds a vertical, and the rubric with the poste's qualifiers. */
export async function countTakeoffVerticalsAction(projectId: string) {
  return runSafeTakeoffAction(() => countTakeoffVerticals({ projectId }), READ_FAILED);
}

export async function loadPosteVerticalRegisterAction(projectId: string, itemId: string) {
  return runSafeTakeoffAction(() => loadPosteVerticalRegister({ projectId, itemId }), READ_FAILED);
}
