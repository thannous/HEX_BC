import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApiKeySecret } from "@/lib/ai/access/api-key-secret";
import { apiKeyErrorMessage } from "@/lib/ai/access/api-key-errors";
import type { SecretItem, SecretStore } from "@/lib/ai/access/secret-store";

// The Claude key's route, and what « Mon profil » asks before it draws the entry. The company's switch is read from a fake
// database, the key kept in a temporary folder, Claude faked at its HTTP boundary. Failure modes:
// - closed (every company today): something answered, read, written or asked to Claude; a failed read taken for « open »;
// - closed with a key still saved: a key that can no longer be removed, or that can still be replaced;
// - a key accepted from another host, another page's origin or over plain HTTP; a colleague's key seen or removed;
// - a refused candidate that replaces the key in service; the key in an answer, a log or the member's file.

const session = vi.hoisted(() => ({ userId: "", tenantId: "" }));
const arrival = vi.hoisted(() => ({ headers: {} as Record<string, string> }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(arrival.headers) }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: async () => ({ userId: session.userId, tenantId: session.tenantId }) }));

type Switch = (args: { p_tenant: string; p_kind: string }) => { data: unknown; error: unknown };
const base = vi.hoisted(() => ({ answer: (() => ({ data: false, error: null })) as unknown, asked: 0 }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({
  rpc: async (name: string, args: { p_tenant: string; p_kind: string }) => {
    base.asked += 1;
    if (name !== "takeoff_sheet_look_is_active") throw new Error(`Unexpected function ${name}`);
    return (base.answer as Switch)(args);
  },
}) }));

const fixture = vi.hoisted(() => ({ items: new Map<string, unknown>(), checked: [] as (string | null)[], reply: (() => null) as unknown, directory: "" }));
vi.mock("@/lib/ai/access/claude-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/access/claude-api")>();
  const store: SecretStore = {
    kind: "e2e-memory", placeLabel: "Sur ce Mac",
    read: async (item: SecretItem) => (fixture.items.get(item.account) as ApiKeySecret | undefined) ?? null,
    write: async (item: SecretItem, secret: ApiKeySecret) => { fixture.items.set(item.account, secret); },
    remove: async (item: SecretItem) => { fixture.items.delete(item.account); },
  };
  const access = actual.createClaudeKeyAccess({
    secretStore: () => store, installationId: async () => "urn:uuid:33333333-3333-4333-8333-333333333333", directory: () => fixture.directory,
    fetch: async (_url, init) => {
      fixture.checked.push(new Headers(init.headers).get("x-api-key"));
      return (fixture.reply as () => Response)();
    },
  });
  return { ...actual, claudeKeyAccess: () => access };
});

const route = await import("@/app/api/ai-access/claude-key/route");
const { claudeKeyOffered } = await import("@/lib/ai/access/claude-key-offer");

const TENANT_1 = "22222222-2222-4222-8222-222222222222";
const TENANT_2 = "66666666-6666-4666-8666-666666666666";
const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "44444444-4444-4444-8444-444444444444";
const ORIGIN = "http://127.0.0.1:3000";
const URL_ = `${ORIGIN}/api/ai-access/claude-key`;
const OFF = { status: 404, error: { code: "AI_KEY_CLAUDE_OFF", message: "La clé Claude n’est pas ouverte pour votre entreprise." } };
const fictionalKey = () => `sk-ant-api03-${randomBytes(30).toString("base64url")}`;

const as = (userId: string, tenantId: string) => { session.userId = userId; session.tenantId = tenantId; };
const open = (...kinds: string[]) => {
  base.answer = ({ p_tenant, p_kind }: { p_tenant: string; p_kind: string }) => ({ data: p_tenant === TENANT_1 && kinds.includes(p_kind), error: null });
};
const answers: string[] = [];
async function read(response: Response) {
  const text = await response.text();
  answers.push(text);
  const { data, error } = JSON.parse(text) as { data?: Record<string, unknown>; error?: { code: string; message: string } };
  return { status: response.status, ...(data ? { data } : {}), ...(error ? { error } : {}) };
}
const get = async () => read(await route.GET(new Request(URL_)));
const putRequest = (key: unknown, headers: Record<string, string> = {}) => new Request(URL_, {
  method: "PUT", headers: { origin: ORIGIN, "content-type": "application/json", ...headers }, body: JSON.stringify({ key }) });
