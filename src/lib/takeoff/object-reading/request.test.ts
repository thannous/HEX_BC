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
import { objectRequestBody } from "./request";

// The body the bench writes for a person to send must be the one the product's key adapter would send: otherwise a
// trial proves something else than the product. The adapter is asked for the same call against a fake provider (no
// key, no network), and only what it cannot carry yet may differ: the order of the parts, the picture's detail, and
// the end mark of the constant part.

const KINDS = ["wc", "vanne"];
const PICTURE = { type: "image", data: Buffer.from("fictional picture").toString("base64"), width: 64, height: 64 } as const;
const OWNER = { userId: "11111111-1111-4111-8111-111111111111", tenantId: "22222222-2222-4222-8222-222222222222" };

/** What the adapter sends for one text and one picture. */
async function adapterBody(prompt: string) {
  const directory = await mkdtemp(path.join(tmpdir(), "object-request-"));
  const items = new Map<string, ApiKeySecret>();
  const store: SecretStore = {
    kind: "e2e-memory", placeLabel: "Sur ce Mac", read: async ({ service, account }) => items.get(`${service} ${account}`) ?? null,
    write: async ({ service, account }, secret) => { items.set(`${service} ${account}`, secret); }, remove: async ({ service, account }) => { items.delete(`${service} ${account}`); },
  };
  const bodies: Record<string, unknown>[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/v1/models")) return Response.json({ object: "list", data: [{ id: OBJECT_READER.model, object: "model", created: 1, owned_by: "openai" }] });
    if (url.endsWith("/input_tokens")) return Response.json({ object: "response.input_tokens", input_tokens: 20_000 });
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Response.json({ id: "resp_1", object: "response", status: "completed", model: OBJECT_READER.model, service_tier: "default",
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "{}", annotations: [] }] }],
      usage: { input_tokens: 20_000, output_tokens: 10, total_tokens: 20_010 } });
  };
  try {
    const service = createOpenAiApiKeyAccess({ secretStore: () => store, fetch, directory: () => directory,
      installationId: async () => "urn:uuid:33333333-3333-4333-8333-333333333333" });
    await service.save(OWNER, { key: `sk-proj-${randomBytes(30).toString("base64url")}` });
    const prepared = await service.prepare(OWNER, { expectedVersion: 1, model: OBJECT_READER.model, reasoningEffort: OBJECT_READER.effort, prompt,
      schema: tileAnswerSchema(KINDS), files: [{ data: PICTURE.data, mimeType: "image/png" }], allotmentNanoUsd: 5_000_000_000,
      outputCap: OBJECT_READER.outputCap, minOutputTokens: OBJECT_READER.minOutput });
    await service.execute(OWNER, prepared, { timeoutMs: OBJECT_READER.timeoutMs });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  expect(bodies).toHaveLength(1);
  return bodies[0];
}

it("is the body the key adapter sends, but for the parts' order, the detail and the cache mark", async () => {
  const body = await adapterBody("Règles.");
  const [developer, user] = body.input as Array<{ role: string; content: Array<Record<string, unknown>> }>;
  const content = user.content.map((part) => (part.type === "input_image" ? { ...part, detail: "original" } : part));
  expect(objectRequestBody([{ type: "text", text: "Règles." }, PICTURE], KINDS)).toEqual({ ...body, input: [developer, { ...user, content }] });
});

it("keeps the parts in order and marks the end of the constant part once", () => {
  const parts: PromptPart[] = [{ type: "text", text: "Règles." }, PICTURE, { type: "text", text: "Fin.", endOfPrefix: true }, { type: "text", text: "Zone." }, PICTURE];
  const { input } = objectRequestBody(parts, KINDS);
  const content = input[1].content as Array<Record<string, unknown>>;
  expect(content.map((part) => part.text ?? part.type)).toEqual(["Règles.", "input_image", "Fin.", "Zone.", "input_image"]);
  expect(content.map((part) => part.prompt_cache_breakpoint)).toEqual([undefined, undefined, { mode: "explicit" }, undefined, undefined]);
});
