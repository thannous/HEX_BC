import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The route's refusals before any question leaves, with the real resolution of the AI source.
const local = "127.0.0.1:3159";
const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(), readThread: vi.fn(), project: vi.fn(), createThread: vi.fn(), append: vi.fn(), session: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "127.0.0.1:3159" }) }));
vi.mock("@/lib/ai/chatgpt-local-auth", () => ({
  assertLocalChatGptHost: (host: string | null) => {
    if (host !== "127.0.0.1:3159") throw new Error("Non-local host");
    return "http://127.0.0.1:3159";
  },
  isLocalChatGptEnabled: () => true,
  getLocalChatGptCredential: vi.fn(),
}));
vi.mock("@/lib/ai/access/openai-api", () => ({ openAiApiKeyAccess: () => ({
  state: vi.fn(async () => ({
    status: "saved", connection: { connectionId: "11111111-1111-4111-8111-111111111111", version: 3,
      offeredModels: [{ id: "gpt-6.2-sol", name: "Sol", reasoningEfforts: ["low"], defaultReasoningEffort: "low" }] },
    analysisPreferences: { billingSource: "personal_api_key", apiModel: "gpt-6.2-sol", apiReasoningEffort: "low" },
  })),
}) }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: mocks.authenticate }));
vi.mock("@/lib/assistant/threads-server", () => ({
  readAssistantThread: mocks.readThread, requireAssistantProject: mocks.project, createAssistantThread: mocks.createThread,
  appendAssistantMessage: mocks.append, deleteAssistantThread: vi.fn(),
}));
vi.mock("@/lib/assistant/session-tools", () => ({ prepareSessionTools: mocks.session }));

import { POST } from "./route";

const owner = { userId: "22222222-2222-4222-8222-222222222201", tenantId: "22222222-2222-4222-8222-222222222202" };
const member = { ...owner, tenantRole: "engineer", supabase: {} };
const projectId = "22222222-2222-4222-8222-222222222203";
const threadId = "22222222-2222-4222-8222-222222222204";
const connectionId = "11111111-1111-4111-8111-111111111111";
const key = { source: "personal_api_key", model: "gpt-6.2-sol", effort: "low" };
const provider = vi.fn(() => { throw new Error("Unexpected provider call"); });

function ask(conversation: { projectId: string; threadId: string | null }, aiSettings?: unknown,
  { host = local, origin = `http://${local}` }: { host?: string; origin?: string } = {}) {
  return POST(new Request(`http://${host}/api/assistant/session/messages`, {
    method: "POST", headers: { host, origin, "content-type": "application/json" },
    body: JSON.stringify({ ...owner, content: "Quel est le total ?", history: [], conversation, aiSettings,
      context: { kind: "project", projectId, screen: { screen: "affaire" } } }),
  }));
}

describe("refusals before the question leaves", () => {
  beforeEach(() => {
    vi.stubEnv("MERGEONE_ASSISTANT", "1");
    vi.stubGlobal("fetch", provider);
    mocks.authenticate.mockResolvedValue(member);
    mocks.readThread.mockResolvedValue({ context: member, project: { id: projectId }, thread: { id: threadId, projectId }, messages: [] });
    mocks.project.mockResolvedValue({ context: member, project: { id: projectId } });
    mocks.session.mockResolvedValue({ projectId, tools: [], instructions: "Règles de l’affaire." });
  });
  afterEach(() => {
    // Nothing reached the provider, no question was saved and no conversation was opened.
    expect(provider).not.toHaveBeenCalled();
    expect(mocks.append).not.toHaveBeenCalled();
    expect(mocks.createThread).not.toHaveBeenCalled();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("refuses a non-local host, a foreign origin and a switched-off assistant before reading any conversation", async () => {
    expect((await ask({ projectId, threadId }, { ...key, connectionId }, { host: "example.test", origin: "http://example.test" })).status).toBe(404);
    expect((await ask({ projectId, threadId }, { ...key, connectionId }, { origin: "https://example.test" })).status).toBe(403);
    vi.stubEnv("MERGEONE_ASSISTANT", "0");
    expect((await ask({ projectId, threadId }, { ...key, connectionId })).status).toBe(404);
    expect(mocks.readThread).not.toHaveBeenCalled();
    expect(mocks.project).not.toHaveBeenCalled();
  });

  it("refuses a question without its AI settings before reading any conversation", async () => {
    expect((await ask({ projectId, threadId }, undefined)).status).toBe(400);
    expect(mocks.readThread).not.toHaveBeenCalled();
  });

  it.each([
    ["a key without its connection", key, "CONNECTION_CHANGED"],
    ["a changed key", { ...key, connectionId: threadId }, "CONNECTION_CHANGED"],
    ["an unoffered model", { ...key, connectionId, model: "fixture-unknown" }, "MODEL_UNAVAILABLE"],
    ["an incompatible effort", { ...key, connectionId, effort: "high" }, "EFFORT_UNAVAILABLE"],
  ])("refuses %s without touching the provider, in a saved conversation or a new one", async (_name, settings, code) => {
    for (const conversation of [{ projectId, threadId }, { projectId, threadId: null }]) {
      const response = await ask(conversation, settings);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: `ASSISTANT_AI_${code}` } });
    }
  });
});
