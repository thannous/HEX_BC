import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

import type { ApiKeySecret } from "@/lib/ai/access/api-key-secret";
import { createOpenAiApiKeyAccess } from "@/lib/ai/access/openai-api";
import type { SecretStore } from "@/lib/ai/access/secret-store";
import { tileAnswerSchema } from "./answer";
import type { PromptPart } from "./prompt";
import { OBJECT_READER } from "./reader";
import { objectRequestBody, orderedParts } from "./request";

// The body the bench writes for a person to send, accepted by the provider on a real sheet, must be the one the
// product's key adapter sends: otherwise a trial proves something else than the product. The adapter is asked for the
// same call against a fake provider (no key, no network), and both are compared byte for byte.

const KINDS = ["wc", "vanne"];
const PICTURE = { type: "image", data: Buffer.from("fictional picture").toString("base64"), width: 64, height: 64 } as const;
const OWNER = { userId: "11111111-1111-4111-8111-111111111111", tenantId: "22222222-2222-4222-8222-222222222222" };

/** The two requests of one zone, as the adapter sends them: the count, then the generation. */
async function adapterBodies(parts: readonly PromptPart[]) {
  const directory = await mkdtemp(path.join(tmpdir(), "object-request-"));
  const items = new Map<string, ApiKeySecret>();
  const store: SecretStore = {
    kind: "e2e-memory", placeLabel: "Sur ce Mac", read: async ({ service, account }) => items.get(`${service} ${account}`) ?? null,
    write: async ({ service, account }, secret) => { items.set(`${service} ${account}`, secret); }, remove: async ({ service, account }) => { items.delete(`${service} ${account}`); },
  };
  const bodies: string[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/v1/models")) return Response.json({ object: "list", data: [{ id: OBJECT_READER.model, object: "model", created: 1, owned_by: "openai" }] });
    bodies.push(String(init?.body));
    if (url.endsWith("/input_tokens")) return Response.json({ object: "response.input_tokens", input_tokens: 20_000 });
    return Response.json({ id: "resp_1", object: "response", status: "completed", model: OBJECT_READER.model, service_tier: "default",
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "{}", annotations: [] }] }],
      usage: { input_tokens: 20_000, output_tokens: 10, total_tokens: 20_010 } });
  };
  try {
    const service = createOpenAiApiKeyAccess({ secretStore: () => store, fetch, directory: () => directory,
      installationId: async () => "urn:uuid:33333333-3333-4333-8333-333333333333" });
    await service.save(OWNER, { key: `sk-proj-${randomBytes(30).toString("base64url")}` });
    const prepared = await service.prepare(OWNER, { expectedVersion: 1, model: OBJECT_READER.model, reasoningEffort: OBJECT_READER.effort,
      schema: tileAnswerSchema(KINDS), parts: orderedParts(parts), allotmentNanoUsd: 5_000_000_000,
      outputCap: OBJECT_READER.outputCap, minOutputTokens: OBJECT_READER.minOutput });
    await service.execute(OWNER, prepared, { timeoutMs: OBJECT_READER.timeoutMs });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  expect(bodies).toHaveLength(2);
  return bodies;
}

const PARTS: PromptPart[] = [{ type: "text", text: "Règles." }, PICTURE, { type: "text", text: "Fin.", endOfPrefix: true }, { type: "text", text: "Zone." }, PICTURE];

it("is the very body the key adapter sends, and the count is the same request without the cache mark", async () => {
  const [count, generation] = await adapterBodies(PARTS);
  expect(generation).toBe(JSON.stringify(objectRequestBody(PARTS, KINDS)));
  expect(count).not.toContain("prompt_cache");
  expect((JSON.parse(count) as { input: unknown }).input).toEqual(objectRequestBody(PARTS.map((part) => (part.type === "text" ? { type: "text", text: part.text } : part)), KINDS).input);
});

it("keeps the parts in order and marks the end of the constant part once", () => {
  const { input } = objectRequestBody(PARTS, KINDS);
  const content = input[1].content as Array<Record<string, unknown>>;
  expect(content.map((part) => part.text ?? part.type)).toEqual(["Règles.", "input_image", "Fin.", "Zone.", "input_image"]);
  expect(content.map((part) => part.prompt_cache_breakpoint)).toEqual([undefined, undefined, { mode: "explicit" }, undefined, undefined]);
});
