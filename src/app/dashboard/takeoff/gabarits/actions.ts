"use server";

import { revalidatePath } from "next/cache";
import { itemTemplateReadTool } from "@/lib/assistant/item-template-contract";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { conflict } from "@/lib/http/api-response";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { listItemTemplatesForAgent, readItemTemplateForAgent } from "@/lib/takeoff/item-template-agent-server";
import { deletePersonalItemTemplate, savePersonalItemTemplate } from "@/lib/takeoff/personal-item-template-server";

export async function savePersonalTemplateAction(tenantId: string, target: unknown, definition: unknown, creationIntent: string | null) {
  return runSafeTakeoffAction(async () => {
    await savePersonalItemTemplate(tenantId, target, definition, creationIntent);
    revalidatePath("/dashboard/takeoff/gabarits");
  }, "Impossible d’enregistrer le gabarit personnel.");
}

export async function deletePersonalTemplateAction(tenantId: string, target: unknown) {
  return runSafeTakeoffAction(async () => {
    await deletePersonalItemTemplate(tenantId, target);
    revalidatePath("/dashboard/takeoff/gabarits");
  }, "Impossible de supprimer le gabarit personnel.");
}

/** The member of the page's company, with their own client: a tab left on another company's session reads nothing. */
async function agentMember(tenantId: string) {
  const context = await getAuthenticatedContext();
  if (context.tenantId !== tenantId) throw conflict("La session active a changé. Actualisez la page.");
  return context;
}

/** WebMCP's lister_gabarits (TI-741): the same list as the written assistant's, the takeoff module checked again. */
export async function listItemTemplatesForAgentAction(tenantId: string) {
  return runSafeTakeoffAction(async () => listItemTemplatesForAgent(await agentMember(tenantId)), "Impossible de lire les gabarits.");
}

/** WebMCP's lire_gabarit (TI-741): one page of a template the member may read, by the reference lister_gabarits gives. */
export async function readItemTemplateForAgentAction(tenantId: string, input: unknown) {
  return runSafeTakeoffAction(async () => readItemTemplateForAgent(await agentMember(tenantId), itemTemplateReadTool.input.parse(input)),
    "Impossible de lire ce gabarit.");
}
