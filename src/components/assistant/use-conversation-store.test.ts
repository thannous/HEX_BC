import { afterEach, expect, it, vi } from "vitest";

import { loadAssistantThread } from "@/app/dashboard/_actions/assistant";
import type { AssistantMessage, AssistantThread } from "@/lib/assistant/threads-server";

import { findSavedQuestion, SAVED_CHECK_MS } from "./use-conversation-store";

vi.mock("@/app/dashboard/_actions/assistant", () => ({ loadAssistantThread: vi.fn() }));

const projectId = "4e394786-f391-4cc7-9052-c48f8f104203";
const at = "2026-12-01T10:00:00.000Z";
const thread = (id: string, title: string): AssistantThread => ({ id, projectId, title, updatedAt: at });
const message = (id: string, role: "user" | "assistant", content: string): AssistantMessage =>
  ({ id, role, status: "complete", content, activity: [], errorCode: null, createdAt: at });
const holding = (id: string, ...messages: AssistantMessage[]) =>
  vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: thread(id, "Total ?"), messages } });

afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});

it("tells the same question asked twice in a row apart: only one the conversation did not show is the one just asked", async () => {
  const shown = new Set(["q1", "r1"]);
  const asked = { threadId: "t1", question: "Total ?", known: shown, before: [], reload: vi.fn() };
  holding("t1", message("q1", "user", "Total ?"), message("r1", "assistant", "100 €."));
  expect(await findSavedQuestion(asked)).toBeNull();
  holding("t1", message("q1", "user", "Total ?"), message("r1", "assistant", "100 €."), message("q2", "user", "Total ?"));
  expect(await findSavedQuestion(asked)).toMatchObject({ messages: [{ id: "q1" }, { id: "r1" }, { id: "q2" }] });
  expect(asked.reload).not.toHaveBeenCalled();
});

it("finds the conversation a first question opened among those that were not there, holding that question alone", async () => {
  const before = [thread("old", "Total ?")];
  const asked = { threadId: null, question: "Total ?", known: new Set<string>(), before };
  holding("new", message("q1", "user", "Total ?"));
  expect(await findSavedQuestion({ ...asked, reload: async () => [thread("new", "Total ?"), ...before] })).toMatchObject({ thread: { id: "new" } });
  // An older one with the same question is never taken for it.
  expect(await findSavedQuestion({ ...asked, reload: async () => before })).toBeNull();
  // One that holds other questions was opened by another one.
  holding("new", message("q0", "user", "Total ?"), message("r0", "assistant", "100 €."), message("q1", "user", "Total ?"));
  expect(await findSavedQuestion({ ...asked, reload: async () => [thread("new", "Total ?"), ...before] })).toBeNull();
});

it("cannot tell when two conversations were opened by the same question, when a read fails, or past its bound", async () => {
  const asked = { threadId: null, question: "Total ?", known: new Set<string>(), before: [] };
  holding("a", message("q1", "user", "Total ?"));
  expect(await findSavedQuestion({ ...asked, reload: async () => [thread("a", "Total ?"), thread("b", "Total ?")] })).toBe("unknown");
  expect(await findSavedQuestion({ ...asked, reload: async () => null })).toBe("unknown");
  vi.mocked(loadAssistantThread).mockResolvedValue({ ok: false, message: "Impossible de lire la conversation." });
  expect(await findSavedQuestion({ ...asked, threadId: "a", reload: vi.fn() })).toBe("unknown");

  vi.useFakeTimers();
  const late = findSavedQuestion({ ...asked, reload: () => new Promise(() => {}) });
  await vi.advanceTimersByTimeAsync(SAVED_CHECK_MS);
  expect(await late).toBe("unknown");
});
