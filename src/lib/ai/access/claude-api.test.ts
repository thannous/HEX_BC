import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import { createServer as createHttp2Server, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import { createClaudeKeyAccess, type ClaudeKeyDeps, type ClaudePart, type ClaudeRequest } from "@/lib/ai/access/claude-api";
import { writeClaudeKeyFile, type ClaudeKeyFile } from "@/lib/ai/access/claude-key-store";
import { boundClaudeRequest, CLAUDE_PRICES, costOfClaudeUsage } from "@/lib/ai/access/claude-pricing";
import { createOpenAiApiKeyAccess } from "@/lib/ai/access/openai-api";
import { createMacosProfileStore, type SecurityRun } from "@/lib/ai/access/secret-store";

// A member's Claude key, from its field to one billed request, with an injected Keychain and a fake Claude at the HTTP
// boundary (no real key, no real call). Failure modes:
// - a request resent, or sent although the caller, the key in service or the size of a picture says no;
// - a bill called free, or a free refusal called a bill; an answer cut or refused taken for a whole one;
// - a request that hangs for ever on a silent provider, or given up while a slow line still carries its pictures;
// - a key saved without having been accepted, one that cannot be replaced or removed, the OpenAI key touched on the way;
// - the key, the prompt, a picture, the answer or the provider's words in a log, an error or a file.

const OWNER = { userId: "11111111-1111-4111-8111-111111111111", tenantId: "22222222-2222-4222-8222-222222222222" };
const INSTALLATION = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-24T13:00:00.000Z");
const fictionalKey = () => `sk-ant-api03-${randomBytes(30).toString("base64url")}`;
const PROMPT = "Consigne fictive : lis les traits du plan inventé.";
const PICTURE = Buffer.from("fictional picture").toString("base64");
const picture: ClaudePart = { type: "image", mimeType: "image/png", data: PICTURE, width: 2_576, height: 1_449 };
const request: ClaudeRequest = { effort: "medium", system: PROMPT, maxTokens: 32_000,
  parts: [picture, { type: "text", text: "Légende inventée : « EU Ø 100 »" }],
  schema: { type: "object", properties: { reseau: { type: "string" } }, required: ["reseau"], additionalProperties: false } };
const beforeSend = async () => undefined;

const realFetch = globalThis.fetch;
const network = vi.fn(async () => { throw new Error("A test reached the network."); });
const logged = () => (["info", "warn", "error", "log"] as const).flatMap((level) => vi.mocked(console[level]).mock.calls);

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "claude-access-"));
  vi.stubGlobal("fetch", network);
  for (const level of ["info", "warn", "error", "log"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(async () => {
  // Every request of these tests goes to the injected fetch.
  expect(network).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

// --- Claude at its HTTP boundary -------------------------------------------

const event = (value: Record<string, unknown>) => `event: ${String(value.type)}\ndata: ${JSON.stringify(value)}\n\n`;
const started = event({ type: "message_start", message: { model: CLAUDE_PRICES.model, usage: { input_tokens: 6_000, output_tokens: 1, inference_geo: "global" } } });
const said = (text: string) => event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
const ended = (stopReason: string, outputTokens = 800) =>
  event({ type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: outputTokens } }) + event({ type: "message_stop" });
const COST = 6_000 * CLAUDE_PRICES.inputNanoPerToken + 800 * CLAUDE_PRICES.outputNanoPerToken;
const answered = (stream: string) => new Response(stream, { headers: { "content-type": "text/event-stream", "request-id": "req_reponse" } });
const whole = (text = "{\"reseau\":\"EU\"}", stopReason = "end_turn") => answered(started + said(text) + ended(stopReason));
const refused = (status: number, message: string, details?: Record<string, unknown>) =>
  Response.json({ type: "error", error: { type: "invalid_request_error", message, ...(details ? { details } : {}) }, request_id: "req_refus" },
    { status, headers: { "request-id": "req_refus" } });
const model = () => Response.json({ type: "model", id: CLAUDE_PRICES.model });
/** A stream that starts, then says nothing, or only « ping »: it ends when the request is stopped, as a real one would. */
const unfinished = (signal: AbortSignal, pulseMs?: number) => new Response(new ReadableStream<Uint8Array>({
  start(controller) {
    const say = (text: string) => controller.enqueue(new TextEncoder().encode(text));
    say(started);
    const pulse = pulseMs ? setInterval(() => say(event({ type: "ping" })), pulseMs) : undefined;
    signal.addEventListener("abort", () => { clearInterval(pulse); controller.error(signal.reason); }, { once: true });
  },
}), { headers: { "request-id": "req_silence" } });

type Sent = { url: string; init: RequestInit; key: string | null; body: Record<string, unknown> | null };
/** The model's description is given to every key; `reply` answers the requests, once `line` has carried their body. */
function fakeClaude(reply: (sent: Sent) => Response | Promise<Response> = () => whole(), check: (sent: Sent) => Response | Promise<Response> = model,
  line: (body: BodyInit, signal: AbortSignal) => Promise<string> = (body) => new Response(body).text()) {
  const checks: Sent[] = [];
  const sent: Sent[] = [];
  const fetch: ClaudeKeyDeps["fetch"] = async (url, init) => {
    const body = init.body ? JSON.parse(await line(init.body, init.signal!)) as Record<string, unknown> : null;
    const call = { url, init, key: new Headers(init.headers).get("x-api-key"), body };
    const isCheck = new URL(url).pathname.startsWith("/v1/models/");
    (isCheck ? checks : sent).push(call);
    return isCheck ? check(call) : reply(call);
  };
  return { fetch, checks, sent };
}

/** The Mac's Keychain, by account: the real encryption of the profile runs on top of it. */
function fakeKeychain() {
  const items = new Map<string, string>();
  const state = { locked: false };
  const done = (code: number, stdout = "") => ({ code, stdout, timedOut: false, spawnFailed: false });
  const run: SecurityRun = async (args, stdin) => {
    if (state.locked) return done(36);
    const written = /-a (\S+) .*-X ([0-9a-f]+)\n$/.exec(stdin ?? "");
    if (written) items.set(written[1], Buffer.from(written[2], "hex").toString("utf8"));
    if (args[0] === "-i") return done(0);
    const account = args[args.indexOf("-a") + 1];
    const value = items.get(account);
    if (value === undefined) return done(44);
    if (args[0] === "delete-generic-password") items.delete(account);
    return done(0, `${value}\n`);
  };
  return { store: createMacosProfileStore(run), items, state };
}

function setUp(provider = fakeClaude(), overrides: Partial<ClaudeKeyDeps> = {}) {
  const keychain = fakeKeychain();
  const access = createClaudeKeyAccess({ secretStore: () => keychain.store, fetch: provider.fetch, now: () => NOW,
    installationId: async () => `urn:uuid:${INSTALLATION}`, directory: () => directory, ...overrides });
  return { access, keychain, provider };
}

async function saved(access: ReturnType<typeof createClaudeKeyAccess>, key = fictionalKey()) {
  const state = await access.save(OWNER, { key });
  if (state.status !== "saved") throw new Error("Expected a saved key.");
  return { key, connection: { id: state.connection.connectionId, version: state.connection.version }, state };
}

async function failure(promise: Promise<unknown>): Promise<ApiKeyError> {
  const error = await promise.then(() => null, (reason: unknown) => reason);
  if (error instanceof ApiKeyError) return error;
  throw new Error("Expected an ApiKeyError.", { cause: error });
}

const claudeFile = async () => {
  const name = (await readdir(directory)).find((entry) => entry.endsWith(".claude.json"));
  return name ? JSON.parse(await readFile(path.join(directory, name), "utf8")) as ClaudeKeyFile : null;
};
const accountOf = (version: number, provider = "anthropic") => `${INSTALLATION}:${OWNER.userId}:${OWNER.tenantId}:${provider}:v${version}`;

// ---------------------------------------------------------------------------

describe("the key of the profile", () => {
  it("is kept once Claude has described the model to it, encrypted, with only its end to show", async () => {
    const { access, keychain, provider } = setUp();
    expect(await access.state(OWNER)).toEqual({ status: "empty", placeLabel: "Sur ce Mac" });
    const { key, state } = await saved(access);
    expect(state.connection).toEqual({ connectionId: expect.any(String), version: 1, suffix: key.slice(-4), placeLabel: "Sur ce Mac",
      savedAt: NOW.toISOString(), lastUsedAt: null });
    expect(await access.state(OWNER)).toEqual(state);
    expect(provider.checks).toHaveLength(1);
    expect(provider.checks[0]).toMatchObject({ url: `https://api.anthropic.com/v1/models/${CLAUDE_PRICES.model}`, key, body: null,
      init: { method: "GET", redirect: "error", headers: { "x-api-key": key, "anthropic-version": "2026-10-21" } } });
    expect(provider.sent).toEqual([]);
    expect([...keychain.items.keys()]).toEqual([accountOf(1)]);
    expect(JSON.stringify([await claudeFile(), ...keychain.items.values()])).not.toContain(key);
  });

  it("does not leave the page when it is an administration key or an OpenAI key", async () => {
    const { access, provider } = setUp();
    for (const key of [`sk-ant-admin01-${"a".repeat(30)}`, `sk-proj-${"a".repeat(30)}`]) {
      expect(await failure(access.save(OWNER, { key }))).toMatchObject({ code: "AI_KEY_FORMAT", provider: "claude" });
    }
    expect(provider.checks).toEqual([]);
  });

  it.each([
    [() => refused(401, "invalid x-api-key"), "AI_KEY_REFUSED"],
    [() => refused(404, "model: inconnu"), "AI_KEY_MODEL_FORBIDDEN"],
    [() => refused(400, "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header."), "AI_KEY_WORKSPACE"],
    [() => refused(500, "Internal server error"), "AI_KEY_PROVIDER_FAILED"],
    [() => new Response("<html>"), "AI_KEY_PROVIDER_FAILED"],
    [() => Response.json({}), "AI_KEY_PROVIDER_FAILED"],
    // Both documented for this very question: the key or its organization is out of use, not the format of a request.
    [() => refused(400, "This organization has been disabled.", { error_code: "organization_on_hold" }), "AI_KEY_REFUSED"],
    [() => refused(400, "The creator of this key is no longer a member.", { error_code: "claude_code_key_creator_not_member" }), "AI_KEY_REFUSED"],
  ] as const)("is not kept when its check fails, and the one in service stays (%#: %s → %s)", async (check, code) => {
    let answer: () => Response = model;
    const { access } = setUp(fakeClaude(undefined, () => answer()));
    const { state } = await saved(access);
    answer = check;
    expect(await failure(access.save(OWNER, { key: fictionalKey() }))).toMatchObject({ code, costNanoUsd: 0, provider: "claude" });
    expect(await access.state(OWNER)).toEqual(state);
  });

  it("is not kept when its check stays without an answer for 15 seconds", async () => {
    let left!: (signal: AbortSignal) => void;
    const gone = new Promise<AbortSignal>((resolve) => { left = resolve; });
    const { access } = setUp(fakeClaude(undefined, ({ init }) => new Promise((_resolve, reject) => {
      const signal = init.signal!;
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      left(signal);
    })));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const result = failure(access.save(OWNER, { key: fictionalKey() }));
    const sentWith = await gone;
    await vi.advanceTimersByTimeAsync(14_000);
    expect(sentWith.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sentWith.aborted).toBe(true);
    expect(await result).toMatchObject({ code: "AI_KEY_PROVIDER_FAILED", costNanoUsd: 0 });
    expect(await access.state(OWNER)).toMatchObject({ status: "empty" });
  });

  it("is replaced under a new identity, and the encryption key of the previous one is deleted", async () => {
    const { access, keychain, provider } = setUp();
    const first = await saved(access);
    const second = await saved(access);
    expect(second.connection).toMatchObject({ version: 2 });
    expect(second.connection.id).not.toBe(first.connection.id);
    expect([...keychain.items.keys()]).toEqual([accountOf(2)]);
    expect(await failure(access.send(OWNER, first.connection, request, { beforeSend }))).toMatchObject({ code: "AI_KEY_CHANGED", costNanoUsd: 0 });
    await access.send(OWNER, second.connection, request, { beforeSend });
    expect(provider.sent.map((sent) => sent.key)).toEqual([second.key]);
  });

  it("stays in service when its replacement is interrupted, and what that one left is deleted later", async () => {
    let fails = false;
    let writes = 0;
    const { access, keychain, provider } = setUp(fakeClaude(), { writeFile: async (...args) => {
      // The candidate is announced, then encrypted: the write that would put it in service fails, and those that follow.
      if (fails && (writes += 1) > 1) throw new Error("disk full");
      await writeClaudeKeyFile(...args);
    } });
    const { key, connection, state } = await saved(access);
    fails = true;
    expect(await failure(access.save(OWNER, { key: fictionalKey() }))).toMatchObject({ code: "AI_KEY_UNEXPECTED" });
    expect(await access.state(OWNER)).toEqual(state);
    expect((await claudeFile())?.pending).toEqual([2]);
    fails = false;
    await access.send(OWNER, connection, request, { beforeSend });
    expect(provider.sent[0].key).toBe(key);
    expect(await claudeFile()).toMatchObject({ next_version: 3, pending: [], retired: [], connection: { version: 1 } });
    expect([...keychain.items.keys()]).toEqual([accountOf(1)]);
  });

  it("is not replaced by a page that did not see it change", async () => {
    let during: () => Promise<unknown> = async () => undefined;
    const provider = fakeClaude();
    const { access } = setUp({ ...provider, fetch: async (url, init) => { await during(); return provider.fetch(url, init); } });
    await saved(access);
    during = async () => { during = async () => undefined; await access.remove(OWNER); };
    expect(await failure(access.save(OWNER, { key: fictionalKey() }))).toMatchObject({ code: "AI_KEY_CHANGED_DURING_SAVE" });
    expect(await access.state(OWNER)).toMatchObject({ status: "empty" });
  });

  it("is out of use once removed, even while the Keychain is locked", async () => {
    const { access, keychain, provider } = setUp();
    const { connection } = await saved(access);
    keychain.state.locked = true;
    expect(await access.remove(OWNER)).toEqual({ status: "empty", placeLabel: "Sur ce Mac", notice: "Clé retirée de MergeOne : aucun nouvel appel "
      + "ne l’utilisera. Sa clé de chiffrement sera supprimée à la prochaine ouverture du Trousseau." });
    expect(await failure(access.send(OWNER, connection, request, { beforeSend }))).toMatchObject({ code: "AI_KEY_MISSING", costNanoUsd: 0 });
    keychain.state.locked = false;
    expect(await access.remove(OWNER)).toEqual({ status: "empty", placeLabel: "Sur ce Mac" });
    expect(keychain.items.size).toBe(0);
    expect(await claudeFile()).toEqual({ schema_version: 1, next_version: 2, pending: [], retired: [] });
    expect(provider.sent).toEqual([]);
  });

  it("never touches the OpenAI key of the same member", async () => {
    const { access, keychain } = setUp();
    const openAi = createOpenAiApiKeyAccess({ secretStore: () => keychain.store, now: () => NOW, installationId: async () => INSTALLATION,
      directory: () => directory, fetch: async () => Response.json({ data: [{ id: "gpt-6.1-terra" }] }) });
    await openAi.save(OWNER, { key: `sk-proj-${randomBytes(30).toString("base64url")}` });
    const [name] = await readdir(directory);
    const before = await readFile(path.join(directory, name));
    const held = keychain.items.get(accountOf(1, "openai"));
    await saved(access);
    expect(await readFile(path.join(directory, name))).toEqual(before);
    await access.remove(OWNER);
    expect(await readFile(path.join(directory, name))).toEqual(before);
    expect(held).toBeDefined();
    expect([...keychain.items]).toEqual([[accountOf(1, "openai"), held]]);
    expect(await openAi.state(OWNER)).toMatchObject({ status: "saved" });
  });

  it("says when it cannot be read: a damaged file, another installation's protection, no secret store", async () => {
    const { access } = setUp();
    await saved(access);
    const name = (await readdir(directory))[0];
    const content = await readFile(path.join(directory, name), "utf8");
    await writeFile(path.join(directory, name), "{");
    expect(await access.state(OWNER)).toMatchObject({ status: "empty", notice: expect.stringContaining("illisible") });
    await writeFile(path.join(directory, name), JSON.stringify({ ...JSON.parse(content), protection: "test1" }));
    expect(await access.state(OWNER)).toEqual({ status: "unavailable", message: expect.stringContaining("une autre protection") });
    expect(await failure(access.save(OWNER, { key: fictionalKey() }))).toMatchObject({ code: "AI_KEY_PROFILE_PROTECTION" });
    await rm(path.join(directory, name));
    const without = setUp(fakeClaude(), { secretStore: () => null }).access;
    expect(await without.state(OWNER)).toEqual({ status: "unavailable", message: expect.stringContaining("stockage chiffré") });
    expect(await failure(without.save(OWNER, { key: fictionalKey() }))).toMatchObject({ code: "AI_KEY_KEYCHAIN_UNAVAILABLE" });
  });

  it("is the member's own: the one of the server's environment is ignored", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", fictionalKey());
    const { access, provider } = setUp();
    expect(await access.state(OWNER)).toMatchObject({ status: "empty" });
    expect(await failure(access.send(OWNER, { id: "44444444-4444-4444-8444-444444444444", version: 1 }, request, { beforeSend })))
      .toMatchObject({ code: "AI_KEY_MISSING", costNanoUsd: 0 });
    const { key, connection } = await saved(access);
    await access.send(OWNER, connection, request, { beforeSend });
    expect(provider.sent.map((sent) => sent.key)).toEqual([key]);
  });
});

describe("one request", () => {
  it("carries what the plan of the call says, and nothing else", async () => {
    const { access, provider } = setUp();
    const { key, connection } = await saved(access);
    const reply = await access.send(OWNER, connection, request, { beforeSend });
    expect(reply).toEqual({ text: "{\"reseau\":\"EU\"}", outcome: "complete", costNanoUsd: COST, tokens: 6_800, model: CLAUDE_PRICES.model, requestId: "req_reponse" });
    expect(provider.sent).toHaveLength(1);
    const [{ url, init, body }] = provider.sent;
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    expect(init.headers).toEqual({ "x-api-key": key, "anthropic-version": "2026-10-21", "content-type": "application/json",
      "content-length": String(Buffer.byteLength(JSON.stringify(body))) });
    expect(body).toEqual({
      model: CLAUDE_PRICES.model, max_tokens: 32_000, stream: true, system: PROMPT,
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: PICTURE }, transformations: { oversized_image: "error" } },
        { type: "text", text: "Légende inventée : « EU Ø 100 »" },
      ] }],
      output_config: { effort: "medium", format: { type: "json_schema", schema: request.schema } },
    });
    expect(await access.state(OWNER)).toMatchObject({ connection: { lastUsedAt: NOW.toISOString() } });
  });

  it("leaves after the caller's last word, and not at all when that word is no", async () => {
    const order: string[] = [];
    const { access, provider } = setUp(fakeClaude(() => { order.push("sent"); return whole(); }));
    const { connection } = await saved(access);
    await access.send(OWNER, connection, request, { beforeSend: async () => { order.push("asked"); } });
    expect(order).toEqual(["asked", "sent"]);
    const no = new Error("Lecture fermée entre-temps.");
    await expect(access.send(OWNER, connection, request, { beforeSend: async () => { throw no; } })).rejects.toBe(no);
    expect(provider.sent).toHaveLength(1);
  });

  it("does not leave with another version of the key, nor when it is replaced or removed during that last word", async () => {
    const { access, provider } = setUp();
    let { connection } = await saved(access);
    expect(await failure(access.send(OWNER, { ...connection, version: connection.version + 1 }, request, { beforeSend }))).toMatchObject({ code: "AI_KEY_CHANGED" });
    expect(await failure(access.send(OWNER, connection, request, { beforeSend: async () => { ({ connection } = await saved(access)); } })))
      .toMatchObject({ code: "AI_KEY_CHANGED", costNanoUsd: 0 });
    expect(await failure(access.send(OWNER, connection, request, { beforeSend: async () => { await access.remove(OWNER); } })))
      .toMatchObject({ code: "AI_KEY_MISSING", costNanoUsd: 0 });
    expect(provider.sent).toEqual([]);
  });

  it.each([
    ["too heavy", { data: "A".repeat(10_000_001) }], ["too long", { width: 2_577, height: 28 }], ["too long, upright", { width: 28, height: 3_001 }],
    ["too large as a whole", { width: 2_576, height: 1_457 }],
  ])("does not leave with a picture %s", async (_name, size) => {
    const { access, provider } = setUp();
    const { connection } = await saved(access);
    const asked = vi.fn(beforeSend);
    expect(await failure(access.send(OWNER, connection, { ...request, parts: [{ ...picture, ...size }] }, { beforeSend: asked })))
      .toMatchObject({ code: "AI_KEY_REQUEST_REJECTED", costNanoUsd: 0 });
    expect(asked).not.toHaveBeenCalled();
    expect(provider.sent).toEqual([]);
  });

  it.each([
    ["end_turn", "complete"], ["max_tokens", "cut"], ["model_context_window_exceeded", "cut"], ["refusal", "refused"],
    ["schema_enforcement_failed", "invalid"], ["stop_sequence", "invalid"], ["tool_use", "invalid"], ["pause_turn", "invalid"], ["une_nouveaute", "invalid"],
  ])("ended by « %s » is %s, and priced", async (stopReason, outcome) => {
    const { access } = setUp(fakeClaude(() => whole(undefined, stopReason)));
    const { connection } = await saved(access);
    expect(await access.send(OWNER, connection, request, { beforeSend })).toMatchObject({ outcome, costNanoUsd: COST, tokens: 6_800,
      text: outcome === "complete" ? "{\"reseau\":\"EU\"}" : "" });
  });

  it.each([
    [401, "invalid x-api-key", "AI_KEY_REFUSED"],
    [402, "Your credit balance is too low", "AI_KEY_SPEND_LIMIT"],
    [403, "The account linked to this API key does not have permission for this endpoint.", "AI_KEY_MODEL_FORBIDDEN"],
    [404, "model: inconnu", "AI_KEY_MODEL_FORBIDDEN"],
    [400, "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.", "AI_KEY_SPEND_LIMIT"],
    [400, "You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.", "AI_KEY_SPEND_LIMIT"],
    [429, "You have reached your API usage limits: your organization has crossed its monthly API usage threshold.", "AI_KEY_SPEND_LIMIT"],
    [429, "This request would exceed your organization's rate limit.", "AI_KEY_RATE_LIMITED"],
    [529, "Overloaded", "AI_KEY_RATE_LIMITED"],
    [400, "In order to access this model, your organization or workspace must have data retention enabled.", "AI_KEY_RETENTION"],
    [400, "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header.", "AI_KEY_WORKSPACE"],
    [400, "output_config.format.schema: nullable is not supported", "AI_KEY_REQUEST_REJECTED"],
    [409, "The request conflicts with the current state of a resource.", "AI_KEY_REQUEST_REJECTED"],
    [413, "Request exceeds the maximum allowed number of bytes", "AI_KEY_REQUEST_REJECTED"],
  ] as const)("refused with %i « %s » is %s, not billed and not resent", async (status, message, code) => {
    const { access, provider } = setUp(fakeClaude(() => refused(status, message)));
    const { connection } = await saved(access);
    expect(await failure(access.send(OWNER, connection, request, { beforeSend }))).toMatchObject({ code, provider: "claude", costNanoUsd: 0,
      providerStatus: status, requestId: "req_refus" });
    expect(provider.sent).toHaveLength(1);
  });

  it("recognises the monthly limit by its code, whatever the words, and a refusal without a body by its status", async () => {
    const replies = [refused(429, "Limite atteinte.", { error_code: "enforced_spend_limit_reached" }), new Response("<html>", { status: 401 })];
    const { access } = setUp(fakeClaude(() => replies.shift()!));
    const { connection } = await saved(access);
    expect(await failure(access.send(OWNER, connection, request, { beforeSend }))).toMatchObject({ code: "AI_KEY_SPEND_LIMIT" });
    expect(await failure(access.send(OWNER, connection, request, { beforeSend }))).toMatchObject({ code: "AI_KEY_REFUSED", requestId: null });
  });

  it.each([
    ["an internal error", () => refused(500, "Internal server error")],
    ["a timeout of the provider", () => refused(504, "Request timed out")],
    ["a status Claude does not document", () => refused(408, "Request timed out")],
    ["a failure in between", () => new Response("bad gateway", { status: 502 })],
    ["a stream that stops short", () => answered(started + said("{\"reseau\":"))],
    ["an error in the stream", () => answered(started + event({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }))],
    ["an answer without end", () => answered(started + said("x".repeat(9 * 1024 * 1024)) + ended("end_turn"))],
    ["a connection that breaks", () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket"), { code: "ECONNRESET" }) }); }],
    ["a route that drops once it has left", () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("read"), { code: "EHOSTUNREACH", syscall: "read" }) }); }],
  ])("lost by %s has an unknown cost, and is not resent", async (_name, reply) => {
    const { access, provider } = setUp(fakeClaude(reply));
    const { connection } = await saved(access);
    expect(await failure(access.send(OWNER, connection, request, { beforeSend }))).toMatchObject({ code: "AI_KEY_RESPONSE_LOST", costNanoUsd: null, provider: "claude" });
    expect(provider.sent).toHaveLength(1);
    expect(await access.state(OWNER)).toMatchObject({ connection: { lastUsedAt: NOW.toISOString() } });
  });

  it.each([
    ["ENOTFOUND", "getaddrinfo"], ["EAI_AGAIN", "getaddrinfo"], ["ECONNREFUSED", "connect"], ["ENETUNREACH", "connect"], ["EHOSTUNREACH", "connect"],
    ["ECONNREFUSED", undefined], ["UND_ERR_CONNECT_TIMEOUT", undefined],
  ])("that cannot reach Claude (%s, %s) was not sent", async (code, syscall) => {
    const { access } = setUp(fakeClaude(() => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect"), { code, syscall }) }); }));
    const { connection } = await saved(access);
    expect(await failure(access.send(OWNER, connection, request, { beforeSend }))).toMatchObject({ code: "AI_KEY_UNREACHABLE", costNanoUsd: 0 });
    expect(await access.state(OWNER)).toMatchObject({ connection: { lastUsedAt: null } });
  });

  /** A request that has left for a provider that never ends its answer, with the clock in hand. */
  async function leave(options: { signal?: AbortSignal; pulseMs?: number; mute?: boolean } = {}) {
    let left!: (signal: AbortSignal) => void;
    const gone = new Promise<AbortSignal>((resolve) => { left = resolve; });
    const { access, provider } = setUp(fakeClaude(({ init }) => {
      const signal = init.signal!;
      left(signal);
      return options.mute ? new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(signal.reason), { once: true }); })
        : unfinished(signal, options.pulseMs);
    }));
    const { connection } = await saved(access);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const result = failure(access.send(OWNER, connection, request, { beforeSend, signal: options.signal }));
    return { result, sentWith: await gone, provider };
  }

  it.each([
    ["four minutes without a first word", 239_000, { mute: true }],
    ["four minutes of silence in its stream", 239_000, {}],
    ["twelve minutes, however alive its stream", 719_000, { pulseMs: 30_000 }],
  ])("is given up after %s", async (_name, justBefore, options) => {
    const { result, sentWith, provider } = await leave(options);
    await vi.advanceTimersByTimeAsync(justBefore);
    expect(sentWith.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sentWith.aborted).toBe(true);
    expect(await result).toMatchObject({ code: "AI_KEY_RESPONSE_LOST", costNanoUsd: null });
    expect(provider.sent).toHaveLength(1);
  });

  it("is not given up while a slow line still carries it, and leaves no clock running behind it", async () => {
    const read: Uint8Array[] = [];
    const { access } = setUp(fakeClaude(undefined, undefined, async (body, signal) => {
      for await (const piece of new Response(body).body!) {
        read.push(piece);
        await vi.advanceTimersByTimeAsync(200_000);
        signal.throwIfAborted();
      }
      return Buffer.concat(read).toString("utf8");
    }));
    const { connection } = await saved(access);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Three pieces of 64 KB, 200 s each: ten minutes in all.
    const heavy = { ...request, parts: [{ ...picture, data: "A".repeat(150_000) }] };
    expect(await access.send(OWNER, connection, heavy, { beforeSend })).toMatchObject({ outcome: "complete" });
    expect(read).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("interrupted by its caller costs nothing before it leaves, and an unknown amount after", async () => {
    const early = new AbortController();
    const { access, provider } = setUp();
    const { connection } = await saved(access);
    expect(await failure(access.send(OWNER, connection, request, { beforeSend: async () => early.abort(), signal: early.signal })))
      .toMatchObject({ code: "AI_KEY_UNEXPECTED", costNanoUsd: 0 });
    expect(provider.sent).toEqual([]);
    const late = new AbortController();
    const { result } = await leave({ signal: late.signal });
    late.abort();
    expect(await result).toMatchObject({ code: "AI_KEY_RESPONSE_LOST", costNanoUsd: null });
  });
});

