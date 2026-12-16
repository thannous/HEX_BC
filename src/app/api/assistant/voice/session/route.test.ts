import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { DEFAULT_AI_CEILINGS } from "@/lib/ai/request-ceilings";
import { ApiKeySecret } from "@/lib/ai/access/api-key-secret";
import { writeAiAccessFile } from "@/lib/ai/access/api-key-store";
import { createOpenAiApiKeyAccess } from "@/lib/ai/access/openai-api";
import type { AssistantDocumentLedger } from "@/lib/assistant/document-citations";
import { assertDocumentBudget } from "@/lib/assistant/document-reading";
import { AssistantToolResult } from "@/lib/assistant/loop";
import { VOICE_RESERVATION_MS } from "@/lib/assistant/voice-reservation";
import { VOICE_PLAN_UNAVAILABLE, VOICE_START_MAX_BYTES, VOICE_UPDATE_MAX_BYTES, voiceCloseUnconfirmed } from "@/lib/assistant/voice-contract";
import {
  ASSISTANT_MATERIAL_DRAFT_BLOCKED, ASSISTANT_MATERIAL_DRAFT_MAX_LINES, ASSISTANT_MATERIAL_DRAFT_VIEW_ARTICLE_MAX,
  ASSISTANT_MATERIAL_DRAFT_VIEW_LINE_ID_MAX,
} from "@/lib/assistant/workflow-contract";
import { ASSISTANT_HISTORY_LIMIT, ASSISTANT_HISTORY_MESSAGE_LIMIT } from "@/lib/assistant/session-context";
import { forbidden, notFound, unauthorized } from "@/lib/http/api-response";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(), project: vi.fn(), thread: vi.fn(), access: vi.fn(), plan: vi.fn(), key: vi.fn(), run: vi.fn(), readDocument: vi.fn(), readLine: vi.fn(),
  readCctp: vi.fn(), prepareMaterial: vi.fn(), correctMaterial: vi.fn(), takeoffRight: vi.fn(), directory: "",
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "127.0.0.1:3000" }) }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: mocks.authenticate }));
vi.mock("@/lib/assistant/threads-server", () => ({ requireAssistantProject: mocks.project, readAssistantThread: mocks.thread }));
// The affaire's reads check the member's rights on the affaire through the same access as its conversation.
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: mocks.project, affaireOwnerFilter: vi.fn() }));
vi.mock("@/lib/assistant/conversation", async (original) => ({
  ...await original<object>(), resolveAssistantAccess: mocks.access,
}));
vi.mock("@/lib/ai/chatgpt-local-auth", async (original) => ({
  ...await original<object>(), getLocalChatGptCredential: mocks.plan,
}));
vi.mock("@/lib/ai/access/openai-api", async (original) => ({
  ...await original<object>(), openAiApiKeyAccess: mocks.key,
}));
vi.mock("@/lib/ai/chatgpt-local-store", async (original) => ({
  ...await original<object>(), localChatGptDirectory: async () => mocks.directory,
}));
vi.mock("@/lib/assistant/workflow-server", () => ({
  readAssistantCctpReview: mocks.readCctp,
  prepareAssistantMaterialDraft: mocks.prepareMaterial,
  prepareAssistantMaterialCorrection: mocks.correctMaterial,
}));
vi.mock("@/lib/assistant/takeoff-review-server", () => ({ readAssistantTakeoffRight: mocks.takeoffRight, readAssistantTakeoffGaps: vi.fn() }));
vi.mock("@/lib/assistant/tools", () => ({
  buildAssistantTools: (scope: { projectId: string; documents: AssistantDocumentLedger }) => [{
    name: "comparer_devis", activity: "Comparaison de deux devis", description: "Compare deux devis.",
    input: z.object({ versionId: z.uuid() }).strict(),
    run: (args: unknown) => mocks.run(scope.projectId, args),
  }, {
    name: "lire_piece", activity: "Lecture de document", description: "Lit une plage de pages.",
    input: z.object({ from: z.number().int() }).strict(),
    run: ({ from }: { from: number }) => mocks.readDocument(scope.documents, from),
  }, {
    name: "lire_ligne_devis", activity: "Lecture du calcul d’une ligne", description: "Lit une ligne enregistrée.",
    input: z.object({ versionId: z.uuid(), lineId: z.uuid() }).strict(),
    run: (args: unknown) => mocks.readLine(scope.projectId, args),
  }],
}));

import { DELETE, GET, PATCH, POST } from "./route";

const owner = { userId: "662548ea-a072-4423-87a2-132bfea2ff42", tenantId: "1da9d63b-ce30-4328-a863-f1926990ee50" };
const projectId = "6d55a2a1-bdb0-4a9b-804d-7cbf5948e236";
const threadId = "419f1fd6-913b-470d-b2ff-be9c9ec9ffa2";
const versionId = "775791de-d203-4270-8fb1-faf5357ba8dc";
const connectionId = "2aefa93d-26ab-45ad-8ebe-6d2168cbd781";
const model = "gpt-6.2-astra";
const providerId = "live_fixture";
const bearer = "fixture-private-bearer";
const settings = { source: "chatgpt_plan", model, effort: "high" };
const member = { ...owner, tenantRole: "engineer", supabase: {} };
const access = { context: member, project: { id: projectId, name: "Affaire fictive", reference: null, client_name: null } };
/** The affaire's own page, or one of its screens, with its conversation. */
const affaireOn = (screen: { screen: "affaire" | "estimate_editor" | "takeoff_review"; versionId?: string }) => ({ kind: "project", projectId, screen });
const start = {
  ...owner, scope: { context: affaireOn({ screen: "affaire" }), conversation: { projectId, threadId } },
  history: [], aiSettings: settings, sdp: "v=0 offer",
};
const sent: Array<{ path: string; body: Record<string, unknown>; bearer: string | null }> = [];
const fetcher = vi.fn<typeof fetch>();
const sockets: Socket[] = [];

