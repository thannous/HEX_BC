import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { unauthorized, forbidden } from "@/lib/http/api-response";
import { VOICE_MAX_CALLS, VOICE_PLAN_UNAVAILABLE } from "@/lib/assistant/voice-contract";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(), project: vi.fn(), thread: vi.fn(), access: vi.fn(), plan: vi.fn(), key: vi.fn(), run: vi.fn(),
}));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: mocks.authenticate }));
vi.mock("@/lib/assistant/threads-server", () => ({ requireAssistantProject: mocks.project, readAssistantThread: mocks.thread }));
vi.mock("@/lib/assistant/conversation", async (importOriginal) => ({
  ...await importOriginal<object>(), resolveAssistantAccess: mocks.access,
}));
vi.mock("@/lib/assistant/model", async (importOriginal) => ({
  ...await importOriginal<object>(), readAssistantPlanToken: mocks.plan,
}));
vi.mock("@/lib/ai/access/openai-api", async (importOriginal) => ({
  ...await importOriginal<object>(), openAiApiKeyAccess: () => ({ startLiveSession: mocks.key }),
}));
vi.mock("@/lib/assistant/tools", () => ({
  buildAssistantTools: (scope: { projectId: string }) => [{
    name: "comparer_devis", activity: "Comparaison de deux devis", description: "Compare deux devis.",
    input: z.object({ versionIdA: z.uuid(), versionIdB: z.uuid() }).strict(),
    run: (args: unknown) => mocks.run(scope.projectId, args),
  }],
}));

import { DELETE, POST } from "./route";
import { POST as invokeTool } from "../tool/route";

const owner = { userId: "662548ea-a072-4423-87a2-132bfea2ff42", tenantId: "1da9d63b-ce30-4328-a863-f1926990ee50" };
const projectId = "6d55a2a1-bdb0-4a9b-804d-7cbf5948e236";
const threadId = "419f1fd6-913b-470d-b2ff-be9c9ec9ffa2";
const versionIdA = "775791de-d203-4270-8fb1-faf5357ba8dc";
const versionIdB = "2936f73e-3732-49f9-8b19-1aebc70ce44e";
const connectionId = "2aefa93d-26ab-45ad-8ebe-6d2168cbd781";
const credential = "fixture-private-bearer";
const access = { context: owner, project: { id: projectId, name: "Affaire fictive", reference: null, client_name: null } };
const settings = { source: "chatgpt_plan", model: "fixture-model", effort: null };
const start = {
  ...owner, scope: { kind: "affaire", projectId, threadId, screen: { screen: "affaire" } },
  history: [{ role: "user", content: "Historique du navigateur ignoré dans une conversation sauvegardée." }],
  aiSettings: settings, sdp: "v=0 offer",
};
const openAiReply = () => Response.json({
  session: { id: "live_fixture", extra: credential }, transport: { type: "webrtc", sdp: "v=0 answer" },
}, { status: 201 });

const fetcher = vi.fn<typeof fetch>();
const keyHangup = vi.fn();
let active: string | undefined;
function request(body: unknown, host = "127.0.0.1:3000", method = "POST", origin = "http://127.0.0.1:3000") {
  return new Request(`http://${host}/api/assistant/voice/session`, {
    method, headers: { host, origin, "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MERGEONE_ASSISTANT", "1");
  vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "1");
  vi.stubEnv("CI", "");
  vi.stubEnv("VERCEL", "");
  vi.stubGlobal("fetch", fetcher);
  mocks.authenticate.mockResolvedValue(owner);
  mocks.project.mockResolvedValue(access);
  mocks.thread.mockResolvedValue({
    ...access, messages: [
      { role: "user", content: "Compare les versions.", status: "complete" },
      { role: "assistant", content: "La V4 dépasse la V3.", status: "complete" },
    ],
  });
  mocks.access.mockResolvedValue({
    source: "chatgpt_plan", preferences: { model: "fixture-model", reasoningEffort: "high" }, connection: { profileId: "fixture-plan" },
  });
  mocks.plan.mockResolvedValue(credential);
  mocks.key.mockResolvedValue({ sessionId: "key_fixture", sdp: "v=0 answer", hangup: keyHangup });
  fetcher.mockImplementation(async (url) => String(url).endsWith("/hangup") ? new Response(null, { status: 204 }) : openAiReply());
});

