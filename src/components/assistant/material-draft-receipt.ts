import { assistantMaterialSubmitSchema, type AssistantMaterialSubmit } from "@/lib/assistant/workflow-contract";
import type { AssistantWorkflowOwner } from "@/lib/assistant/workflow-server";

/**
 * The confirmation of a material draft whose save has not been confirmed, kept in the tab under one key per member,
 * company and affaire. While it exists, its request may have been saved: it is found or sent again under the same
 * identifier, and no new dictation replaces it on screen.
 */
export function materialReceiptKey(owner: AssistantWorkflowOwner, projectId: string) {
  return `assistant-material-draft:${owner.tenantId}:${owner.userId}:${projectId}`;
}

export function rememberedAttempt(key: string, projectId: string): AssistantMaterialSubmit | undefined {
  try {
    const stored = sessionStorage.getItem(key);
    if (!stored) return undefined;
    const attempt = assistantMaterialSubmitSchema.safeParse(JSON.parse(stored)).data;
    return attempt?.projectId === projectId ? attempt : undefined;
  } catch {
    return undefined;
  }
}

export function rememberAttempt(key: string, attempt: AssistantMaterialSubmit) {
  try {
    const stored = JSON.stringify(attempt);
    sessionStorage.setItem(key, stored);
    return sessionStorage.getItem(key) === stored;
  } catch {
    return false;
  }
}

export function forgetAttempt(key: string, attempt: AssistantMaterialSubmit) {
  try {
    if (rememberedAttempt(key, attempt.projectId)?.id === attempt.id) sessionStorage.removeItem(key);
  } catch { /* The same confirmation can still be recovered. */ }
}
