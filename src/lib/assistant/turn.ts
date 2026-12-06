import "server-only";

import { isApiKeyError } from "@/lib/ai/access/api-key-errors";

import { ASSISTANT_TURN_TIMEOUT_MS, describeAssistantFailure, type AssistantStreamEvent } from "./conversation";
import type { AssistantDocumentLedger } from "./document-citations";
import { runAssistantLoop, type AssistantTool } from "./loop";
import type { AssistantAccess, createAssistantModel } from "./model";
import type { AssistantTokenUsage } from "./model-turn";
import type { AssistantActivity, AssistantMessage } from "./threads-server";

/** How one answer ended, as it is saved (a conversation of an affaire) or shown (the tab's). */
export type AssistantTurnOutcome = {
  status: AssistantMessage["status"];
  content: string;
  activity: AssistantActivity[];
  errorCode: string | null;
  /** The reason told to the member; none when the member stopped the answer or the key's ceiling did. */
  failure: { code: string; message: string } | null;
  /** The model and effort that wrote it, once a request reached the provider. */
  provenance: { model?: string; reasoningEffort?: AssistantAccess["preferences"]["reasoningEffort"] };
  tokenUsage?: AssistantTokenUsage;
  /** The member stopped it before a word was written or a read made: there is nothing to keep. */
  empty: boolean;
};

/**
 * Writes one answer, emitting its text and reads as they come, and says how it ended: complete, stopped by the member
 * (what was written is kept), cut by the key's ceiling (kept, with its reason) or failed (the reason is told, nothing
 * else is tried). Each request's text has its citations checked against the pages seen by the time that request
 * succeeded: a page read later, or carried by a request that failed, cannot be cited by it.
 */
export async function runAssistantTurn(options: {
  input: unknown[];
  tools: AssistantTool[];
  model: ReturnType<typeof createAssistantModel>;
  access: AssistantAccess;
  documents: AssistantDocumentLedger;
  /** The member's Stop: the browser closed the request. */
  stopped: AbortSignal;
  emit(event: AssistantStreamEvent): void;
}): Promise<AssistantTurnOutcome> {
  const { documents, emit, stopped } = options;
  let checked = "";
  let pending = "";
  let written = "";
  let afterRead = false;
  const activity: AssistantActivity[] = [];
  const started = new Map<string, { name: string; activity: string }>();
  const savedText = () => (checked + documents.resolveCitations(pending)).trim();
  const provenance = () => options.model.dispatched() ? {
    model: options.access.preferences.model, reasoningEffort: options.access.preferences.reasoningEffort,
  } : {};
  try {
    const result = await runAssistantLoop({
      input: options.input, tools: options.tools, callModel: options.model.callModel, documents,
      signal: AbortSignal.any([stopped, AbortSignal.timeout(ASSISTANT_TURN_TIMEOUT_MS)]),
      emit(event) {
        if (event.type === "model_turn_finished") {
          checked += documents.resolveCitations(pending);
          pending = "";
          return;
        }
        if (event.type === "text") {
          // Text written after a read starts a new paragraph, here as in the saved answer.
          const delta = afterRead && written ? "\n\n" + event.delta : event.delta;
          afterRead = false;
          written += delta;
          pending += delta;
          emit({ type: "text", delta });
          return;
        }
        if (event.type === "tool_started") started.set(event.callId, { name: event.name, activity: event.activity });
        if (event.type === "tool_finished") {
          const tool = started.get(event.callId);
          if (tool) activity.push({ ...tool, ok: event.ok });
          afterRead = true;
        }
        emit(event);
      },
    });
    return {
      status: "complete", content: savedText() || documents.resolveCitations(result.text), activity: result.tools,
      errorCode: null, failure: null, provenance: provenance(), tokenUsage: result.usage, empty: false,
    };
  } catch (error) {
    const ceiling = !stopped.aborted && isApiKeyError(error) && error.code === "AI_KEY_CEILING";
    const failure = stopped.aborted || ceiling ? null : describeAssistantFailure(error);
    return {
      status: failure ? "failed" : "interrupted", content: savedText(), activity,
      errorCode: ceiling ? "AI_KEY_CEILING" : failure?.code ?? null, failure, provenance: provenance(),
      empty: !failure && !ceiling && !written.trim() && activity.length === 0,
    };
  }
}
