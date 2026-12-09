"use server";

import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { countTakeoffVerticals, loadPosteVerticalRegister, writePosteVerticalPart } from "@/lib/takeoff/vertical-register-poste-server";

const READ_FAILED = "Impossible de lire les liaisons verticales de l’affaire.";

/** « Liaisons verticales » on a poste: whether the rubric holds a vertical, and the rubric with the poste's qualifiers. */
export async function countTakeoffVerticalsAction(projectId: string) {
  return runSafeTakeoffAction(() => countTakeoffVerticals({ projectId }), READ_FAILED);
}

export async function loadPosteVerticalRegisterAction(projectId: string, itemId: string) {
  return runSafeTakeoffAction(() => loadPosteVerticalRegister({ projectId, itemId }), READ_FAILED);
}

/** Sets, changes or withdraws the poste's vertical part (lot 2c): the server computes its figure again from the rubric. */
export async function writePosteVerticalPartAction(command: unknown) {
  return runSafeTakeoffAction(() => writePosteVerticalPart(command), "Impossible d’enregistrer les liaisons verticales du poste.");
}