class Socket extends EventTarget {
  static OPEN = 1;
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  constructor(readonly url: string, readonly options: { headers: Record<string, string> }) {
    super();
    sockets.push(this);
    queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event("open")); });
  }
  send(raw: string) {
    const event = JSON.parse(raw);
    this.sent.push(event);
    if (event.type === "session.close") queueMicrotask(() => this.receive({
      type: "session.closed", session: { id: providerId }, usage: { seconds: 4 },
    }));
  }
  close() { this.readyState = 3; }
  receive(event: unknown) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) })); }
}

const liveReply = (sdp = "v=0 answer") => Response.json({
  session: { id: providerId, extra: bearer }, transport: { type: "webrtc", sdp },
}, { status: 201 });
const terminal = {
  type: "response.completed", response: {
    id: "resp_fixture", status: "completed", model, service_tier: "default", output: [],
    usage: { input_tokens: 10_000, output_tokens: 1_000 },
  },
};
const stream = (...events: unknown[]) => new Response([...events, terminal].map((event) =>
  "data: " + JSON.stringify(event) + "\n\n").join(""), { headers: { "content-type": "text/event-stream" } });
const say = (delta: string) => ({ type: "response.output_text.delta", delta });
const tool = (name: string, args: unknown, id = "read_1") => ({
  type: "response.output_item.done", item: { type: "function_call", call_id: id, name, arguments: JSON.stringify(args) },
});

let active: string | undefined;
let respond: (body: Record<string, unknown>) => Response;
let count: () => number;
function request(body: unknown, host = "127.0.0.1:3000", method = "POST", origin = "http://127.0.0.1:3000", query = "") {
  return new Request(`http://${host}/api/assistant/voice/session${query}`, {
    method, headers: { host, origin, "content-type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body),
  });
}

beforeEach(async () => {
  vi.resetAllMocks();
  mocks.directory = await mkdtemp(path.join(tmpdir(), "assistant-voice-test-"));
  vi.stubEnv("MERGEONE_ASSISTANT", "1");
  vi.stubEnv("PORT", "3000");
  vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "1");
  vi.stubEnv("CI", "");
  vi.stubEnv("VERCEL", "");
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("fetch", fetcher);
  sockets.length = 0;
  sent.length = 0;
  mocks.authenticate.mockResolvedValue(member);
  mocks.project.mockResolvedValue(access);
  mocks.thread.mockResolvedValue({
    ...access, messages: [
      { role: "user", content: "Compare les versions précédentes.", status: "complete" },
      { role: "assistant", content: "La V2 dépasse la V1.", status: "complete" },
    ],
  });
  mocks.access.mockResolvedValue({
    source: "chatgpt_plan", preferences: { model, reasoningEffort: "high" }, connection: { profileId: "fixture-plan" },
  });
  mocks.plan.mockResolvedValue({ accessToken: bearer });
  respond = () => stream(say("L’écart est de 2 140 euros HT."));
  count = () => 10_000;
  fetcher.mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body));
    sent.push({ path, body, bearer: new Headers(init?.headers).get("authorization") });
    if (path.endsWith("/live/sessions")) return liveReply();
    if (path.endsWith("/input_tokens")) return Response.json({ input_tokens: count() });
    if (path.endsWith("/responses")) return respond(body);
    throw new Error("Unexpected request");
  });
});