const put = async (key: unknown, headers?: Record<string, string>) => read(await route.PUT(putRequest(key, headers)));
const remove = async (headers: Record<string, string> = { origin: ORIGIN }) => read(await route.DELETE(new Request(URL_, { method: "DELETE", headers })));
const files = async () => Promise.all((await readdir(fixture.directory)).map((name) => readFile(path.join(fixture.directory, name), "utf8")));
const levels = ["info", "warn", "error", "log"] as const;

beforeEach(async () => {
  vi.stubEnv("NODE_ENV", "development");
  for (const level of levels) vi.spyOn(console, level).mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("A test reached the network."); }));
  arrival.headers = { host: "127.0.0.1:3000" };
  fixture.directory = await mkdtemp(path.join(tmpdir(), "claude-key-route-"));
  fixture.items.clear();
  fixture.checked = [];
  fixture.reply = () => Response.json({ type: "model", id: "model" });
  base.asked = 0;
  answers.length = 0;
  as(ALICE, TENANT_1);
  open("card");
});
afterEach(async () => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(fixture.directory, { recursive: true, force: true });
});

describe("a company that does not read with Claude", () => {
  it.each<[string, Switch]>([
    ["no row, or a date to come", () => ({ data: false, error: null })],
    ["a database without the function", () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } })],
    ["an error that still carries a value", () => ({ data: true, error: { code: "57014", message: "timeout" } })],
    ["a database out of reach", () => { throw new Error("fetch failed"); }],
  ])("is answered 404 before anything else is done: %s", async (_case, answer) => {
    base.answer = answer;
    const request = putRequest(fictionalKey());
    expect(await read(await route.PUT(request))).toEqual(OFF);
    expect(request.bodyUsed).toBe(false);
    expect([await get(), await remove()]).toEqual([OFF, OFF]);
    expect(await claudeKeyOffered({ userId: ALICE, tenantId: TENANT_1 })).toBe(false);
    expect([fixture.checked, await files()]).toEqual([[], []]);
  });

  it("offers nothing on a hosted MergeOne, and does not even ask", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await claudeKeyOffered({ userId: ALICE, tenantId: TENANT_1 })).toBe(false);
    expect(base.asked).toBe(0);
  });

  it("still lets a member see and remove the key left, and nothing more", async () => {
    const key = fictionalKey();
    await put(key);
    open();
    expect(await claudeKeyOffered({ userId: ALICE, tenantId: TENANT_1 })).toBe(true);
    expect(await get()).toMatchObject({ status: 200, data: { status: "saved", closed: true, connection: { suffix: key.slice(-4) } } });
    expect(await put(fictionalKey())).toEqual(OFF);
    expect(fixture.checked).toEqual([key]);
    // Even while the switch cannot be read.
    base.answer = () => { throw new Error("fetch failed"); };
    expect(await remove()).toEqual({ status: 200, data: { status: "empty", placeLabel: "Sur ce Mac", closed: true } });
    expect(fixture.items.size).toBe(0);
    expect(await get()).toEqual(OFF);
    expect(await claudeKeyOffered({ userId: ALICE, tenantId: TENANT_1 })).toBe(false);
  });
});

