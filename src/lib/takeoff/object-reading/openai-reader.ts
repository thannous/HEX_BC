import "server-only";

import { isApiKeyError, type ApiKeyErrorCode } from "@/lib/ai/access/api-key-errors";
import { openAiApiKeyAccess, type PreparedApiKeyCall } from "@/lib/ai/access/openai-api";
import type { TakeoffApiMandate, TakeoffPaymentScope } from "@/lib/takeoff/payment-mandate-server";
import { tileAnswerSchema } from "./answer";
import { OBJECT_READER, TileRefusal, zoneReduced, type ObjectTileReader } from "./reader";
import { orderedParts } from "./request";

const REFUSALS: Partial<Record<ApiKeyErrorCode, TileRefusal["reason"]>> = {
  AI_KEY_SPEND_LIMIT: "credit", AI_KEY_CEILING: "ceiling",
  // Trying again would not help: the member has something to do in their profile.
  AI_KEY_REFUSED: "key", AI_KEY_MODEL_FORBIDDEN: "key", AI_KEY_MODEL_NOT_OFFERED: "key", AI_KEY_PRICE_UNKNOWN: "key", AI_KEY_MISSING: "key",
  AI_KEY_CHANGED: "key", AI_KEY_PROFILE_PROTECTION: "key", AI_KEY_PROFILE_REQUIRED: "key", AI_KEY_PROFILE_MISMATCH: "key",
  AI_KEY_KEYCHAIN_LOCKED: "key", AI_KEY_KEYCHAIN_UNAVAILABLE: "key", AI_KEY_KEYCHAIN_FAILED: "key",
};

/** What the provider answers, to a count or to a call, for a request it will always refuse. */
const REJECTED = [400, 413, 422];

/** The zones read with the member's own OpenAI key, the one the payment names. */
export function openAiTileReader(scope: TakeoffPaymentScope, mandate: TakeoffApiMandate): ObjectTileReader<PreparedApiKeyCall> {
  const access = openAiApiKeyAccess();
  const refusalOf = (error: unknown) => (isApiKeyError(error)
    ? new TileRefusal(REFUSALS[error.code] ?? (REJECTED.includes(error.providerStatus ?? 0) ? "rejected" : "busy"), error.retryAt) : error);
  return {
    async prepare(parts, kinds, allotmentNanoUsd) {
      const call = await access.prepare(scope, {
        model: mandate.model, reasoningEffort: mandate.reasoningEffort, expectedVersion: mandate.connectionVersion, expectedConnectionId: mandate.connectionId,
        recheckConnection: true, schema: tileAnswerSchema(kinds), parts: orderedParts(parts), allotmentNanoUsd,
        outputCap: OBJECT_READER.outputCap, minOutputTokens: OBJECT_READER.minOutput,
      }).catch((error: unknown) => { throw refusalOf(error); });
      if (zoneReduced(parts, call.inputTokens)) throw new TileRefusal("reduced");
      return { call, boundNanoUsd: call.boundNanoUsd, boundTokens: call.inputTokens + call.maxOutputTokens };
    },
    async execute(call, reserve) {
      try {
        const { rawText: text, costNanoUsd, usage } = await access.execute(scope, call, { timeoutMs: OBJECT_READER.timeoutMs, reserveBeforeSend: reserve });
        return { text, complete: true, costNanoUsd, tokens: usage.total };
      } catch (error) {
        if (!isApiKeyError(error)) throw error;
        // Nothing was paid: the zone may be sent again as if it never was.
        if (error.costNanoUsd === 0) throw refusalOf(error);
        const cut = error.code === "AI_KEY_OUTPUT_LIMIT";
        // Billed without a usable answer, or lost on its way: then it may have been billed.
        return { text: cut || error.costNanoUsd !== null ? "" : null, complete: !cut, costNanoUsd: error.costNanoUsd, tokens: error.usage?.total ?? null };
      }
    },
  };
}