afterEach(async () => {
  if (active) {
    mocks.authenticate.mockResolvedValue(member);
    await DELETE(request({ id: active }, undefined, "DELETE"));
    active = undefined;
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(mocks.directory, { recursive: true, force: true });
});

async function open(payload: unknown = start) {
  const response = await POST(request(payload));
  const body = await response.json();
  active = body.data?.id ?? active;
  return { response, body };
}

async function question(text = "De combien la V4 dépasse-t-elle la V3 ?", turn = 1, whileTranscribing?: () => Promise<void>) {
  const socket = sockets[0]!;
  const id = turn === 1 ? "delegation_a" : "delegation_" + turn;
  const offset = turn * 2_000;
  const transcript = () => socket.receive({ type: "session.input_transcript.delta", delta: text, end_ms: offset });
  if (!whileTranscribing) transcript();
  socket.receive({ type: "session.delegation.created", delegation: { target: "client", id }, offset_ms: offset + 10 });
  if (whileTranscribing) {
    await whileTranscribing();
    transcript();
  }
  return vi.waitFor(() => {
    const result = socket.sent.find(({ type, delegation_id }) => type === "session.commentary.append" && delegation_id === id);
    expect(result).toBeDefined();
    return result;
  }, { timeout: 2_000 });
}

async function personalKey(payload: Record<string, unknown> = start, assistantMessage = DEFAULT_AI_CEILINGS.assistantMessage,
  profile: "saved" | "mismatch" | "legacy" = "saved") {
  const secret = ApiKeySecret.parseOpenAi(`sk-proj-${randomBytes(30).toString("base64url")}`);
  const now = new Date();
  const suffix = profile === "mismatch" ? (secret.suffix === "AAAA" ? "BBBB" : "AAAA") : secret.suffix;
  const read = vi.fn(async () => secret);
  await writeAiAccessFile(mocks.directory, owner, {
    schema_version: 1, next_version: 2, pending: [], retired: [],
    ceiling_euro_cents: { ...DEFAULT_AI_CEILINGS, assistantMessage },
    connections: { openai: {
      provider: "openai", connection_id: connectionId, version: 1, suffix, verification: "models_listed",
      models: [model], saved_at: now.toISOString(), last_test: null, last_used_at: null,
    } },
  });
  const service = createOpenAiApiKeyAccess({
    directory: () => mocks.directory, installationId: async () => "urn:uuid:33333333-3333-4333-8333-333333333333",
    fetch: (url, init) => fetcher(url, init),
    secretStore: () => ({
      kind: "e2e-memory", profileTag: profile === "legacy" ? "test1" : undefined, placeLabel: "Test", read, write: vi.fn(), remove: vi.fn(),
    }),
  });
  mocks.key.mockReturnValue(service);
  // The page sends a ceiling offer. Resolve the real connection before checking the saved profile key.
  const source = await service.state(owner);
  const offerId = source.status === "saved" ? source.connection.offerId : source.status === "empty" ? source.offerId : null;
  if (!offerId) throw new Error("Missing test offer");
  expect(offerId).not.toBe(connectionId);
  const conversation = await vi.importActual<typeof import("@/lib/assistant/conversation")>("@/lib/assistant/conversation");
  mocks.access.mockImplementationOnce(conversation.resolveAssistantAccess);
  const result = await open({ ...payload, aiSettings: { ...settings, source: "personal_api_key", connectionId: offerId } });
  return { ...result, read };
}

it.each([
  ["legacy", "AI_KEY_PROFILE_REQUIRED", 0],
  ["mismatch", "AI_KEY_PROFILE_MISMATCH", 1],
] as const)("refuses a %s profile key before opening voice and allows a manual retry", async (profile, code, reads) => {
  const { body, response, read } = await personalKey(start, undefined, profile);
  expect(response.status).toBe(409);
  expect(body.error).toMatchObject({ code, message: expect.stringContaining("Mon profil") });
  expect(read).toHaveBeenCalledTimes(reads);
  expect(JSON.stringify(body)).not.toMatch(/sk-proj-|AAAA|BBBB/);
  expect(fetcher).not.toHaveBeenCalled();
  expect(mocks.plan).not.toHaveBeenCalled();
  expect((await personalKey()).response.status).toBe(201);
  expect(sent.map(({ path }) => path)).toEqual(["/v1/live/sessions"]);
});

it("reads an affaire's conversation on the server, never from the browser, and only the member's own of the page's affaire", async () => {
  const history = [{ role: "user", content: "Historique inventé par la page." }];
  expect((await POST(request({ ...start, history }))).status).toBe(400);
  mocks.thread.mockRejectedValueOnce(notFound("Conversation introuvable."));
  expect((await POST(request(start))).status).toBe(404);
  const other = { ...start, scope: { ...start.scope, context: { kind: "project", projectId: versionId, screen: { screen: "affaire" } } } };
  expect((await POST(request(other))).status).toBe(409);
  expect(fetcher).not.toHaveBeenCalled();
});

it("applies feature, host, origin and login checks before reaching OpenAI", async () => {
  vi.stubEnv("MERGEONE_ASSISTANT", "0");
  expect((await POST(request(start))).status).toBe(404);
  vi.stubEnv("MERGEONE_ASSISTANT", "1");
  expect((await POST(request(start, "example.com"))).status).toBe(404);
  expect((await POST(request(start, undefined, "POST", "https://example.com"))).status).toBe(403);
  mocks.authenticate.mockRejectedValue(unauthorized("Connectez-vous."));
  expect((await POST(request(start))).status).toBe(401);
  expect(fetcher).not.toHaveBeenCalled();
});

it("accepts voice via the declared HTTPS proxy only with its scheme, port, origin and active member", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("MERGEONE_DEV_HOSTS", "example.test");
  vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS", "https://example.test:8443");
  const proxied = (host = "example.test:8443", origin = `https://${host}`, protocol = "https") => {
    const req = request(start, host, "POST", origin);
    req.headers.set("x-forwarded-host", host);
    if (protocol) req.headers.set("x-forwarded-proto", protocol);
    return req;
  };
  expect((await POST(proxied(undefined, undefined, ""))).status).toBe(404);
  expect((await POST(proxied("example.test:8444"))).status).toBe(404);
  expect((await POST(proxied("unknown.test:8443"))).status).toBe(404);
  expect((await POST(proxied(undefined, "https://other.test:8443"))).status).toBe(403);
  expect(mocks.authenticate).not.toHaveBeenCalled();
  mocks.authenticate.mockRejectedValueOnce(unauthorized("Connectez-vous."));
  expect((await POST(proxied())).status).toBe(401);
  expect(fetcher).not.toHaveBeenCalled();
  const response = await POST(proxied());
  expect(response.status).toBe(201);
  active = (await response.json()).data.id;
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("uses the plan bearer on both trusted connections and no browser command or calculator allowance", async () => {
  const { response, body } = await open();
  expect(response.status).toBe(201);
  expect(body.data).toEqual({ id: active, sdp: "v=0 answer", source: "chatgpt_plan" });
  expect(JSON.stringify(body)).not.toContain(bearer);
  expect(sent[0]).toMatchObject({
    path: "/v1/live/sessions", bearer: "Bearer " + bearer,
    body: { session: { store: false, delegation: { type: "client" }, client: { data_channel: { allowed_client_events: [] } } },
      transport: { type: "webrtc", sdp: start.sdp } },
  });
  expect(sockets[0]).toMatchObject({
    url: "wss://api.openai.com/v1/live/sessions/live_fixture/attach", options: { headers: { Authorization: "Bearer " + bearer } },
  });
  sockets[0]!.receive({ type: "response.event", event: tool("comparer_devis", { versionId }) });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(mocks.run).not.toHaveBeenCalled();
  expect(await question()).toMatchObject({ delegation_id: "delegation_a", content: "L’écart est de 2 140 euros HT." });
  expect(sent.map(({ path }) => path)).toEqual(["/v1/live/sessions", "/v1/responses"]);
  expect(sent[1]?.body).toMatchObject({ reasoning: { effort: "high" }, input: expect.arrayContaining([
    { role: "assistant", content: "La V2 dépasse la V1." },
  ]) });
  expect(mocks.key).not.toHaveBeenCalled();
  expect((await POST(request(start))).status).toBe(409);
  const ended = await DELETE(request({ id: active }, undefined, "DELETE"));
  expect(await ended.json()).toEqual({ ok: true, data: { status: "closed" } });
  expect(sockets[0]?.sent).toContainEqual({ type: "session.close" });
});

it("verifies live-owner rights, schema, tool scope and output before preparing the next backend call", async () => {
  await open();
  mocks.project.mockRejectedValueOnce(forbidden("Vous n’avez plus accès à cette affaire."));
  mocks.run.mockResolvedValue({ content: "é".repeat(27_000) });
  respond = (body) => {
    const outputs = (body.input as Array<{ type?: string }>).filter(({ type }) => type === "function_call_output");
    if (outputs.length) {
      expect(JSON.stringify(outputs)).toMatch(/Outil inconnu.*Arguments refusés.*plus accès.*trop volumineux/);
      return stream(say("La lecture a atteint sa limite."));
    }
    return stream(tool("effacer_devis", {}, "unknown"), tool("comparer_devis", {}, "invalid"),
      tool("comparer_devis", { versionId }, "denied"), tool("comparer_devis", { versionId }, "bounded"));
  };
  const events = await GET(request(null, undefined, "GET", undefined, "?id=" + active));
  const reader = events.body!.getReader();
  expect(await question()).toMatchObject({ content: "La lecture a atteint sa limite." });
  expect(mocks.run).toHaveBeenCalledExactlyOnceWith(projectId, { versionId });
  const activity = new TextDecoder().decode((await reader.read()).value);
  expect(activity).toContain('"type":"activity"');
  expect(activity).not.toContain(versionId);
  await reader.cancel();
});

it.each([
  { page: "Accueil", route: { kind: "home" } },
  { page: "Mon profil", route: { kind: "help" }, pageId: "profile" },
])("passes the current page $page to both voice models", async ({ page, route, pageId }) => {
  const opening = await personalKey({
    ...start, scope: { context: route }, ...(pageId ? { page: pageId } : {}),
  });
  expect(opening.response.status).toBe(201);
  expect(opening.body.data.source).toBe("personal_api_key");
  expect(sent[0]?.body).toMatchObject({
    session: { input: [{ role: "developer", content: [
      { type: "input_text", text: expect.stringContaining(`Page actuelle dans MergeOne : « ${page} »`) },
    ] }] },
  });
  const prompt = "Quel est le nom de cette page de MergeOne ?";
  respond = (body) => {
    const output = (body.input as Array<{ type?: string; output?: string }>).find(({ type }) => type === "function_call_output");
    if (!output) return stream(tool("lire_page_assistant", {}));
    const result = JSON.parse(output.output ?? "{}");
    return stream(say(`Vous êtes sur la page ${result.page}.`));
  };
  expect(await question(prompt)).toMatchObject({ content: `Vous êtes sur la page ${page}.` });
  expect(sent.find(({ path }) => path.endsWith("/responses"))?.body).toMatchObject({
    tools: expect.arrayContaining([expect.objectContaining({ name: "lire_page_assistant" })]),
    input: expect.arrayContaining([
      { role: "developer", content: expect.stringContaining(`Page actuelle dans MergeOne : « ${page} »`) },
      { role: "user", content: prompt },
    ]),
  });
});

it("reads the current estimate line on each delegated question and rejects a different version", async () => {
  const first = "6a292084-7f38-47c3-9bc5-ecf3b2fb3776";
  const second = "6a292084-7f38-47c3-9bc5-ecf3b2fb3777";
  const result = await open({ ...start, selectedLineId: first, scope: {
    ...start.scope, context: affaireOn({ screen: "estimate_editor", versionId }),
  } });
  expect(result.response.status).toBe(201);
  const updated = (lineId: string | null, revision: number, version = versionId) => PATCH(request({
    id: active, versionId: version, lineId, revision,
  }, undefined, "PATCH"));
  mocks.readLine.mockImplementation((_project, { lineId }) => ({
    total: lineId === first ? "40 € HT" : "70 € HT",
  }));
  respond = (body) => {
    const outputs = (body.input as Array<{ type?: string; output?: string }>).filter(({ type }) => type === "function_call_output");
    if (!outputs.length) {
      return stream(tool("lire_ligne_selectionnee", {}));
    }
    const result = JSON.parse(outputs.at(-1)?.output ?? "{}");
    return stream(say(result.total ?? result.erreur));
  };
  expect(await question("Et cette ligne ?", 1, async () => {
    expect((await updated(second, 2)).status).toBe(200);
  })).toMatchObject({ content: "40 € HT" });
  expect((await updated(first, 1)).status).toBe(200);
  expect((await updated(first, 3, connectionId)).status).toBe(409);
  expect(await question("Et celle-ci ?", 2)).toMatchObject({ content: "70 € HT" });
  expect((await updated(null, 3)).status).toBe(200);
  expect(await question("Et maintenant ?", 3)).toMatchObject({ content: "Sélectionnez une seule ligne dans le devis." });
  expect(mocks.readLine.mock.calls).toEqual([
    [projectId, { versionId, lineId: first }], [projectId, { versionId, lineId: second }],
  ]);
  expect(sent.filter(({ path }) => path.endsWith("/live/sessions"))).toHaveLength(1);
});

it("re-checks the active member once for a spoken « cette ligne »", async () => {
  const lineId = "6a292084-7f38-47c3-9bc5-ecf3b2fb3776";
  await open({ ...start, selectedLineId: lineId, scope: { ...start.scope, context: affaireOn({ screen: "estimate_editor", versionId }) } });
  mocks.readLine.mockResolvedValue({ total: "40 € HT" });
  respond = (body) => (body.input as Array<{ type?: string }>).some(({ type }) => type === "function_call_output")
    ? stream(say("40 € HT")) : stream(tool("lire_ligne_selectionnee", {}));
  mocks.authenticate.mockClear();
  expect(await question("Et cette ligne ?")).toMatchObject({ content: "40 € HT" });
  expect(mocks.readLine).toHaveBeenCalledExactlyOnceWith(projectId, { versionId, lineId });
  expect(mocks.authenticate).toHaveBeenCalledTimes(1);
});

async function displayedWorkflows() {
  const events = await GET(request(null, undefined, "GET", undefined, "?id=" + active));
  await DELETE(request({ id: active }, undefined, "DELETE"));
  return (await events.text()).split("\n").filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6))).filter((event) => event.type === "workflow")
    .map((event) => event.workflow);
}

