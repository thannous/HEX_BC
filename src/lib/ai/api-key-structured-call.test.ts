import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("server-only", () => ({}));
const prepare = vi.fn();
const execute = vi.fn();
vi.mock("@/lib/ai/access/openai-api", () => ({ openAiApiKeyAccess: () => ({ prepare, execute }) }));

import { callApiKeyStructured } from "./api-key-structured-call";

describe("one structured request on the member's key", () => {
  it("runs the caller's gate before the request is counted, which already sends it to OpenAI, and again before generation", async () => {
    const order: string[] = [];
    const gate = vi.fn(async () => { order.push("gate"); });
    prepare.mockImplementation(async (_owner, input: { beforeSend?: () => Promise<void> }) => {
      await input.beforeSend?.();
      order.push("count");
      return { boundNanoUsd: 1 };
    });
    execute.mockImplementation(async (_owner, _prepared, options: { beforeSend?: () => Promise<void> }) => {
      await options.beforeSend?.();
      order.push("generate");
      return { data: { ok: true }, model: "modele-fictif", costNanoUsd: 1 };
    });
    await callApiKeyStructured({ userId: "membre", tenantId: "tenant" }, {
      preferences: { model: "modele-fictif", reasoningEffort: null }, connection: { id: "cle-fictive", version: 1 },
      prompt: "Question fictive", schema: z.object({ ok: z.boolean() }), ceilingNanoUsd: 10,
      outputCap: 100, minOutputTokens: 10, timeoutMs: 1000, beforeSend: gate,
    });
    expect(order).toEqual(["gate", "count", "gate", "generate"]);
  });

  it("sends nothing when the gate refuses before the count", async () => {
    prepare.mockReset().mockImplementation(async (_owner, input: { beforeSend?: () => Promise<void> }) => {
      await input.beforeSend?.();
      return { boundNanoUsd: 1 };
    });
    execute.mockReset();
    await expect(callApiKeyStructured({ userId: "membre", tenantId: "tenant" }, {
      preferences: { model: "modele-fictif", reasoningEffort: null }, connection: { id: "cle-fictive", version: 1 },
      prompt: "Question fictive", schema: z.object({ ok: z.boolean() }), ceilingNanoUsd: 10,
      outputCap: 100, minOutputTokens: 10, timeoutMs: 1000, beforeSend: async () => { throw new Error("Contexte modifié."); },
    })).rejects.toThrow("Contexte modifié.");
    expect(execute).not.toHaveBeenCalled();
  });
});
