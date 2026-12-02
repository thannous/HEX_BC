"use server";

import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { prepareDossierItemList } from "@/lib/takeoff/dossier-item-proposal-server";
import { wakeTakeoffLaunchConsumer } from "@/lib/takeoff/launch-request-server";

export async function prepareDossierItemListAction(projectId: string, input: unknown) {
  return runSafeTakeoffAction(async () => {
    const result = await prepareDossierItemList(projectId, input);
    if (result.kind === "recorded") wakeTakeoffLaunchConsumer();
    return result;
  }, "La préparation de la liste des postes n’a pas abouti. Réessayez.");
}
