import "server-only";

import type { ApiKeyCallUsage } from "@/lib/ai/access/api-key-errors";
import { costOfOpenAiUsage, OPENAI_PRICE_TABLE, openAiQualifiedModel } from "@/lib/ai/access/openai-pricing";

import type { CallAssistantModel } from "./loop";
import type { AssistantAccess } from "./model";
import { ASSISTANT_KEY_CEILING } from "./request-settings";

type Call = {
  durationMs: number;
  dispatched: boolean;
  toolsEnabled: boolean;
  returnedTools: number;
  usage: ApiKeyCallUsage | null;
  estimatedNanoUsd: number | null;
  remainingBoundNanoUsd: number | null;
};

/** One anonymous record per local message. Never pass an owner, prompt, identifier, error, tool arguments or a provider payload to the logger. */
export function createMessageUsage(
  { source, preferences, ceilingNanoUsd = ASSISTANT_KEY_CEILING }: Pick<AssistantAccess, "source" | "preferences" | "ceilingNanoUsd">,
  sizes: { rulesBytes: number; toolsBytes: number; offeredTools: number },
) {
  const id = crypto.randomUUID();
  const calls: Call[] = [];
  const started = Date.now();
  const paid = source === "personal_api_key";
  const model = openAiQualifiedModel(preferences.model) ? preferences.model : null;
  let current: Call | null = null;

  // Timing includes the API's input count. A refusal before generation is an attempt, not a billed generation.
  function measure(generate: CallAssistantModel): CallAssistantModel {
    return async (request, onDelta, signal) => {
      const start = Date.now();
      const entry: Call = { durationMs: 0, dispatched: false, toolsEnabled: request.toolsAllowed,
        returnedTools: 0, usage: null, estimatedNanoUsd: null, remainingBoundNanoUsd: null };
      calls.push(entry);
      current = entry;
      try {
        const response = await generate(request, onDelta, signal);
        entry.returnedTools = response.toolCalls.length;
        const meter = response.meter;
        if (meter) {
          entry.usage = meter.usage;
          // For a plan this is strictly an API equivalent. For a key require a verified standard-tier reply.
          if (model && (!paid || meter.verifiedTier)) {
            entry.estimatedNanoUsd = costOfOpenAiUsage(model, meter.usage, OPENAI_PRICE_TABLE.serviceTier);
          }
        }
        return response;
      } finally {
        entry.durationMs = Math.max(0, Date.now() - start);
        current = null;
      }
    };
  }
  return {
    measure,
    dispatch() { if (current) current.dispatched = true; },
    report(remaining: number) {
      if (current && paid) current.remainingBoundNanoUsd = remaining;
    },
    summary() {
      const sent = calls.filter(call => call.dispatched);
      const known = sent.every(call => call.estimatedNanoUsd !== null);
      return {
        id, source, model, reasoningEffort: preferences.reasoningEffort,
        durationMs: Math.max(0, Date.now() - started), ...sizes, generations: sent.length, calls,
        priceTable: OPENAI_PRICE_TABLE.id, estimateKind: paid ? "api" : "api_equivalent",
        estimatedNanoUsd: known ? sent.reduce((sum, call) => sum + (call.estimatedNanoUsd ?? 0), 0) : null,
        ceilingNanoUsd: paid ? ceilingNanoUsd : null,
        remainingBoundNanoUsd: paid ? (sent.length ? sent.at(-1)!.remainingBoundNanoUsd : ceilingNanoUsd) : null,
      };
    },
  };
}