// TI-745: a spoken « écarte-le » opens the confirmation on the item shown when the member spoke, never on the one the
// page shows once the answer arrives; the page refuses it then (takeoff-review-controller).
it("names, in a spoken preparation, the takeoff item shown when the question was asked", async () => {
  const first = "6a292084-7f38-47c3-9bc5-ecf3b2fb3780";
  const second = "6a292084-7f38-47c3-9bc5-ecf3b2fb3781";
  mocks.takeoffRight.mockResolvedValue(true);
  expect((await open({ ...start, page: "takeoff", takeoffItemId: first,
    scope: { ...start.scope, context: affaireOn({ screen: "takeoff_review" }) } })).response.status).toBe(201);
  const moved = (takeoffItemId: string | null, revision: number) => PATCH(request({ id: active, takeoffItemId, revision }, undefined, "PATCH"));
  respond = (body) => (body.input as Array<{ type?: string }>).some(({ type }) => type === "function_call_output")
    ? stream(say("La confirmation est demandée.")) : stream(tool("preparer_decision_poste", { geste: "ecarter", motif: "doublon" }));
  // The member moves to the next item while the question is being transcribed: it was asked on the first one.
  await question("Écarte-le, c’est un doublon.", 1, async () => {
    expect((await moved(second, 1)).status).toBe(200);
  });
  await question("Et celui-ci, c’est un doublon.", 2);
  const workflows = await displayedWorkflows();
  expect(workflows.map(({ action }) => action.itemId)).toEqual([first, second]);
  expect(workflows[0]).toEqual({ kind: "takeoff", projectId, action: { type: "prepare", gesture: "set_aside",
    prefill: { reason: "duplicate" }, itemId: first } });
});

