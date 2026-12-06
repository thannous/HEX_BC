import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { loadAssistantAiOptions } from "@/app/dashboard/_actions/assistant";
import type { AssistantAiOptions } from "@/lib/assistant/request-settings";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

import AssistantConversation from "./AssistantConversation";

vi.mock("@/app/dashboard/_actions/assistant", () => ({ loadAssistantAiOptions: vi.fn(), loadAssistantThread: vi.fn() }));
vi.mock("./AssistantAnswer", async (original) => ({ ...await original<object>(), AnswerText: ({ text }: { text: string }) => <p>{text}</p> }));

const userId = "1d394786-f391-4cc7-9052-c48f8f104201";
const tenantId = "1d394786-f391-4cc7-9052-c48f8f104202";
const keyConnectionId = "1d394786-f391-4cc7-9052-c48f8f104203";
const preferences = { model: "fixture-model", reasoningEffort: null };
const source = { available: true, message: "", preferences,
  models: [{ id: preferences.model, name: "Fixture", reasoningEfforts: [], defaultReasoningEffort: null }] };

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  sessionStorage.clear();
  Reflect.deleteProperty(document, "modelContext");
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it.each(["chatgpt_plan", "personal_api_key"] as const)("asks from home using the saved %s default", async (defaultSource) => {
  window.history.replaceState(null, "", "/dashboard");
  sessionStorage.setItem(`mergeone:assistant:v1:${userId}:${tenantId}`, JSON.stringify([
    { id: "old", role: "user", text: "An earlier question", contextKey: '{"kind":"help"}' },
  ]));
  const tools = new Map<string, WebMcpTool>();
  Object.defineProperty(document, "modelContext", { configurable: true, value: {
    async registerTool(tool: WebMcpTool, { signal }: { signal: AbortSignal }) {
      tools.set(tool.name, tool);
      signal.addEventListener("abort", () => tools.delete(tool.name), { once: true });
    },
  } });
  const options: AssistantAiOptions = { defaultSource, keyConnectionId, sources: { chatgpt_plan: source, personal_api_key: source } };
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  const ask = vi.fn<(url: string, request: RequestInit) => Promise<Response>>().mockResolvedValue(new Response(`data: ${JSON.stringify({
    type: "done", message: { content: "Réponse obtenue", status: "complete" }, sources: [{ label: "Accueil", href: "/dashboard" }],
  })}\n\n`));
  vi.stubGlobal("fetch", ask);
  const openHome = vi.fn();
  const { unmount } = render(<AssistantConversation context={{ kind: "home" }} userId={userId} tenantId={tenantId}
    pathname="/dashboard" visible covered={false} onHome openHome={openHome} onCollapse={vi.fn()} docked={false}
    onWorkbookExclusion={vi.fn()} onWorkbookReliabilityZero={() => false} />);

  const name = "poser_question_assistant_accueil";
  await waitFor(() => expect(tools.has(name)).toBe(true));
  const tool = tools.get(name)!;
  const { signal } = new AbortController();
  await expect(tool.execute({ question: "Où suis-je ?", source: "chatgpt_plan" }, { signal })).resolves.toHaveProperty("erreur");
  expect(ask).not.toHaveBeenCalled();
  const draft = screen.getByRole("textbox", { name: "Votre message à l’assistant" });
  fireEvent.change(draft, { target: { value: "Brouillon à conserver" } });
  await act(async () => {
    await expect(tool.execute({ question: " Où suis-je ? " }, { signal })).resolves.toEqual({
      page: "Accueil", source: defaultSource === "chatgpt_plan" ? "Forfait ChatGPT" : "Clé API OpenAI",
      reponse: "Réponse obtenue", liens: [{ label: "Accueil", href: "/dashboard" }],
    });
  });
  expect(loadAssistantAiOptions).toHaveBeenCalledWith({ userId, tenantId });
  expect(openHome).toHaveBeenCalledTimes(1);
  expect(ask).toHaveBeenCalledTimes(1);
  const [url, request] = ask.mock.calls[0]!;
  expect(url).toBe("/api/assistant/session/messages");
  expect(request.method).toBe("POST");
  expect(JSON.parse(String(request.body))).toEqual({
    content: "Où suis-je ?", context: { kind: "home" }, history: [], userId, tenantId, webMcp: true,
    aiSettings: { source: defaultSource, model: preferences.model, effort: null,
      ...(defaultSource === "personal_api_key" ? { connectionId: keyConnectionId } : {}) },
  });
  expect(draft).toHaveValue("Brouillon à conserver");
  expect(within(screen.getByRole("log", { name: "Conversation" })).getByText("Réponse obtenue")).toBeVisible();
  window.history.replaceState(null, "", "/dashboard/profile");
  await expect(tool.execute({ question: "Où suis-je ?" }, { signal })).resolves.toHaveProperty("erreur");
  expect(ask).toHaveBeenCalledTimes(1);
  unmount();
  expect(tools.size).toBe(0);
});
