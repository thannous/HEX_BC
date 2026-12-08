"use server";

import { revalidatePath } from "next/cache";
import { itemTemplateReadTool } from "@/lib/assistant/item-template-contract";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { conflict } from "@/lib/http/api-response";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { listItemTemplatesForAgent, readItemTemplateForAgent } from "@/lib/takeoff/item-template-agent-server";
import { deletePersonalItemTemplate, deletePersonalItemTemplates, listPersonalItemTemplatesForFinds, saveFindsPersonalItemTemplate, savePersonalItemTemplate } from "@/lib/takeoff/personal-item-template-server";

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

/** Deletes the selected templates; the list is reloaded even when the run stops midway, so it shows what remains. */
export async function deletePersonalTemplatesAction(tenantId: string, targets: unknown) {
  return runSafeTakeoffAction(async () => {
    try {
      return await deletePersonalItemTemplates(tenantId, targets);
    } finally {
      revalidatePath("/dashboard/takeoff/gabarits");
    }
  }, "Impossible de supprimer les gabarits personnels.");
}

export async function listPersonalTemplatesForFindsAction(viewerKey: string) {
  return runSafeTakeoffAction(() => listPersonalItemTemplatesForFinds(viewerKey), "Impossible de charger vos gabarits personnels.");
}

export async function saveFindsPersonalTemplateAction(viewerKey: string, request: unknown) {
  return runSafeTakeoffAction(async () => {
    const saved = await saveFindsPersonalItemTemplate(viewerKey, request);
    revalidatePath("/dashboard/takeoff/gabarits");
    return saved;
  }, "Impossible d’enregistrer le gabarit personnel.");
}

/** A tab reads templates only while its member and company still match the active session. */
async function agentMember(tenantId: string, userId: string) {
  const context = await getAuthenticatedContext();
  if (context.tenantId !== tenantId || context.userId !== userId) throw conflict("La session active a changé. Actualisez la page.");
  return context;
}

/** WebMCP's lister_gabarits (TI-741): the same list as the written assistant's, the takeoff module checked again. */
export async function listItemTemplatesForAgentAction(tenantId: string, userId: string) {
  return runSafeTakeoffAction(async () => listItemTemplatesForAgent(await agentMember(tenantId, userId)), "Impossible de lire les gabarits.");
}

/** WebMCP's lire_gabarit (TI-741): one page of a template the member may read, by the reference lister_gabarits gives. */
export async function readItemTemplateForAgentAction(tenantId: string, userId: string, input: unknown) {
  return runSafeTakeoffAction(async () => readItemTemplateForAgent(await agentMember(tenantId, userId), itemTemplateReadTool.input.parse(input)),
    "Impossible de lire ce gabarit.");
}