it("binds a spoken marker to the displayed sheet even if another loads while transcribing, and ignores stale updates", async () => {
  const first = crypto.randomUUID(), second = crypto.randomUUID();
  mocks.takeoffRight.mockResolvedValue(false);
  expect((await open({ ...start, page: "takeoff", takeoffItemId: null, takeoffPlanRef: first,
    scope: { ...start.scope, context: affaireOn({ screen: "takeoff_review" }) } })).response.status).toBe(201);
  const moved = (takeoffPlanRef: string, revision: number) =>
    PATCH(request({ id: active, takeoffItemId: null, takeoffPlanRef, revision }, undefined, "PATCH"));
  respond = (body) => (body.input as Array<{ type?: string }>).some(({ type }) => type === "function_call_output")
    ? stream(say("Demande transmise à l’écran.")) : stream(tool("commander_plan_metre", { geste: "entourer", texte: "WC" }));
  await question("Entoure les toilettes.", 1, async () => {
    expect((await moved(second, 2)).status).toBe(200);
  });
  expect((await moved(first, 1)).status).toBe(200);
  // The next request begins on the new page. Switch again between its first words and the delegation.
  sockets[0]!.receive({ type: "session.input_transcript.delta", delta: "Entoure ", end_ms: 3_500 });
  expect((await moved(first, 3)).status).toBe(200);
  await question("les toilettes sur cette feuille.", 2);
  expect(await displayedWorkflows()).toEqual([first, second].map((repere) => ({
    kind: "takeoff", projectId, action: { type: "plan", repere, geste: "entourer", texte: "WC" },
  })));
});

it("refuses a takeoff item for a voice session that is not on the takeoff page", async () => {
  expect((await open()).response.status).toBe(201);
  const response = await PATCH(request({ id: active, takeoffItemId: "6a292084-7f38-47c3-9bc5-ecf3b2fb3780", revision: 1 }, undefined, "PATCH"));
  expect(response.status).toBe(409);
});

