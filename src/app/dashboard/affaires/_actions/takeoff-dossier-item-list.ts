"use server";

import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { prepareDossierItemList } from "@/lib/takeoff/dossier-item-proposal-server";
import { wakeTakeoffLaunchConsumer } from "@/lib/takeoff/launch-request-server";
import { loadPreparationItemList, preparationItemListPlansSchema } from "@/lib/takeoff/preparation-item-list-server";

export async function prepareDossierItemListAction(projectId: string, input: unknown) {
  return runSafeTakeoffAction(async () => {
    const result = await prepareDossierItemList(projectId, input);
    if (result.kind === "recorded") wakeTakeoffLaunchConsumer();
    return result;
  }, "La préparation de la liste des postes n’a pas abouti. Réessayez.");
}

/**
 * The item list as the preparation's « Postes à mesurer » shows it, for the plans the launch would read; null when no
 * launch from the preparation reads a list (the measuring order is not active).
 */
export async function readPreparationItemListAction(projectId: string, plans: unknown) {
  return runSafeTakeoffAction(() => loadPreparationItemList(projectId, preparationItemListPlansSchema.parse(plans)), "La liste des postes n’a pas pu être lue.");
}
