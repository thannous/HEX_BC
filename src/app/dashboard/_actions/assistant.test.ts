import { expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "example.test:8443", "x-forwarded-proto": "https" }) }));
vi.mock("@/lib/assistant/model", async (original) => ({ ...await original<object>(), assertAssistantRequest: vi.fn() }));
vi.mock("@/lib/assistant/conversation", () => ({ assistantContextAffaire: vi.fn() }));
vi.mock("@/lib/ai/request-settings-server", () => ({ readAiRequestOptions: vi.fn() }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/assistant/threads-server", () => ({ readAssistantThread: vi.fn(), deleteAssistantThread: vi.fn(), listAssistantThreads: vi.fn() }));

import { assertAssistantRequest } from "@/lib/assistant/model";
import { assistantThreadNotFound } from "@/lib/assistant/thread-errors";
import { deleteAssistantThread, readAssistantThread } from "@/lib/assistant/threads-server";
import { notFound } from "@/lib/http/api-error";

import { loadAssistantThread, removeAssistantThread } from "./assistant";

const threadId = "6c3f0000-0000-4000-8000-000000000004";

it("says a conversation is gone only when the server says the conversation itself is not there", async () => {
  vi.mocked(readAssistantThread).mockRejectedValueOnce(assistantThreadNotFound());
  expect(await loadAssistantThread(threadId)).toEqual({ ok: false, message: "Conversation introuvable.", gone: true });
  expect(assertAssistantRequest).toHaveBeenCalledWith("example.test:8443", "https");
  vi.mocked(deleteAssistantThread).mockRejectedValueOnce(assistantThreadNotFound());
  expect(await removeAssistantThread(threadId)).toEqual({ ok: false, message: "Conversation introuvable.", gone: true });
  // The assistant switched off, an archived affaire: missing too, but not the conversation; each says what it is.
  for (const refusal of [notFound("Assistant indisponible."), notFound("Affaire introuvable.")]) {
    vi.mocked(readAssistantThread).mockRejectedValueOnce(refusal);
    expect(await loadAssistantThread(threadId)).toEqual({ ok: false, message: refusal.message });
    vi.mocked(deleteAssistantThread).mockRejectedValueOnce(refusal);
    expect(await removeAssistantThread(threadId)).toEqual({ ok: false, message: refusal.message });
  }
});
