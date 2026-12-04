"use server";

import { revalidatePath } from "next/cache";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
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
