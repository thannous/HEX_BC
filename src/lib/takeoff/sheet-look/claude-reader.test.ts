import { afterEach, expect, it, vi } from "vitest";

import { API_KEY_ERROR_CODES, ApiKeyError } from "@/lib/ai/access/api-key-errors";
import { claudeLookReader, lookFailureOf } from "./claude-reader";

// Why a look failed, as the member will read it and as it is billed: a wrong reason sends them to the wrong place, and a cost
// called 0 when nobody knows it hides a bill.

const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/access/claude-api", () => ({ claudeKeyAccess: () => ({ send }) }));
afterEach(() => send.mockReset());

it("gives each error of the key its reason", () => {
  const { FAILED: others, ...reasons } = Object.groupBy(API_KEY_ERROR_CODES, (code) => lookFailureOf(new ApiKeyError(code, { costNanoUsd: 0 })).failure);
  expect(reasons).toEqual({
    KEY: ["AI_KEY_REFUSED", "AI_KEY_MODEL_FORBIDDEN", "AI_KEY_MISSING", "AI_KEY_KEYCHAIN_LOCKED", "AI_KEY_KEYCHAIN_UNAVAILABLE", "AI_KEY_KEYCHAIN_FAILED",
      "AI_KEY_PROFILE_PROTECTION", "AI_KEY_PROFILE_MISMATCH", "AI_KEY_CHANGED", "AI_KEY_WORKSPACE"],
    CREDIT: ["AI_KEY_SPEND_LIMIT"], BUSY: ["AI_KEY_RATE_LIMITED", "AI_KEY_UNREACHABLE"], LOST: ["AI_KEY_RESPONSE_LOST"],
    REJECTED: ["AI_KEY_REQUEST_REJECTED"], RETENTION: ["AI_KEY_RETENTION"],
  });
  expect(others).toEqual(expect.arrayContaining(["AI_KEY_PROVIDER_FAILED", "AI_KEY_UNEXPECTED"]));
});

it("keeps what the key knows of the cost, and knows nothing of another error's", () => {
  expect(lookFailureOf(new ApiKeyError("AI_KEY_RESPONSE_LOST", { costNanoUsd: null }))).toEqual({ failure: "LOST", costNanoUsd: null });
  expect(lookFailureOf(new ApiKeyError("AI_KEY_REFUSED", { costNanoUsd: 0 }))).toEqual({ failure: "KEY", costNanoUsd: 0 });
  expect(lookFailureOf(new TypeError("fetch failed"))).toEqual({ failure: "FAILED", costNanoUsd: null });
});

it("sends with the payer's own key, and asks last", async () => {
  const owner = { userId: "11111111-1111-4111-8111-111111111111", tenantId: "22222222-2222-4222-8222-222222222222" }, connection = { id: "k", version: 3 };
  const request = { effort: "medium", system: "", parts: [], schema: {}, maxTokens: 1 } as const, beforeSend = async () => undefined;
  send.mockResolvedValue("reply");
  await expect(claudeLookReader(owner, connection).send({ ...request, parts: [] }, beforeSend)).resolves.toBe("reply");
  expect(send).toHaveBeenCalledExactlyOnceWith(owner, connection, request, { beforeSend });
});