it("reads the CCTP for the pinned estimate and passes the physical citation to the browser", async () => {
  expect((await open({ ...start, scope: { ...start.scope, context: affaireOn({ screen: "estimate_editor", versionId }) } })).response.status).toBe(201);
  const report = { items: [{
    id: crypto.randomUUID(), prescription: "Calfeutrement",
    citation: { copyId: crypto.randomUUID(), page: 3, excerpt: "Calfeutrer les réservations.", fileName: "CCTP.pdf" },
  }], nextAfterId: null, canDecide: true };
  mocks.readCctp.mockResolvedValue(report);
  const toolArgs = { ouvrirPremiere: true };
  respond = (body) => {
    const output = (body.input as Array<{ type?: string; output?: string }>).find(({ type }) => type === "function_call_output");
    if (!output) return stream(tool("revoir_exigences_cctp", toolArgs));
    const { items } = JSON.parse(output.output ?? "{}");
    return stream(say(items.map(({ prescription, citation }: typeof report.items[number]) =>
      `${prescription}, page ${citation.page}.`).join(" ")));
  };
  expect(await question("Relis le CCTP et ouvre sa première citation.")).toMatchObject({ content: "Calfeutrement, page 3." });
  expect(mocks.readCctp).toHaveBeenCalledExactlyOnceWith(member, versionId, toolArgs, projectId, expect.any(AbortSignal));
  expect(await displayedWorkflows()).toEqual([{ kind: "cctp", versionId, report, openFirst: true }]);
});

it("stages a material draft checked against the spoken words, once per answer", async () => {
  expect((await open({ ...start, materialDraftOnPage: true })).response.status).toBe(201);
  const draft = {
    lines: [{ productType: "Coude", quantity: 12, unit: "pièce", dimension: "DN 50", check: { quantity: "not_found", dimension: "found" } }],
    urgent: true, neededOn: "2026-12-03", technicianId: null, technicianName: "L. Martin",
  };
  mocks.prepareMaterial.mockResolvedValue({ draft });
  const args = {
    intention: "nouvelle_demande", lines: [{ productType: "Coude", quantity: 12, unit: "pièce", dimension: "DN 50" }],
    urgent: true, neededOn: "2026-12-03", technicianName: "L. Martin",
  };
  respond = (body) => {
    const output = (body.input as Array<{ type?: string; output?: string }>).find(({ type }) => type === "function_call_output");
    if (!output) return stream(tool("preparer_demande_materiel", args));
    return stream(say(JSON.parse(output.output ?? "{}").message));
  };
  const spoken = "Nouvelle demande, douze coudes DN 50 pour jeudi, urgent, pour L. Martin.";
  expect(await question(spoken)).toMatchObject({ content: expect.stringContaining("Le brouillon est envoyé à l’écran.") });
  expect(mocks.prepareMaterial).toHaveBeenCalledExactlyOnceWith(member, projectId, args, spoken);
  expect(await displayedWorkflows()).toEqual([{ kind: "material", projectId, draft }]);
});

// TI-744 (corrections): the page tells a running session what its material draft is. A draft settled during the session
// lifts the refusal of the next dictation, a draft opened makes the correction possible, and the voice says a draft or
// a correction reached the screen only as « sent », since only the page knows whether it took it.
it("follows the page's material draft during the session: a draft settled lifts the refusal, a draft opened can be corrected", async () => {
  expect((await open({ ...start, materialDraftOnPage: true, materialDraftBlocked: "open" })).response.status).toBe(201);
  const followed = (material: unknown, revision: number) => PATCH(request({ id: active, material, revision }, undefined, "PATCH"));
  const view = { id: "6a292084-7f38-47c3-9bc5-ecf3b2fb37a0", lines: [{ id: 0, productType: "Coude" }, { id: 3, productType: "Vanne" }] };
  const correction = { seen: view, operations: [{ type: "modify", lineId: 3, quantity: { value: 8, check: "found" } }] };
  mocks.prepareMaterial.mockResolvedValue({ draft: {
    lines: [{ productType: "Coude", quantity: 12, unit: null, dimension: null, check: { quantity: "found", dimension: "none" } }],
    urgent: false, neededOn: null, technicianId: null, technicianName: null,
  } });
  mocks.correctMaterial.mockResolvedValue({ correction });
  const offered: string[][] = [];
  respond = (body) => {
    const input = body.input as Array<{ type?: string; output?: string; role?: string; content?: unknown }>;
    const output = input.find(({ type }) => type === "function_call_output");
    if (output) return stream(say(JSON.parse(output.output ?? "{}").message));
    offered.push((body.tools as Array<{ name: string }>).map(({ name }) => name).filter((name) => /materiel/.test(name)));
    const asked = String(input.findLast(({ role }) => role === "user")?.content);
    return stream(asked.startsWith("La deuxième")
      ? tool("corriger_demande_materiel", { operations: [{ action: "modifier", rang: 2, quantity: 8 }] })
      : tool("preparer_demande_materiel", { intention: "nouvelle_demande", lines: [{ productType: "Coude", quantity: 12 }] }));
  };

  expect(await question("Nouvelle demande, 12 coudes.")).toMatchObject({ content: ASSISTANT_MATERIAL_DRAFT_BLOCKED.open });
  expect(mocks.prepareMaterial).not.toHaveBeenCalled();
  // The member saved or abandoned the draft: the next dictation opens one.
  expect((await followed({ blocked: null, draft: null }, 1)).status).toBe(200);
  expect(await question("Nouvelle demande, 12 coudes.", 2)).toMatchObject({ content: expect.stringContaining("Le brouillon est envoyé à l’écran.") });
  expect(mocks.prepareMaterial).toHaveBeenCalledTimes(1);
  // The page opened it: the correction aims at the lines it shows; a late update of an older revision changes nothing.
  expect((await followed({ blocked: "open", draft: view }, 3)).status).toBe(200);
  expect((await followed({ blocked: null, draft: null }, 2)).status).toBe(200);
  const spoken = "La deuxième, c’est 8.";
  expect(await question(spoken, 3)).toMatchObject({ content: expect.stringContaining("est envoyée à l’écran, qui dit s’il l’a prise") });
  expect(mocks.correctMaterial).toHaveBeenCalledExactlyOnceWith(member, projectId, view,
    { operations: [{ action: "modifier", rang: 2, quantity: 8 }] }, spoken);
  // While a save waits, no draft is offered to correct, whatever the page said of its lines.
  expect((await followed({ blocked: "pending", draft: view }, 4)).status).toBe(200);
  expect(await question("Nouvelle demande, 12 coudes.", 4)).toMatchObject({ content: ASSISTANT_MATERIAL_DRAFT_BLOCKED.pending });
  expect(offered).toEqual([
    ["preparer_demande_materiel"], ["preparer_demande_materiel"],
    ["preparer_demande_materiel", "lire_brouillon_materiel", "corriger_demande_materiel"], ["preparer_demande_materiel"],
  ]);
  expect(await displayedWorkflows()).toEqual([
    expect.objectContaining({ kind: "material" }), { kind: "material_correction", projectId, ...correction },
  ]);
});

