"use server";

import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { loadTakeoffLevelStack, readTakeoffLevelProposal, saveTakeoffLevelStack } from "@/lib/takeoff/level-stack-server";
import type { LevelStackPayloadLevel } from "@/lib/takeoff/level-stack";

/** « Niveaux du bâtiment » of the cadrage: the stored stack, the reading of the plans, and the save. */
export async function loadTakeoffLevelStackAction(projectId: string) {
  return runSafeTakeoffAction(() => loadTakeoffLevelStack({ projectId }));
}

export async function readTakeoffLevelsAction(projectId: string) {
  return runSafeTakeoffAction(() => readTakeoffLevelProposal({ projectId }), "Impossible de lire les niveaux du dossier.");
}

export async function saveTakeoffLevelStackAction(input: {
  projectId: string; expectedRevision: number; proposalId: string | null; levels: LevelStackPayloadLevel[];
}) {
  return runSafeTakeoffAction(() => saveTakeoffLevelStack(input), "Impossible d’enregistrer les niveaux du bâtiment.");
}
