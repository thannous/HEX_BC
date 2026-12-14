import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApiKeySecret } from "@/lib/ai/access/api-key-secret";
import type { SecretItem, SecretStore } from "@/lib/ai/access/secret-store";

// The key routes with two members of one tenant and one member of two tenants.
// The key belongs to a member in a tenant; the session decides both, never the
// request. Failure modes: a colleague, or the same person in another tenant,
// reads the masked state, tests (and so spends on) or removes someone else's key.

const session = vi.hoisted(() => ({ userId: "", tenantId: "" }));
const arrival = vi.hoisted(() => ({ headers: { host: "127.0.0.1:3000" } as Record<string, string> }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(arrival.headers) }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: async () => ({ userId: session.userId, tenantId: session.tenantId }) }));

const fixture = vi.hoisted(() => ({ items: new Map<string, unknown>(), sent: [] as string[], directory: "" }));
vi.mock("@/lib/ai/access/openai-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/access/openai-api")>();
  const store: SecretStore = {
    kind: "macos-keychain", placeLabel: "Sur ce Mac",
    read: async (item: SecretItem) => (fixture.items.get(`${item.service}|${item.account}`) as ApiKeySecret | undefined) ?? null,
    write: async (item: SecretItem, secret: ApiKeySecret) => { fixture.items.set(`${item.service}|${item.account}`, secret); },
    remove: async (item: SecretItem) => { fixture.items.delete(`${item.service}|${item.account}`); },
  };
  const access = actual.createOpenAiApiKeyAccess({
    secretStore: () => store, installationId: async () => "urn:uuid:33333333-3333-4333-8333-333333333333", directory: () => fixture.directory,
    fetch: async (input, init) => {
      fixture.sent.push(`${new URL(input).pathname} ${new Headers(init?.headers).get("authorization")}`);
      return new URL(input).pathname === "/v1/models" ? Response.json({ data: [{ id: "gpt-6.1-terra" }] })
        : Response.json({ status: "completed", model: "gpt-6.1-terra", service_tier: "default",
          output: [{ type: "message", content: [{ type: "output_text", text: "{\"connexion\":\"ok\"}" }] }],
          usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } });
    },
  });
  return { ...actual, openAiApiKeyAccess: () => access };
});

const keyRoute = await import("@/app/api/ai-access/api-key/route");
const testRoute = await import("@/app/api/ai-access/api-key/test/route");

const TENANT_1 = "22222222-2222-4222-8222-222222222222";
const TENANT_2 = "66666666-6666-4666-8666-666666666666";
const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "44444444-4444-4444-8444-444444444444";
const ORIGIN = "http://127.0.0.1:3000";
const url = `${ORIGIN}/api/ai-access/api-key`;
const json = { origin: ORIGIN, "content-type": "application/json" };

const as = (userId: string, tenantId: string) => { session.userId = userId; session.tenantId = tenantId; };
const body = async (response: Response) => (await response.json()) as { ok: boolean; data?: { status?: string; offerId?: string }; error?: { code: string } };

beforeEach(async () => {
  vi.stubEnv("NODE_ENV", "development");
  arrival.headers = { host: "127.0.0.1:3000" };
  fixture.directory = await mkdtemp(path.join(tmpdir(), "ai-access-route-"));
  fixture.items.clear();
  fixture.sent = [];
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(fixture.directory, { recursive: true, force: true });
});