it("refuses the page's material draft for a voice session on a page that drafts none", async () => {
  expect((await open()).response.status).toBe(201);
  const response = await PATCH(request({ id: active, material: { blocked: null, draft: null }, revision: 1 }, undefined, "PATCH"));
  expect(response.status).toBe(409);
});

// The largest material draft the schema lets the page send: every line at its bounds, each unit of its article written
// \uXXXX once serialized (6 bytes, the most a unit takes).
const largestDraft = {
  id: "6a292084-7f38-47c3-9bc5-ecf3b2fb37a1",
  lines: Array.from({ length: ASSISTANT_MATERIAL_DRAFT_MAX_LINES }, () => ({
    id: ASSISTANT_MATERIAL_DRAFT_VIEW_LINE_ID_MAX, productType: "\u001f".repeat(ASSISTANT_MATERIAL_DRAFT_VIEW_ARTICLE_MAX),
  })),
};
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
function raw(text: string, method: "POST" | "PATCH") {
  const host = "127.0.0.1:3000";
  return new Request(`http://${host}/api/assistant/voice/session`, {
    method, headers: { host, origin: `http://${host}`, "content-type": "application/json" }, body: text,
  });
}

it("follows a draft of ten articles, and the largest draft the page may send, and refuses an update past its bound", async () => {
  expect((await open({ ...start, materialDraftOnPage: true, materialDraftBlocked: "open" })).response.status).toBe(201);
  const ten = { id: largestDraft.id, lines: Array.from({ length: 10 }, (_, id) => ({ id, productType: "Coude cuivre" })) };
  expect((await PATCH(request({ id: active, material: { blocked: "open", draft: ten }, revision: 1 }, undefined, "PATCH"))).status).toBe(200);

  const largest = JSON.stringify({ id: active, material: { blocked: "pending", draft: largestDraft }, revision: Number.MAX_SAFE_INTEGER });
  expect(bytes(largest)).toBeLessThanOrEqual(VOICE_UPDATE_MAX_BYTES);
  expect((await PATCH(raw(largest, "PATCH"))).status).toBe(200);
  // One byte past the bound, the same update is refused before it is read.
  const past = await PATCH(raw(largest + " ".repeat(VOICE_UPDATE_MAX_BYTES + 1 - bytes(largest)), "PATCH"));
  expect(past.status).toBe(413);
});

it("starts with the largest draft on top of the offer and history the start had room for, and refuses a body past its bound", async () => {
  // The history a start carries is the tab's: an affaire's conversation is read on the server.
  const body = JSON.stringify({
    ...start, scope: { context: start.scope.context }, materialDraftOnPage: true, materialDraftBlocked: "open", materialDraft: largestDraft,
    history: Array.from({ length: ASSISTANT_HISTORY_LIMIT }, (_, index) => ({
      role: index % 2 ? "assistant" : "user", content: "’".repeat(ASSISTANT_HISTORY_MESSAGE_LIMIT),
    })),
    sdp: "v=0" + "a".repeat(64_000 - 3),
  });
  expect(bytes(body)).toBeGreaterThan(128 * 1024);
  expect(bytes(body)).toBeLessThanOrEqual(VOICE_START_MAX_BYTES);
  const started = await POST(raw(body, "POST"));
  expect(started.status).toBe(201);
  const past = await POST(raw(body + " ".repeat(VOICE_START_MAX_BYTES + 1 - bytes(body)), "POST"));
  expect(past.status).toBe(413);
});

it("admits a response over the legacy limit when the new default covers it", async () => {
  expect((await personalKey()).response.status).toBe(201);
  count = () => 90_000;
  expect(await question()).toMatchObject({ content: "L’écart est de 2 140 euros HT." });
  expect(sent.map(({ path }) => path)).toEqual(["/v1/live/sessions", "/v1/responses/input_tokens", "/v1/responses"]);
});

// A personal limit of €0.47 keeps the original $0.50 boundary after conversion.
it("counts the first personal-key answer and each continuation, then stops before the next call cannot fit", async () => {
  const { body, response } = await personalKey(start, 47);
  expect(response.status).toBe(201);
  expect(body.data.source).toBe("personal_api_key");
  expect(mocks.plan).not.toHaveBeenCalled();
  mocks.run.mockResolvedValue({ total: "2 140 euros HT" });
  let generations = 0;
  respond = () => stream(tool("comparer_devis", { versionId }, "read_" + (++generations)));
  expect(await question()).toMatchObject({ content: expect.stringContaining("plafond de cette réponse") });
  expect(sent.map(({ path }) => path)).toEqual([
    "/v1/live/sessions", "/v1/responses/input_tokens", "/v1/responses",
    "/v1/responses/input_tokens", "/v1/responses", "/v1/responses/input_tokens",
  ]);
  expect(sent[2]?.body.max_output_tokens).toBe(4096);
  expect(sent[4]?.body.max_output_tokens).toBe(1500);
  expect(sent[3]?.body.input).toEqual(expect.arrayContaining([{
    type: "function_call_output", call_id: "read_1", output: '{"total":"2 140 euros HT"}',
  }]));
});