afterEach(async () => {
  if (active) {
    mocks.authenticate.mockResolvedValue(owner);
    await DELETE(request({ id: active }, undefined, "DELETE"));
    active = undefined;
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function open(payload = start) {
  const response = await POST(request(payload));
  const body = await response.json();
  active = body.data?.id;
  return { response, body };
}
async function read(name: string, args: string, id = active) {
  return (await invokeTool(request({ id, name, arguments: args }))).json();
}

describe("assistant voice session route", () => {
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

  it("sends a private, scoped Live offer using only the plan and saved conversation", async () => {
    const { response, body } = await open();
    expect(response.status).toBe(201);
    expect(body.data).toEqual({ id: active, sessionId: "live_fixture", sdp: "v=0 answer", source: "chatgpt_plan", remainingMs: expect.any(Number) });
    expect(JSON.stringify(body)).not.toContain(credential);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/live/sessions");
    expect(init?.headers).toMatchObject({ authorization: "Bearer " + credential });
    const offer = JSON.parse(String(init?.body));
    expect(offer).toMatchObject({
      transport: { type: "webrtc", sdp: "v=0 offer" },
      session: {
        model: "gpt-live-1.1", store: false, audio: { output: { voice: "brise" } },
        input: [
          { type: "message", role: "user", content: [{ type: "input_text", text: "Compare les versions." }] },
          { type: "message", role: "assistant", content: [{ type: "output_text", text: "La V4 dépasse la V3." }] },
        ],
        client: { data_channel: { allowed_client_events: ["response.item.create", "response.create", "session.close"] } },
        delegation: { type: "responses", responses: {
          model: "fixture-model", tool_choice: "auto", reasoning: { effort: "high" },
          tools: [{ type: "function", name: "comparer_devis", strict: false, parameters: { type: "object" } }],
        } },
      },
    });
    expect(offer.session.audio).toEqual({ output: { voice: "brise" } });
    expect(offer.session).not.toHaveProperty("tools");
    expect(mocks.key).not.toHaveBeenCalled();
    expect((await POST(request(start))).status).toBe(409);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await DELETE(request({ id: active }, undefined, "DELETE"));
    expect(fetcher.mock.calls[1]?.[0]).toBe("https://api.openai.com/v1/live/sessions/live_fixture/hangup");
  });

  it("keeps the selected personal key pinned and does not consult the plan", async () => {
    mocks.access.mockResolvedValue({
      source: "personal_api_key", connectionVersion: 4, connectionId, preferences: { model: "fixture-model", reasoningEffort: null },
    });
    const { response, body } = await open({ ...start, aiSettings: { ...settings, source: "personal_api_key", connectionId } } as typeof start);
    expect(response.status).toBe(201);
    expect(body.data.source).toBe("personal_api_key");
    expect(mocks.key).toHaveBeenCalledWith(owner, expect.objectContaining({ expectedVersion: 4, expectedConnectionId: connectionId }));
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(mocks.key.mock.calls[0]?.[1]?.session.delegation.responses).not.toHaveProperty("reasoning");
  });

  it("refuses the unsupported maximal reasoning effort before opening a billed session", async () => {
    mocks.access.mockResolvedValue({
      source: "chatgpt_plan", preferences: { model: "fixture-model", reasoningEffort: "max" }, connection: {},
    });
    const { response, body } = await open();
    expect(response.status).toBe(409);
    expect(body.error.code).toBe("ASSISTANT_VOICE_EFFORT_UNAVAILABLE");
    expect(fetcher).not.toHaveBeenCalled();
    expect(mocks.key).not.toHaveBeenCalled();
  });

  it("shows the plan refusal without switching sources or exposing provider error text", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ error: { message: credential } }, { status: 403 }));
    const { response, body } = await open();
    expect(response.status).toBe(409);
    expect(body.error).toMatchObject({ code: "ASSISTANT_VOICE_PLAN_UNAVAILABLE", message: VOICE_PLAN_UNAVAILABLE });
    expect(JSON.stringify(body)).not.toContain(credential);
    expect(mocks.key).not.toHaveBeenCalled();
  });

  it("rejects an upstream SDP containing the credential and hangs up", async () => {
    fetcher.mockResolvedValueOnce(Response.json({
      session: { id: "live_fixture" }, transport: { type: "webrtc", sdp: "v=0 " + credential },
    }, { status: 201 }));
    const { response, body } = await open();
    expect(response.status).toBe(409);
    expect(JSON.stringify(body)).not.toContain(credential);
    expect(fetcher.mock.calls[1]?.[0]).toMatch(/\/hangup$/);
  });
});

describe("assistant voice tool route", () => {
  it("checks the active member, rechecks affaire rights and validates the closed set and arguments", async () => {
    await open();
    expect((await read("delete_estimate", "{}")).data.output).toContain("Outil inconnu");
    expect((await read("comparer_devis", "{}")).data.output).toContain("Arguments refusés");
    const args = JSON.stringify({ versionIdA, versionIdB });
    mocks.authenticate.mockResolvedValueOnce({ ...owner, tenantId: connectionId });
    expect((await read("comparer_devis", args)).data.output).toContain("terminée");
    mocks.project.mockRejectedValueOnce(forbidden("Vous n’avez plus accès à cette affaire."));
    expect((await read("comparer_devis", args)).data.output).toContain("n’avez plus accès");
    expect(mocks.run).not.toHaveBeenCalled();
    mocks.run.mockResolvedValue({ ecart_ht: "2 140,00 €" });
    expect((await read("comparer_devis", args)).data).toEqual({
      output: JSON.stringify({ ecart_ht: "2 140,00 €" }), activity: "Comparaison de deux devis",
    });
    expect(mocks.run).toHaveBeenCalledWith(projectId, { versionIdA, versionIdB });
  });

  it("bounds UTF-8 results and claims the session budget before concurrent reads", async () => {
    await open();
    mocks.run.mockResolvedValue({ content: "é".repeat(27_000) });
    const args = JSON.stringify({ versionIdA, versionIdB });
    const results = await Promise.all(Array.from({ length: VOICE_MAX_CALLS + 3 }, () => read("comparer_devis", args)));
    expect(results.filter(({ data }) => data.output.includes("trop volumineux"))).toHaveLength(VOICE_MAX_CALLS);
    expect(results.filter(({ data }) => data.output.includes("limite de lectures"))).toHaveLength(3);
    expect(mocks.run).toHaveBeenCalledTimes(VOICE_MAX_CALLS);
  });
});