describe("what leaves the adapter", () => {
  it("never holds the key, even when Claude repeats it, escaped or not", async () => {
    const key = fictionalKey();
    const escaped = key.replace("sk-", "sk\\u002d");
    const { access } = setUp(fakeClaude(() => new Response(started.replace(CLAUDE_PRICES.model, key) + said(`{"reseau":"EU ${key}","note":"${escaped}"}`) + ended("end_turn"),
      { headers: { "request-id": key } })));
    const { connection } = await saved(access, key);
    const reply = await access.send(OWNER, connection, request, { beforeSend });
    expect(reply).toMatchObject({ outcome: "complete", text: "{\"reseau\":\"EU [clé masquée]\",\"note\":\"[clé masquée]\"}", requestId: null, model: CLAUDE_PRICES.model });
  });

  it("never holds the key, even nested deeper than an answer is masked value by value", async () => {
    const key = fictionalKey();
    const { access } = setUp(fakeClaude(() => whole(`${"[".repeat(40)}"x${key}"${"]".repeat(40)}`)));
    const { connection } = await saved(access, key);
    expect((await access.send(OWNER, connection, request, { beforeSend })).text).toBe(`${"[".repeat(40)}"x[clé masquée]"${"]".repeat(40)}`);
  });

  it("keeps the words of a plan that only look like a credential, as with an OpenAI key", async () => {
    const text = "{\"pourquoi\":\"Support Bearer bracket DN20\"}";
    const { access } = setUp(fakeClaude(() => whole(text)));
    const { connection } = await saved(access);
    expect(await access.send(OWNER, connection, request, { beforeSend })).toMatchObject({ outcome: "complete", text });
  });

  it("keeps nothing of an answer that is not JSON, but its cost", async () => {
    const { access } = setUp(fakeClaude(() => whole("Voici la réponse.")));
    const { connection } = await saved(access);
    expect(await access.send(OWNER, connection, request, { beforeSend })).toMatchObject({ outcome: "invalid", text: "", costNanoUsd: COST });
  });

  it("logs the figures of a request, and none of its words", async () => {
    const replies = [whole("{\"reseau\":\"réponse inventée\"}"), refused(400, "messages.0: phrase du fournisseur"), answered(started)];
    const { access } = setUp(fakeClaude(() => replies.shift()!));
    const { key, connection } = await saved(access);
    await access.send(OWNER, connection, request, { beforeSend });
    const failures = [await failure(access.send(OWNER, connection, request, { beforeSend })), await failure(access.send(OWNER, connection, request, { beforeSend }))];
    expect(logged()).toEqual([
      ["[ai-access] Claude answered", { outcome: "complete", status: 200, requestId: "req_reponse", model: CLAUDE_PRICES.model, tokens: 6_800, costNanoUsd: COST, durationMs: expect.any(Number) }],
      ["[ai-access] Claude request failed", { code: "AI_KEY_REQUEST_REJECTED", status: 400, requestId: "req_refus", model: CLAUDE_PRICES.model, costNanoUsd: 0, durationMs: expect.any(Number) }],
      ["[ai-access] Claude request failed", { code: "AI_KEY_RESPONSE_LOST", status: 200, requestId: "req_reponse", model: CLAUDE_PRICES.model, costNanoUsd: null, durationMs: expect.any(Number) }],
    ]);
    const shown = JSON.stringify([logged(), failures, failures.map((error) => [error.stack, error.cause])]);
    for (const secret of [key, key.slice(-4), PROMPT, PICTURE, "réponse inventée", "phrase du fournisseur"]) expect(shown).not.toContain(secret);
  });

  it("records a cost above the announced bound as it is, and says so", async () => {
    const outputTokens = 40_000;
    const { access } = setUp(fakeClaude(() => answered(started + said("{}") + ended("end_turn", outputTokens))));
    const { connection } = await saved(access);
    const reply = await access.send(OWNER, connection, request, { beforeSend });
    const costNanoUsd = costOfClaudeUsage({ input: 6_000, cacheRead: 0, cacheWrite: 0, output: outputTokens, region: "global" });
    expect(reply.costNanoUsd).toBe(costNanoUsd);
    expect(costNanoUsd).toBeGreaterThan(boundClaudeRequest(request));
    expect(logged()).toEqual([["[ai-access] Claude cost more than its bound", expect.objectContaining({ costNanoUsd, boundNanoUsd: boundClaudeRequest(request) })]]);
  });
});