it("declines an expensive first key call without dispatching any text generation", async () => {
  expect((await personalKey(start, 47)).response.status).toBe(201);
  count = () => 90_000;
  expect(await question()).toMatchObject({ content: expect.stringContaining("plafond") });
  expect(sent.map(({ path }) => path)).toEqual(["/v1/live/sessions", "/v1/responses/input_tokens"]);
});

it.each([
  [401, "AI_KEY_REFUSED"],
  [403, "ASSISTANT_VOICE_START_FAILED"],
] as const)("maps only a Live 401 to a refused personal API key (HTTP %s)", async (status, code) => {
  fetcher.mockResolvedValueOnce(Response.json({ error: { message: bearer } }, { status }));
  const { response, body } = await personalKey();
  expect(response.status).toBe(409);
  expect(body.error.code).toBe(code);
  if (status === 401) expect(body.error.message).toContain("Mon profil");
  expect(JSON.stringify(body)).not.toContain(bearer);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(mocks.plan).not.toHaveBeenCalled();
  expect((await personalKey()).response.status).toBe(201);
});

it.each([401, 403])("shows the plan refusal on HTTP %s without switching sources or exposing provider text", async (status) => {
  fetcher.mockResolvedValueOnce(Response.json({ error: { message: bearer } }, { status }));
  const { response, body } = await open();
  expect(response.status).toBe(409);
  expect(body.error).toMatchObject({ code: "ASSISTANT_VOICE_PLAN_UNAVAILABLE", message: VOICE_PLAN_UNAVAILABLE });
  expect(JSON.stringify(body)).not.toContain(bearer);
  expect(mocks.key).not.toHaveBeenCalled();
});

it("closes an upstream SDP containing a reflected credential without returning it", async () => {
  fetcher.mockResolvedValueOnce(liveReply("v=0 " + bearer));
  const { response, body } = await open();
  expect(response.status).toBe(409);
  expect(JSON.stringify(body)).not.toContain(bearer);
  expect(sockets[0]?.sent).toContainEqual({ type: "session.close" });
  expect((await open()).response.status).toBe(201);
});

it.each([408, 413, 451])("releases the reservation on a definitive HTTP %s refusal", async (status) => {
  fetcher.mockResolvedValueOnce(new Response(null, { status }));
  expect((await open()).response.status).toBe(409);
  expect((await open()).response.status).toBe(201);
});

it.each(["network", "5xx"])("keeps an ambiguous %s reservation for only 15 minutes without provider expiry", async (failure) => {
  const startedAt = Date.UTC(2026, 10, 28, 14);
  const clock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
  try {
    if (failure === "network") fetcher.mockRejectedValueOnce(new Error("Network failure after dispatch"));
    else fetcher.mockResolvedValueOnce(new Response(null, { status: 502 }));
    const expiresAt = startedAt + VOICE_RESERVATION_MS;
    const first = await open();
    expect(first.response.status).toBe(409);
    expect(first.body.error.message).toBe(voiceCloseUnconfirmed(expiresAt));
    clock.mockReturnValue(expiresAt - 1);
    const second = await open();
    expect(second.response.status).toBe(409);
    expect(second.body.error.message).toBe(voiceCloseUnconfirmed(expiresAt));
    expect(fetcher).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(expiresAt);
    expect((await open()).response.status).toBe(201);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
});

it("applies the written answer’s 30-page read and 60-page resend limits to successive document ranges", async () => {
  await open();
  let readPages = 0;
  const pagesSent: number[] = [];
  mocks.readDocument.mockImplementation((ledger: AssistantDocumentLedger, from: number) => {
    const allowance = assertDocumentBudget(ledger);
    const pages = Math.min(10, allowance.pagesLeft);
    readPages += pages;
    ledger.recordRead({ documentId: versionId, fileName: "fixture.pdf", pagesTotal: 70,
      from, to: from + pages - 1, pages, bytes: 100 });
    return new AssistantToolResult({ pages }, {
      intro: "PDF fictif",
      parts: Array.from({ length: pages }, () => ({ type: "input_image", image_url: "data:image/png;base64,AAAA" })),
    });
  });
  respond = (body) => {
    const input = body.input as Array<{ content?: unknown }>;
    pagesSent.push(input.flatMap(({ content }) => Array.isArray(content) ? content : [])
      .filter(({ type }) => type === "input_image").length);
    return body.tool_choice === "none"
      ? stream(say("Les autres pages restent à lire."))
      : stream(tool("lire_piece", { from: readPages + 1 }, "doc_" + readPages));
  };

  expect(await question()).toMatchObject({ content: "Les autres pages restent à lire." });
  expect(mocks.readDocument).toHaveBeenCalledTimes(3);
  expect(readPages).toBe(30);
  expect(pagesSent).toEqual([0, 10, 20, 30]);
  expect(pagesSent.reduce((total, pages) => total + pages)).toBe(60);
  expect(new Set(mocks.readDocument.mock.calls.map(([ledger]) => ledger)).size).toBe(1);
});