describe("a company that reads with Claude", () => {
  it.each(["card", "check"])("saves, replaces and removes the member's key, « %s » alone being open", async (kind) => {
    open(kind);
    const [first, second] = [fictionalKey(), fictionalKey()];
    expect(await claudeKeyOffered({ userId: ALICE, tenantId: TENANT_1 })).toBe(true);
    expect(await get()).toEqual({ status: 200, data: { status: "empty", placeLabel: "Sur ce Mac" } });
    expect(await put(first)).toMatchObject({ status: 200, data: { status: "saved", connection: { suffix: first.slice(-4), version: 1 } } });
    expect(await put(second)).toMatchObject({ status: 200, data: { status: "saved", connection: { suffix: second.slice(-4), version: 2 } } });
    expect((await get()).data).not.toHaveProperty("closed");
    expect(fixture.items.size).toBe(1);
    expect(await remove()).toEqual({ status: 200, data: { status: "empty", placeLabel: "Sur ce Mac" } });
    expect(fixture.items.size).toBe(0);
    // Nowhere else than in the encrypted store and on the way to Claude.
    expect(fixture.checked).toEqual([first, second]);
    const written = JSON.stringify([answers, levels.map((level) => vi.mocked(console[level]).mock.calls), await files()]);
    for (const key of [first, second]) expect(written).not.toContain(key.slice(13, -4));
  });

  it.each<[string, string, () => Response]>([
    ["a key Claude refuses", "AI_KEY_REFUSED", () => Response.json({ error: { message: "invalid x-api-key" } }, { status: 401 })],
    ["a key for the whole organization", "AI_KEY_WORKSPACE",
      () => Response.json({ error: { message: "This key requires the anthropic-workspace-id header." } }, { status: 400 })],
  ])("keeps the key in service and says why: %s", async (_case, code, reply) => {
    const key = fictionalKey();
    await put(key);
    fixture.reply = reply;
    const candidate = fictionalKey();
    expect(await put(candidate)).toEqual({ status: 409, error: { code, message: apiKeyErrorMessage(code as "AI_KEY_REFUSED", { provider: "claude" }) } });
    expect((await get()).data).toMatchObject({ status: "saved", connection: { suffix: key.slice(-4), version: 1 } });
    expect(fixture.items.size).toBe(1);
    expect(JSON.stringify([answers, levels.map((level) => vi.mocked(console[level]).mock.calls)])).not.toContain(candidate.slice(13, -4));
  });

  it("refuses here what is not a Claude key, without asking Claude nor repeating it", async () => {
    const typed = `sk-proj-${randomBytes(30).toString("base64url")}`;
    expect(await put(typed)).toMatchObject({ status: 400, error: { code: "AI_KEY_FORMAT" } });
    expect(await put("x".repeat(1_001))).toMatchObject({ status: 400, error: { code: "AI_KEY_BODY" } });
    const broken = await route.PUT(new Request(URL_, { method: "PUT", headers: { origin: ORIGIN, "content-type": "application/json" }, body: `{"key":"${typed}` }));
    expect(await read(broken)).toMatchObject({ status: 400, error: { code: "AI_KEY_BODY" } });
    expect(fixture.checked).toEqual([]);
    expect(answers.join()).not.toContain(typed.slice(8));
  });

  it("belongs to one member in one company", async () => {
    base.answer = () => ({ data: true, error: null });
    const key = fictionalKey();
    await put(key);
    for (const [userId, tenantId] of [[BOB, TENANT_1], [ALICE, TENANT_2]]) {
      as(userId, tenantId);
      expect((await get()).data).toEqual({ status: "empty", placeLabel: "Sur ce Mac" });
      expect((await remove()).data).toEqual({ status: "empty", placeLabel: "Sur ce Mac" });
    }
    as(ALICE, TENANT_1);
    expect((await get()).data).toMatchObject({ status: "saved", connection: { suffix: key.slice(-4) } });
  });
});

describe("where a key may come from", () => {
  it("is MergeOne local only", async () => {
    arrival.headers = { host: "mergeone.example" };
    for (const answer of [await get(), await put(fictionalKey()), await remove()]) {
      expect(answer).toMatchObject({ status: 403, error: { code: "AI_KEY_LOCAL_ONLY" } });
    }
    expect([base.asked, fixture.checked]).toEqual([0, []]);
  });

  it("is a page of MergeOne only", async () => {
    for (const answer of [await put(fictionalKey(), { origin: "http://127.0.0.1:4000" }), await remove({ origin: "http://127.0.0.1:4000" }), await remove({})]) {
      expect(answer).toMatchObject({ status: 403, error: { code: "AI_KEY_ORIGIN" } });
    }
    expect(fixture.checked).toEqual([]);
  });

  it("is never another machine over plain HTTP; a key already saved can be removed from there", async () => {
    await put(fictionalKey());
    vi.stubEnv("MERGEONE_DEV_HOSTS", "atelier-mac.local");
    arrival.headers = { host: "atelier-mac.local:3000" };
    const lan = { origin: "http://atelier-mac.local:3000" };
    expect(await put(fictionalKey(), lan)).toMatchObject({ status: 403, error: { code: "AI_KEY_LOOPBACK_ONLY" } });
    expect(fixture.checked).toHaveLength(1);
    expect(await remove(lan)).toMatchObject({ status: 200, data: { status: "empty" } });
  });
});
