"use server";

import { headers } from "next/headers";
import { z } from "zod";

import { readAiRequestOptions } from "@/lib/ai/request-settings-server";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { assistantContextAffaire } from "@/lib/assistant/conversation";
import { assertAssistantRequest, isAssistantEnabled } from "@/lib/assistant/model";
import { ASSISTANT_AI_SOURCES, type AssistantAiOptions } from "@/lib/assistant/request-settings";
import { assistantSessionContextSchema } from "@/lib/assistant/session-context";
import { ASSISTANT_THREAD_NOT_FOUND } from "@/lib/assistant/thread-errors";
import {
  deleteAssistantThread, listAssistantThreads, readAssistantThread,
  type AssistantMessage, type AssistantThread,
} from "@/lib/assistant/threads-server";
import { ApiError, conflict } from "@/lib/http/api-response";

/**
 * `gone`: the conversation asked for is not there for this member (deleted in another tab, say), as the server's code
 * says; any other refusal, a missing affaire or the assistant switched off, says what it is and is not `gone`.
 */
type Result<T> = { ok: true; data: T } | { ok: false; message: string; gone?: true };

const id = z.string().uuid();

/** A refusal worded for the member is passed on; anything else gets one fixed sentence. */
async function result<T>(read: () => Promise<T>): Promise<Result<T>> {
  try {
    const requestHeaders = await headers();
    assertAssistantRequest(requestHeaders.get("host"), requestHeaders.get("x-forwarded-proto"));
    return { ok: true, data: await read() };
  } catch (error) {
    if (!(error instanceof ApiError) && !(error instanceof z.ZodError)) {
      console.error("assistant_action_failed", error instanceof Error ? error.name : "unknown");
    }
    if (error instanceof ApiError) return { ok: false, message: error.message, ...(error.code === ASSISTANT_THREAD_NOT_FOUND ? { gone: true as const } : {}) };
    return { ok: false, message: "L’assistant est momentanément indisponible." };
  }
}

/**
 * The conversations of the affaire a page is about, most recent first: the affaire of its own page, of its estimate or
 * of its material requests, read with the member's rights. A page outside any affaire has none (`null`): its
 * conversation stays with the tab.
 */
export async function loadAssistantConversations(context: unknown): Promise<Result<{ projectId: string; threads: AssistantThread[] } | null>> {
  if (!isAssistantEnabled()) return { ok: true, data: null };
  return result(async () => {
    const page = assistantSessionContextSchema.parse(context);
    const projectId = await assistantContextAffaire(await getAuthenticatedContext(), page);
    if (!projectId) return null;
    return { projectId, threads: await listAssistantThreads(projectId) };
  });
}

export async function loadAssistantAiOptions(expected?: { userId: string; tenantId: string }): Promise<Result<AssistantAiOptions>> {
  return result(async () => {
    const { userId, tenantId } = await getAuthenticatedContext();
    if (expected && (expected.userId !== userId || expected.tenantId !== tenantId)) {
      throw conflict("La session active a changé. Actualisez la page.");
    }
    const { defaultSource, options } = await readAiRequestOptions({ userId, tenantId }, { allowedSources: ASSISTANT_AI_SOURCES });
    const sources: AssistantAiOptions["sources"] = {};
    for (const source of ASSISTANT_AI_SOURCES) {
      const option = options[source];
      if (!option) continue;
      sources[source] = option.ok
        ? { available: true, message: option.message, models: option.models, ...(option.connection?.ceilings && { ceilings: option.connection.ceilings }), preferences: option.preferences }
        : { available: false, message: option.message };
    }
    const key = options.personal_api_key;
    return { defaultSource, sources, ...(options.chatgpt_plan?.ok && { planConnectionId: options.chatgpt_plan.planOfferId }), keyConnectionId: key?.ok ? key.connection?.id ?? null : null };
  });
}

export async function loadAssistantThread(threadId: string): Promise<Result<{ thread: AssistantThread; messages: AssistantMessage[] }>> {
  return result(async () => {
    const { thread, messages } = await readAssistantThread(id.parse(threadId));
    return { thread, messages };
  });
}

export async function removeAssistantThread(threadId: string): Promise<Result<null>> {
  return result(async () => {
    await deleteAssistantThread(id.parse(threadId));
    return null;
  });
}