describe("key routes, by member and tenant", () => {
  it("saves only the authenticated member’s ceilings without a key, resists stale tabs and never calls OpenAI", async () => {
    const { DEFAULT_AI_CEILINGS } = await import("@/lib/ai/request-ceilings");
    const ceilings = { ...DEFAULT_AI_CEILINGS, assistantMessage: 90 };
    const patch = (data: unknown) => keyRoute.PATCH(new Request(url, { method: "PATCH", headers: json, body: JSON.stringify(data) }));
    const current = async () => (await body(await keyRoute.GET(new Request(url)))).data;
    as(ALICE, TENANT_1);
    const changes = { offerId: (await current())?.offerId, ceilings };
    as(BOB, TENANT_1);
    expect((await patch(changes)).status).toBe(409);
    as(ALICE, TENANT_2);
    expect((await patch(changes)).status).toBe(409);
    as(ALICE, TENANT_1);
    expect((await patch({ ...changes, userId: BOB })).status).toBe(400);
    expect((await patch({ ...changes, ceilings: { ...ceilings, lab: 0 } })).status).toBe(400);
    expect((await patch(changes)).status).toBe(200);
    expect((await patch({ ...changes, ceilings: DEFAULT_AI_CEILINGS })).status).toBe(409);
    expect(await current()).toMatchObject({ status: "empty", ceilings });
    as(BOB, TENANT_1);
    expect(await current()).toEqual(expect.objectContaining({ status: "empty" }));
    expect(await current()).not.toHaveProperty("ceilings");
    as(ALICE, TENANT_2);
    expect(await current()).not.toHaveProperty("ceilings");
    as(ALICE, TENANT_1);
    expect(await current()).toMatchObject({ ceilings });
    expect(fixture.sent).toEqual([]);
  });

  it("refreshes the catalog when Next exposes the empty PATCH body as a stream", async () => {
    const key = `sk-proj-${randomBytes(30).toString("base64url")}`;
    as(ALICE, TENANT_1);
    const saved = await keyRoute.PUT(new Request(url, { method: "PUT", headers: json, body: JSON.stringify({ provider: "openai", key }) }));
    expect(saved.status).toBe(200);

    const refresh = new Request(url, {
      method: "PATCH", headers: { origin: ORIGIN, "content-length": "0" }, body: new Uint8Array(),
    });
    const rejected = await keyRoute.PATCH(new Request(url, {
      method: "PATCH", headers: { origin: ORIGIN }, body: '{"billingSource":"personal_api_key"}',
    }));
    expect([rejected.status, (await body(rejected)).error?.code]).toEqual([400, "AI_KEY_BODY"]);
    expect((await keyRoute.PATCH(refresh)).status).toBe(200);
    expect(fixture.sent.map((entry) => entry.split(" ")[0])).toEqual(["/v1/models", "/v1/models"]);
  });

  it("never lets a colleague or the same member in another tenant read, test or remove a key", async () => {
    const key = `sk-proj-${randomBytes(30).toString("base64url")}`;
    as(ALICE, TENANT_1);
    const saved = await keyRoute.PUT(new Request(url, { method: "PUT", headers: json, body: JSON.stringify({ provider: "openai", key }) }));
    expect([saved.status, (await body(saved)).data]).toMatchObject([200, { outcome: "saved" }]);
    const sentAfterSave = fixture.sent.length;

    for (const [userId, tenantId] of [[BOB, TENANT_1], [ALICE, TENANT_2]]) {
      as(userId, tenantId);
      expect((await body(await keyRoute.GET(new Request(url)))).data).toEqual({ status: "empty", offerId: expect.any(String), placeLabel: "Sur ce Mac" });
      const tested = await testRoute.POST(new Request(`${url}/test`, { method: "POST", headers: json, body: JSON.stringify({ provider: "openai", model: "gpt-6.1-terra" }) }));
      expect([tested.status, (await body(tested)).error?.code]).toEqual([409, "AI_KEY_MISSING"]);
      const removed = await keyRoute.DELETE(new Request(url, { method: "DELETE", headers: { origin: ORIGIN } }));
      expect((await body(removed)).data).toEqual({ status: "empty", offerId: expect.any(String), placeLabel: "Sur ce Mac" });
    }
    // No request reached OpenAI on Alice's key, and her key is still hers.
    expect(fixture.sent).toHaveLength(sentAfterSave);
    as(ALICE, TENANT_1);
    expect((await body(await keyRoute.GET(new Request(url)))).data).toMatchObject({ status: "saved", connection: { suffix: key.slice(-4) } });
    expect(fixture.items.size).toBe(1);
  });
});

describe("saving a key away from loopback", () => {
  const key = () => `sk-proj-${randomBytes(30).toString("base64url")}`;
  const save = (origin: string) => keyRoute.PUT(new Request(`${origin}/api/ai-access/api-key`, {
    method: "PUT", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ provider: "openai", key: key() }),
  }));
  beforeEach(() => {
    as(ALICE, TENANT_1);
    vi.stubEnv("MERGEONE_DEV_SUPABASE_TARGET", "local");
    vi.stubEnv("MERGEONE_DEV_HOSTS", "atelier-mac.local,poste.exemple.ts.net");
    vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS", "https://poste.exemple.ts.net");
  });

  it("refuses a key sent over plain HTTP to a host MERGEONE_DEV_HOSTS lists", async () => {
    arrival.headers = { host: "atelier-mac.local:3000", "x-forwarded-host": "atelier-mac.local:3000", "x-forwarded-proto": "http" };
    const response = await save("http://atelier-mac.local:3000");
    expect([response.status, (await body(response)).error?.code]).toEqual([403, "AI_KEY_LOOPBACK_ONLY"]);
    expect(fixture.items.size).toBe(0);
  });

  it("saves a key sent through the declared HTTPS proxy origin", async () => {
    arrival.headers = { host: "poste.exemple.ts.net", "x-forwarded-host": "poste.exemple.ts.net", "x-forwarded-proto": "https" };
    const response = await save("https://poste.exemple.ts.net");
    expect([response.status, (await body(response)).data]).toMatchObject([200, { outcome: "saved" }]);
    expect(fixture.items.size).toBe(1);
  });
});
