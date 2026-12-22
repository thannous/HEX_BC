import { beforeEach, expect, it, vi } from "vitest";

import { StructuredAiError } from "@/lib/ai/structured-ai-diagnostic";

const { listLocalChatGptModels, callLocalChatGptStructured } = vi.hoisted(() => ({
  listLocalChatGptModels: vi.fn(), callLocalChatGptStructured: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3001" }), cookies: vi.fn() }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: async () => ({ userId: "user", tenantId: "tenant" }) }));
vi.mock("@/lib/ai/chatgpt-local-auth", () => ({ assertLocalChatGptHost: () => "http://localhost:3001" }));
vi.mock("@/lib/ai/chatgpt-local-inference", () => ({ listLocalChatGptModels, callLocalChatGptStructured }));
vi.mock("@/lib/material-requests/document-analysis-server", () => ({ readPhotoAnalysisModelOptions: vi.fn() }));

import { loadChatGptModels, testChatGptConnection } from "./chatgpt";

beforeEach(() => vi.clearAllMocks());

it("answers the reason of a refusal, which React hides when an action throws it", async () => {
  callLocalChatGptStructured.mockRejectedValue(new StructuredAiError("AI_RATE_LIMIT", "ChatGPT limite les demandes.", 429));
  await expect(testChatGptConnection()).resolves.toEqual({ ok: false, message: "ChatGPT limite les demandes." });
  listLocalChatGptModels.mockRejectedValue(new Error("Connectez d’abord votre compte ChatGPT."));
  await expect(loadChatGptModels()).resolves.toEqual({ ok: false, message: "Connectez d’abord votre compte ChatGPT." });
});

it("still throws a fault of the system or of the network, whose text is not for the member", async () => {
  const unreadable = Object.assign(new Error("EACCES: permission denied, open '/private/store.json'"), { errno: -13, code: "EACCES" });
  for (const fault of [unreadable, new TypeError("fetch failed")]) {
    listLocalChatGptModels.mockRejectedValue(fault);
    await expect(loadChatGptModels()).rejects.toBe(fault);
  }
});
