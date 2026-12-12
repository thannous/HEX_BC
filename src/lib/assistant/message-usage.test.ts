import { describe, expect, it } from "vitest";

import { costOfOpenAiUsage } from "@/lib/ai/access/openai-pricing";

import { createMessageUsage } from "./message-usage";
import { readAssistantModelTurn } from "./model-turn";
import { ASSISTANT_KEY_CEILING } from "./request-settings";

const preferences = { model: "gpt-6.3-astra", reasoningEffort: "high" as const };
const sizes = { rulesBytes: 120, toolsBytes: 900, offeredTools: 1 };
const secret = "FICTION-NE-PAS-JOURNALISER";
const request = { input: [{ role: "user", content: secret }], toolsAllowed: true };
const signal = new AbortController().signal;
function turn(tier?: string) {
  const response = {
    model: preferences.model, status: "completed", service_tier: tier, id: secret,
    output: [{ type: "message", content: [{ type: "output_text", text: secret }] }],
    usage: { input_tokens: 300, output_tokens: 60, total_tokens: 360,
      input_tokens_details: { cached_tokens: 100, cache_write_tokens: 20, cache_write_tokens_details: { ttl_30m_tokens: 15 }, other: secret },
      output_tokens_details: { reasoning_tokens: 28 }, private: secret },
  };
  return readAssistantModelTurn(new Response("data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n",
    { headers: { "content-type": "text/event-stream" } }), () => undefined);
}

describe("journal local de l’assistant", () => {
  it.each(["chatgpt_plan", "personal_api_key"] as const)("ne conserve que les compteurs · %s", async source => {
    const metrics = createMessageUsage({ source, preferences }, sizes);
    const generate = metrics.measure(async () => {
      metrics.dispatch();
      metrics.report(ASSISTANT_KEY_CEILING - 1000);
      return turn("default");
    });
    await generate(request, () => undefined, signal);
    const amount = { input: 300, cachedInput: 100, cacheWrite: 20, cacheWrite12h: 5, output: 60, reasoning: 28, total: 360 };
    const stats = metrics.summary();
    expect(stats).toMatchObject({ ...sizes, generations: 1, source, ...preferences, id: expect.any(String),
      estimateKind: source === "chatgpt_plan" ? "api_equivalent" : "api",
      estimatedNanoUsd: costOfOpenAiUsage(preferences.model, amount, "default"),
      remainingBoundNanoUsd: source === "chatgpt_plan" ? null : ASSISTANT_KEY_CEILING - 1000,
      calls: [{ toolsEnabled: true, dispatched: true, usage: amount }] });
    expect(stats.estimatedNanoUsd).toBeGreaterThan(0);
    expect(JSON.stringify(stats)).not.toContain(secret);
  });

  it("distingue un refus avant envoi et une réponse perdue après envoi", async () => {
    const metrics = createMessageUsage({ source: "personal_api_key", preferences }, sizes);
    for (const dispatched of [false, true]) {
      const generate = metrics.measure(async () => { if (dispatched) metrics.dispatch(); throw new Error(secret); });
      await expect(generate(request, () => undefined, signal)).rejects.toThrow(secret);
      const stats = metrics.summary();
      expect(stats.estimatedNanoUsd).toBe(dispatched ? null : 0);
      expect(stats.generations).toBe(dispatched ? 1 : 0);
      expect(stats.remainingBoundNanoUsd).toBe(dispatched ? null : ASSISTANT_KEY_CEILING);
      expect(JSON.stringify(stats)).not.toContain(secret);
    }
  });

  it("ne donne pas de coût certain sans classe de service confirmée pour la clé", async () => {
    const metrics = createMessageUsage({ source: "personal_api_key", preferences }, sizes);
    const generate = metrics.measure(async () => { metrics.dispatch(); return turn(); });
    await generate(request, () => undefined, signal);
    expect(metrics.summary().estimatedNanoUsd).toBeNull();
  });
});