// The rest rests on how Node reports a failed connection: a real socket, on this machine only.
describe("over a real connection", () => {
  let server: Server;
  let answer: (response: ServerResponse) => void;
  let origin: string;
  let received: number;
  beforeEach(async () => {
    received = 0;
    server = createServer((incoming, response) => { incoming.resume().on("end", () => { received += 1; answer(response); }); });
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => { server.closeAllConnections(); server.close(); });

  const loopback = (more: object = {}) => setUp({ ...fakeClaude(), fetch: async (url, init) => (url.includes("/v1/models/") ? model()
    : realFetch(url.replace("https://api.anthropic.com", origin), { ...init, ...more })) });

  it("reads an answer, and gives up one whose connection breaks midway or that redirects", async () => {
    const { access } = loopback();
    const { connection } = await saved(access);
    const send = () => access.send(OWNER, connection, request, { beforeSend });
    answer = (response) => { response.write(started); response.end(said("{\"reseau\":\"EU\"}") + ended("end_turn")); };
    expect(await send()).toMatchObject({ outcome: "complete", text: "{\"reseau\":\"EU\"}" });
    answer = (response) => { response.write(started, () => response.destroy()); };
    expect(await failure(send())).toMatchObject({ code: "AI_KEY_RESPONSE_LOST", costNanoUsd: null });
    answer = (response) => { response.writeHead(302, { location: `${origin}/ailleurs` }).end(); };
    expect(await failure(send())).toMatchObject({ code: "AI_KEY_RESPONSE_LOST" });
  });

  it("closes the connection once the message has stopped, even if Claude keeps it open", async () => {
    const { access } = loopback();
    const { connection } = await saved(access);
    const closed = new Promise<void>((resolve) => {
      answer = (response) => { response.on("close", resolve).write(started + said("{}") + ended("end_turn")); };
    });
    expect(await access.send(OWNER, connection, request, { beforeSend })).toMatchObject({ outcome: "complete" });
    await closed;
  });

  it("sends a request once even when told it reached the wrong server (421), where Node would send a text again", async () => {
    const { access } = loopback();
    const { connection } = await saved(access);
    answer = (response) => { response.writeHead(421).end(); };
    expect(await failure(access.send(OWNER, connection, request, { beforeSend }))).toMatchObject({ code: "AI_KEY_RESPONSE_LOST", providerStatus: 421 });
    expect(received).toBe(1);
  });

  it("reads over HTTP/2 a refusal that comes before the end of heavy pictures, and stops sending them", async () => {
    let bytes = 0;
    let gone!: () => void;
    const closed = new Promise<void>((resolve) => { gone = resolve; });
    const http2 = createHttp2Server();
    http2.on("stream", (stream: ServerHttp2Stream) => {
      stream.on("data", (chunk: Buffer) => { bytes += chunk.length; }).on("error", () => undefined).on("close", gone);
      stream.respond({ ":status": 401 });
      stream.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
    });
    await new Promise<void>((resolve) => { http2.listen(0, "127.0.0.1", resolve); });
    origin = `http://127.0.0.1:${(http2.address() as AddressInfo).port}`;
    // Node chooses HTTP/2 by itself over TLS; without a certificate it must be asked, on a dispatcher of its own kind.
    const { constructor: Dispatcher } = (globalThis as unknown as Record<symbol, { constructor: new (options: object) => { destroy(): Promise<void> } }>)[
      Symbol.for("undici.globalDispatcher.2")];
    const dispatcher = new Dispatcher({ allowH2: true, useH2c: true });
    try {
      const { access } = loopback({ dispatcher });
      const { connection } = await saved(access);
      const heavy = { ...request, parts: Array.from({ length: 3 }, () => ({ ...picture, data: "A".repeat(8_000_000) })) };
      expect(await failure(access.send(OWNER, connection, heavy, { beforeSend }))).toMatchObject({ code: "AI_KEY_REFUSED", costNanoUsd: 0 });
      await closed;
      expect(bytes).toBeLessThan(24_000_000);
    } finally {
      await dispatcher.destroy();
      http2.close();
    }
  });

  it("knows that a refused connection sent nothing", async () => {
    const { access } = loopback();
    const { connection } = await saved(access);
    await new Promise((resolve) => { server.close(resolve); });
    expect(await failure(access.send(OWNER, connection, request, { beforeSend }))).toMatchObject({ code: "AI_KEY_UNREACHABLE", costNanoUsd: 0 });
  });
});
