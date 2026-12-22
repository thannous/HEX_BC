"use server";

import { cookies, headers } from "next/headers";
import { z } from "zod";

import {
  assertLocalChatGptHost, beginLocalChatGptSignIn, CHATGPT_COOKIE,
  disconnectLocalChatGpt, getLocalChatGptState, isLocalChatGptEnabled, selectLocalChatGptProfile,
} from "@/lib/ai/chatgpt-local-auth";
import { callLocalChatGptStructured, listLocalChatGptModels, selectLocalChatGptPreferences } from "@/lib/ai/chatgpt-local-inference";
import { chatGptPreferencesSchema, type ChatGptPreferences } from "@/lib/ai/chatgpt-model-preferences";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import type { ActionRefusal } from "@/lib/http/action-refusal";
import { readPhotoAnalysisModelOptions } from "@/lib/material-requests/document-analysis-server";

async function context() {
  const requestHeaders = await headers();
  const origin = assertLocalChatGptHost(requestHeaders.get("host"), requestHeaders.get("x-forwarded-proto"));
  const authenticated = await getAuthenticatedContext();
  return { origin, owner: { userId: authenticated.userId, tenantId: authenticated.tenantId } };
}

/**
 * This connection only exists on the member's own Mac, and its modules write their errors for that member: the reason
 * is answered, since React hides the text of an error an action throws. A fault of the system or of the code (a file,
 * the network, an unreadable value) is still thrown.
 */
async function answered<T>(run: () => Promise<T>): Promise<T | ActionRefusal> {
  try {
    return await run();
  } catch (cause) {
    const written = cause instanceof Error && !("digest" in cause) && !("errno" in cause)
      && !["TypeError", "SyntaxError", "ZodError", "AbortError", "TimeoutError"].includes(cause.name);
    if (written) return { ok: false, message: cause.message };
    throw cause;
  }
}

export async function loadChatGptConnection() {
  if (!isLocalChatGptEnabled()) return null;
  const { owner } = await context();
  return getLocalChatGptState(owner);
}

export async function connectChatGpt(profileId?: string) {
  return answered(async () => {
    const { origin, owner } = await context();
    const result = await beginLocalChatGptSignIn(owner, origin, profileId);
    (await cookies()).set(CHATGPT_COOKIE, result.state, {
      httpOnly: true, sameSite: "lax", secure: origin.startsWith("https:"), path: "/auth/chatgpt/callback", maxAge: 600,
    });
    return { url: result.url };
  });
}

export async function chooseChatGptAccount(profileId: string) {
  return answered(async () => {
    const { owner } = await context();
    await selectLocalChatGptProfile(owner, z.uuid().parse(profileId));
  });
}

export async function loadChatGptModels() {
  return answered(async () => {
    const { owner } = await context();
    return listLocalChatGptModels(owner);
  });
}

export async function loadPhotoAnalysisModelOptions() {
  const { owner } = await context();
  return readPhotoAnalysisModelOptions(owner);
}

export async function chooseChatGptPreferences(input: ChatGptPreferences) {
  const { owner } = await context();
  return selectLocalChatGptPreferences(owner, chatGptPreferencesSchema.parse(input));
}

export async function disconnectChatGpt() {
  return answered(async () => {
    const { owner } = await context();
    return disconnectLocalChatGpt(owner);
  });
}

export async function testChatGptConnection() {
  return answered(async () => {
    const { owner } = await context();
    const result = await callLocalChatGptStructured(owner, {
      prompt: 'Retourne exactement {"connection":"ok"}.',
      schema: z.object({ connection: z.literal("ok") }),
    });
    return { success: result.data.connection === "ok", model: result.model, reasoningEffort: result.reasoningEffort };
  });
}
