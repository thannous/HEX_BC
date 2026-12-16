import "server-only";
import { aiCeiling } from "@/lib/ai/request-ceilings";

import { z } from "zod";

import { isApiKeyError } from "@/lib/ai/access/api-key-errors";
import { chatGptReasoningEffortSchema } from "@/lib/ai/chatgpt-model-preferences";
import { readChatGptStore } from "@/lib/ai/chatgpt-local-store";
import type { ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import { resolveAiRequest } from "@/lib/ai/request-settings-server";
import { StructuredAiError } from "@/lib/ai/structured-ai-diagnostic";
import type { AffaireAccess } from "@/lib/affaires/access-server";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import type { AssistantEvent } from "@/lib/assistant/loop";
import { readAssistantPlanToken, type AssistantAccess } from "@/lib/assistant/model";
import type { AssistantWorkflowEvent } from "@/lib/assistant/page-tools";
import type { AssistantScreen } from "@/lib/assistant/prompt";
import { ASSISTANT_AI_SOURCES } from "@/lib/assistant/request-settings";
import type { AssistantSessionContext, AssistantSourceLink } from "@/lib/assistant/session-context";
import { assistantThreadNotFound } from "@/lib/assistant/thread-errors";
import { assistantThreadTitle } from "@/lib/assistant/thread-title";
import {
  appendAssistantMessage, createAssistantThread, deleteAssistantThread, readAssistantThread, requireAssistantProject,
  type AssistantMessage, type AssistantThread,
} from "@/lib/assistant/threads-server";
import type { AssistantTurnOutcome } from "@/lib/assistant/turn";
import { badRequest, conflict } from "@/lib/http/api-response";

import { resolveAssistantEstimateProjectId } from "./estimate-reading-server";

export const assistantTurnSettingsSchema = z.object({
  source: z.enum(ASSISTANT_AI_SOURCES),
  model: z.string().min(1).max(120),
  effort: chatGptReasoningEffortSchema.nullable(),
  connectionId: z.string().uuid().optional(),
}).strict();

/** What the browser receives while an answer is written, then once it is saved. */
export type AssistantStreamEvent =
  /** The question as saved, with the conversation it opened when it was the first one of an affaire's conversation. */
  | { type: "started"; question: AssistantMessage; thread?: AssistantThread }
  | AssistantEvent
  /** A preview the answer opened on the screen (CCTP review, material draft). Neither saved nor sent back to the model. */
  | AssistantWorkflowEvent
  | { type: "done"; message: AssistantMessage | null; error: { code: string; message: string } | null;
      command?: import("./business-command").BusinessCommand;
      sources?: AssistantSourceLink[]; projectId?: string; workbookExclusion?: string };

export const ASSISTANT_TURN_TIMEOUT_MS = 180_000;
const HISTORY_MESSAGES = 24;
const HISTORY_CHARACTERS = 48_000;

export async function resolveAssistantAccess(
  owner: ChatGptOwner, settings: z.infer<typeof assistantTurnSettingsSchema> | undefined,
  sourcePolicy?: "profile",
): Promise<AssistantAccess> {
  if (settings?.source === "personal_api_key" && !settings.connectionId) {
    throw conflict("Rechargez l’assistant pour vérifier la clé API et le plafond avant l’envoi.", undefined, "ASSISTANT_AI_CONNECTION_CHANGED");
  }
  // Pin the plan grant before resolving its model catalogue, so an account changed
  // during validation cannot sign the message with a different subscription.
  const planStore = settings?.source === "personal_api_key" ? null : await readChatGptStore(owner).catch(() => null);
  const plan = planStore?.profiles.find((profile) => profile.id === planStore.selectedId);
  const planGrant = plan?.authorizationId ? { profileId: plan.id, authorizationId: plan.authorizationId } : null;
  const resolved = await resolveAiRequest(planGrant ? { ...owner, connection: planGrant } : owner,
    { allowedSources: ASSISTANT_AI_SOURCES, sourcePolicy }, {
      source: settings?.source, model: settings?.model, effort: settings?.effort,
      expectedConnectionId: settings?.connectionId,
    });
  if (!resolved.ok) {
    throw conflict(resolved.message, undefined, resolved.noticeCode ?? `ASSISTANT_AI_${resolved.reason.toUpperCase()}`);
  }
  if (resolved.source === "personal_api_key") {
    if (!settings?.connectionId || !resolved.connection) {
      throw conflict("Rechargez l’assistant pour vérifier la clé API et le plafond avant l’envoi.", undefined, "ASSISTANT_AI_CONNECTION_CHANGED");
    }
    return { source: resolved.source, preferences: resolved.preferences,
      ceilingNanoUsd: aiCeiling("assistantMessage", resolved.connection),
      connectionId: resolved.connection.id, connectionVersion: resolved.connection.version };
  } else {
    if (!planGrant) throw conflict("Connectez votre compte ChatGPT dans Mon profil.", undefined, "AI_AUTH_REQUIRED");
    await readAssistantPlanToken({ ...owner, connection: planGrant }).catch((error: unknown) => {
      if (error instanceof StructuredAiError) throw conflict(error.message, undefined, error.code);
      throw error;
    });
    return { source: resolved.source, preferences: resolved.preferences, connection: planGrant };
  }
}

/** What a question names of its affaire's conversation: the conversation (`null`: a new one) and the question it retries. */
export const assistantConversationRequestSchema = z.strictObject({
  projectId: z.uuid(),
  threadId: z.uuid().nullable(),
  /** Answer this saved question again instead of asking a new one. It must still be the conversation's last question. */
  retryOf: z.uuid().optional(),
});
export type AssistantConversationRequest = z.infer<typeof assistantConversationRequestSchema>;

/** A conversation of an affaire, as the server read it for one question: never as the browser says it is. */
export type AssistantSavedConversation = {
  /** The member as the affaire's access read them: the conversation is saved with this client. */
  context: AffaireAccess["context"];
  projectId: string;
  /** None until its first question is saved. */
  thread: AssistantThread | null;
  /** The earlier messages in conversation order; for a retry, those before the question retried. */
  history: AssistantMessage[];
  /** The saved question asked again, if this is a retry. */
  retried: AssistantMessage | null;
};

/**
 * The affaire a question's context is about: the affaire of its page, of its estimate (read through the version with the
 * member's rights) or of its material requests; `null` for MergeOne's help, which belongs to no affaire; `undefined` for
 * a page outside any affaire.
 */
export async function assistantContextAffaire(member: AuthenticatedTenantContext, context: AssistantSessionContext) {
  if (context.kind === "help") return null;
  if (context.kind === "project" || context.kind === "materials") return context.projectId;
  if (context.kind === "estimate") return resolveAssistantEstimateProjectId(member, context.versionId);
  return undefined;
}

/**
 * Opens the conversation of an affaire a question names, before anything is saved or streamed. It must be the member's
 * own (`readAssistantThread` reads it with the member's client, filtered on their id and company, then reads its affaire
 * with their rights); a new one is opened on an affaire the member may read. The question's context must be about that
 * affaire, or be MergeOne's help. The history is the saved one: the browser's is never read. A retry must still name the
 * conversation's last question: if another one was asked since (a second tab), it would answer a question the member is
 * not looking at.
 */
export async function openAssistantConversation(
  member: AuthenticatedTenantContext, context: AssistantSessionContext, request: AssistantConversationRequest,
): Promise<AssistantSavedConversation> {
  if (request.retryOf && !request.threadId) throw badRequest("Relancez la question depuis sa conversation.");
  const read = request.threadId ? await readAssistantThread(request.threadId) : null;
  const access = read ?? await requireAssistantProject(request.projectId);
  if (access.context.userId !== member.userId || access.context.tenantId !== member.tenantId || access.project.id !== request.projectId) {
    throw assistantThreadNotFound();
  }
  const affaire = await assistantContextAffaire(member, context);
  if (affaire === undefined) throw badRequest("Cette page n’appartient à aucune affaire : sa question ne s’enregistre pas avec une affaire.");
  if (affaire !== null && affaire !== request.projectId) {
    throw conflict("Cette conversation appartient à une autre affaire. Rouvrez l’assistant sur cette page.", undefined, "ASSISTANT_CONVERSATION_CHANGED");
  }
  const messages = read?.messages ?? [];
  const opened = { context: access.context, projectId: access.project.id, thread: read?.thread ?? null };
  if (!request.retryOf) return { ...opened, history: messages, retried: null };
  const index = messages.findLastIndex((message) => message.role === "user");
  if (messages[index]?.id !== request.retryOf) {
    throw conflict("Cette conversation a changé ailleurs. Elle a été rechargée : relancez depuis sa dernière question.",
      undefined, "ASSISTANT_RETRY_STALE");
  }
  return { ...opened, history: messages.slice(0, index), retried: messages[index]! };
}

/**
 * Saves a new question at once, so that it survives a failed answer, opening its conversation if it is the first one
 * (named after it). A retried question is already saved. Nothing is written once the member has stopped (`stopped`,
 * checked before each write): the browser takes the question back. A conversation opened for a question that could not
 * be saved is deleted again, so that no empty conversation named after it stays in the list; that undo is a best effort
 * without a transaction, and the question's own error is the one reported.
 */
export async function saveAssistantQuestion(
  conversation: AssistantSavedConversation, content: string, screen: AssistantScreen | null, stopped?: AbortSignal,
) {
  if (conversation.retried && conversation.thread) return { thread: conversation.thread, question: conversation.retried, opened: false };
  stopped?.throwIfAborted();
  const opened = conversation.thread ? null : await createAssistantThread(conversation.projectId, assistantThreadTitle(content));
  const thread = conversation.thread ?? opened!;
  try {
    stopped?.throwIfAborted();
    const question = await appendAssistantMessage(conversation.context, { threadId: thread.id, role: "user", content, screen });
    return { thread, question, opened: opened !== null };
  } catch (error) {
    if (opened) await deleteAssistantThread(opened.id).catch(() => undefined);
    throw error;
  }
}

/**
 * Saves the answer however it ended, linked to the question it answers, with the model that wrote it and what it cost.
 * An answer stopped before a word or a read leaves nothing to keep. An answer that cannot be saved stays on screen.
 */
export async function saveAssistantAnswer(
  conversation: AssistantSavedConversation, threadId: string, questionId: string, outcome: AssistantTurnOutcome,
): Promise<{ message: AssistantMessage | null; error: AssistantTurnOutcome["failure"] }> {
  if (outcome.empty) return { message: null, error: null };
  try {
    const message = await appendAssistantMessage(conversation.context, {
      threadId, role: "assistant", replyTo: questionId, status: outcome.status, content: outcome.content, activity: outcome.activity,
      ...outcome.provenance, tokenUsage: outcome.tokenUsage, errorCode: outcome.errorCode,
    });
    return { message, error: outcome.failure };
  } catch {
    return { message: null, error: outcome.failure
      ?? { code: "AI_NOT_SAVED", message: "La réponse n’a pas pu être enregistrée. Elle reste affichée jusqu’au rechargement." } };
  }
}

/** Earlier exchanges, most recent last, within what one request can carry. Tool results are not replayed: the model reads again. */
export function assistantHistoryInput(history: AssistantMessage[]) {
  const kept: Array<{ role: "user" | "assistant"; content: string }> = [];
  let characters = 0;
  for (const message of history.slice(-HISTORY_MESSAGES).reverse()) {
    if (!message.content.trim() || message.status === "failed") continue;
    characters += message.content.length;
    if (characters > HISTORY_CHARACTERS) break;
    kept.unshift({ role: message.role, content: message.content });
  }
  return kept;
}

export function describeAssistantFailure(error: unknown) {
  if (isApiKeyError(error)) {
    console.error("assistant_reply_failed", error.code, error.providerStatus ?? "no-status");
    const message = error.code === "AI_KEY_COUNT_UNAVAILABLE"
      ? "OpenAI n’a pas pu compter les jetons de l’appel suivant. L’assistant a arrêté la réponse pour respecter le plafond."
      : error.code === "AI_KEY_COST_UNKNOWN"
        ? "OpenAI a annoncé une consommation qui ne correspond pas au calcul avant l’envoi. L’assistant a arrêté la réponse."
        : error.message;
    return { code: error.code, message };
  }
  if (error instanceof StructuredAiError) {
    // Which refusal, and the provider's status: the first thing needed when a real request is rejected.
    console.error("assistant_reply_failed", error.code, error.providerStatus ?? "no-status");
    return {
      code: error.code,
      // The shared message of a rejected request speaks of documents: here it is the assistant's request.
      message: error.code === "AI_REQUEST_REJECTED"
        ? "ChatGPT a refusé la demande de l’assistant. Vérifiez le modèle choisi, puis réessayez."
        : error.message,
    };
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return { code: "AI_TIMEOUT", message: "La réponse a dépassé le délai autorisé. Réessayez avec une question plus ciblée." };
  }
  // The cause stays in the server log by its name only: no provider or database payload.
  console.error("assistant_reply_failed", error instanceof Error ? error.name : "unknown");
  return { code: "AI_FAILED", message: "L’assistant n’a pas pu répondre. Réessayez." };
}
