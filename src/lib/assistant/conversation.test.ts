import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/assistant/threads-server", () => ({
  readAssistantThread: vi.fn(), appendAssistantMessage: vi.fn(), createAssistantThread: vi.fn(), requireAssistantProject: vi.fn(),
  deleteAssistantThread: vi.fn(),
}));
vi.mock("@/lib/assistant/estimate-reading-server", () => ({ resolveAssistantEstimateProjectId: vi.fn() }));
vi.mock("@/lib/assistant/model", () => ({ readAssistantPlanToken: vi.fn(async () => "fictional-plan-token") }));
vi.mock("@/lib/ai/chatgpt-local-store", () => ({
  readChatGptStore: vi.fn(async () => ({ selectedId: "fixture", profiles: [{ id: "fixture", authorizationId: "fixture-authorization" }] })),
}));
vi.mock("@/lib/ai/request-settings-server", () => ({ resolveAiRequest: vi.fn() }));

import { resolveAiRequest } from "@/lib/ai/request-settings-server";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import {
  assistantHistoryInput, openAssistantConversation, resolveAssistantAccess, saveAssistantAnswer, saveAssistantQuestion,
  type AssistantSavedConversation,
} from "@/lib/assistant/conversation";
import { resolveAssistantEstimateProjectId } from "@/lib/assistant/estimate-reading-server";
import { ASSISTANT_THREAD_NOT_FOUND, assistantThreadNotFound } from "@/lib/assistant/thread-errors";
import { inConversationOrder } from "@/lib/assistant/thread-order";
import {
  appendAssistantMessage, createAssistantThread, deleteAssistantThread, readAssistantThread, requireAssistantProject, type AssistantMessage,
} from "@/lib/assistant/threads-server";
import type { AssistantTurnOutcome } from "@/lib/assistant/turn";

const projectId = "0b9d6c1e-3f4a-4c2b-9d7e-1a2b3c4d5e01";
const otherProject = "0b9d6c1e-3f4a-4c2b-9d7e-1a2b3c4d5e02";
const threadId = "0b9d6c1e-3f4a-4c2b-9d7e-1a2b3c4d5e03";
const versionId = "0b9d6c1e-3f4a-4c2b-9d7e-1a2b3c4d5e04";
const QUESTION = "0b9d6c1e-3f4a-4c2b-9d7e-1a2b3c4d5e6f";
const member = { userId: "user-1", tenantId: "tenant-1", tenantRole: "engineer" } as AuthenticatedTenantContext;
const context = { userId: "user-1", tenantId: "tenant-1" };
const project = { id: projectId, name: "Chaufferie", reference: null, client_name: null };
const thread = { id: threadId, projectId, title: "Prix", updatedAt: "2026-11-12T10:00:00Z" };
const affaire = { kind: "project" as const, projectId, screen: { screen: "affaire" as const } };
const usage = { inputTokens: 1, outputTokens: 1, reasoningTokens: 0, totalTokens: 2 };
const message = (id: string, role: "user" | "assistant", content: string, status: AssistantMessage["status"] = "complete"): AssistantMessage =>
  ({ id, role, status, content, activity: [], errorCode: null, createdAt: "2026-11-12T10:00:00Z" });

function threadWith(messages: AssistantMessage[], owner = context, affaireId = projectId) {
  vi.mocked(readAssistantThread).mockResolvedValue({ context: owner, project: { ...project, id: affaireId }, thread, messages } as never);
}
const opened = (overrides: Partial<AssistantSavedConversation> = {}): AssistantSavedConversation =>
  ({ context: context as never, projectId, thread, history: [], retried: null, ...overrides });
const outcome = (overrides: Partial<AssistantTurnOutcome> = {}): AssistantTurnOutcome => ({
  status: "complete", content: "Réponse.", activity: [], errorCode: null, failure: null, provenance: {}, empty: false, ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(appendAssistantMessage).mockImplementation(async (_context, input) =>
    ({ ...message("saved", input.role, input.content, input.status ?? "complete"), activity: input.activity ?? [], errorCode: input.errorCode ?? null }));
});

describe("an affaire's conversation, as a question opens it", () => {
  it("reads the member's own conversation and its saved history, never the browser's", async () => {
    threadWith([message("m1", "user", "Quel est le total ?"), message("m2", "assistant", "Le total est de 100,00 €.")]);
    const conversation = await openAssistantConversation(member, affaire, { projectId, threadId });
    expect(readAssistantThread).toHaveBeenCalledExactlyOnceWith(threadId);
    expect(conversation).toMatchObject({ projectId, thread, retried: null });
    expect(conversation.history.map(({ id }) => id)).toEqual(["m1", "m2"]);
  });

  it("opens a new conversation on an affaire the member may read, with nothing before it", async () => {
    vi.mocked(requireAssistantProject).mockResolvedValue({ context, project } as never);
    const conversation = await openAssistantConversation(member, affaire, { projectId, threadId: null });
    expect(requireAssistantProject).toHaveBeenCalledExactlyOnceWith(projectId);
    expect(conversation).toMatchObject({ projectId, thread: null, history: [], retried: null });
  });

  it("refuses a conversation that is not the member's, or not of the affaire it names", async () => {
    // A missing conversation and another member's or affaire's answer alike: the same status, words and code.
    const missing = { status: 404, message: "Conversation introuvable.", code: ASSISTANT_THREAD_NOT_FOUND };
    vi.mocked(readAssistantThread).mockRejectedValueOnce(assistantThreadNotFound());
    await expect(openAssistantConversation(member, affaire, { projectId, threadId })).rejects.toMatchObject(missing);
    threadWith([], { userId: "user-2", tenantId: "tenant-1" });
    await expect(openAssistantConversation(member, affaire, { projectId, threadId })).rejects.toMatchObject(missing);
    threadWith([], context, otherProject);
    await expect(openAssistantConversation(member, affaire, { projectId, threadId })).rejects.toMatchObject(missing);
  });

  it("accepts a question about the conversation's affaire, its estimate, its material requests or MergeOne's help, and no other", async () => {
    threadWith([]);
    vi.mocked(resolveAssistantEstimateProjectId).mockResolvedValue(projectId);
    for (const asked of [{ kind: "estimate" as const, versionId }, { kind: "materials" as const, projectId }, { kind: "help" as const }]) {
      await expect(openAssistantConversation(member, asked, { projectId, threadId })).resolves.toMatchObject({ projectId });
    }
    expect(resolveAssistantEstimateProjectId).toHaveBeenCalledExactlyOnceWith(member, versionId);
    await expect(openAssistantConversation(member, { kind: "project", projectId: otherProject, screen: { screen: "affaire" } }, { projectId, threadId }))
      .rejects.toMatchObject({ status: 409, code: "ASSISTANT_CONVERSATION_CHANGED" });
    vi.mocked(resolveAssistantEstimateProjectId).mockResolvedValue(otherProject);
    await expect(openAssistantConversation(member, { kind: "estimate", versionId }, { projectId, threadId }))
      .rejects.toMatchObject({ status: 409, code: "ASSISTANT_CONVERSATION_CHANGED" });
    await expect(openAssistantConversation(member, { kind: "catalogue" }, { projectId, threadId })).rejects.toMatchObject({ status: 400 });
  });

  it("answers the question being retried again, its attempts left out, without saving it twice", async () => {
    threadWith([
      message("m1", "user", "Quel est le total ?"), message("m2", "assistant", "Le total est de 100,00 €."),
      message(QUESTION, "user", "Et la TVA ?"), message("m4", "assistant", "La TV", "interrupted"),
    ]);
    const conversation = await openAssistantConversation(member, affaire, { projectId, threadId, retryOf: QUESTION });
    expect(conversation.retried).toMatchObject({ id: QUESTION, content: "Et la TVA ?" });
    expect(conversation.history.map(({ id }) => id)).toEqual(["m1", "m2"]);
    expect(await saveAssistantQuestion(conversation, "Et la TVA ?", null)).toMatchObject({ question: { id: QUESTION }, opened: false });
    expect(appendAssistantMessage).not.toHaveBeenCalled();
  });

  it("refuses a retry once another question was asked since, instead of answering that other question", async () => {
    // Asked from a second tab after the first one failed.
    threadWith([message(QUESTION, "user", "Et la TVA ?"), message("m5", "user", "Et la remise ?")]);
    await expect(openAssistantConversation(member, affaire, { projectId, threadId, retryOf: QUESTION }))
      .rejects.toMatchObject({ status: 409, code: "ASSISTANT_RETRY_STALE" });
    threadWith([]);
    await expect(openAssistantConversation(member, affaire, { projectId, threadId, retryOf: QUESTION }))
      .rejects.toMatchObject({ status: 409, code: "ASSISTANT_RETRY_STALE" });
    await expect(openAssistantConversation(member, affaire, { projectId, threadId: null, retryOf: QUESTION })).rejects.toMatchObject({ status: 400 });
  });

  it("retries the last question with every earlier exchange in order, its own attempts left out", async () => {
    // Question A failed, was retried, and question B was asked and answered in a second tab before the retry ended.
    const saved = [
      { id: "qa", role: "user" as const, reply_to: null, content: "Quel est le total ?", status: "complete" as const },
      { id: "ra1", role: "assistant" as const, reply_to: "qa", content: "", status: "failed" as const },
      { id: QUESTION, role: "user" as const, reply_to: null, content: "Quelle est la remise ?", status: "complete" as const },
      { id: "rb", role: "assistant" as const, reply_to: QUESTION, content: "La remi", status: "interrupted" as const },
      { id: "ra2", role: "assistant" as const, reply_to: "qa", content: "Le total est de 100,00 €.", status: "complete" as const },
    ];
    threadWith(inConversationOrder(saved).map((row) => message(row.id, row.role, row.content, row.status)));
    const conversation = await openAssistantConversation(member, affaire, { projectId, threadId, retryOf: QUESTION });
    expect(conversation.history.map(({ id }) => id)).toEqual(["qa", "ra1", "ra2"]);
    expect(assistantHistoryInput(conversation.history)).toEqual([
      { role: "user", content: "Quel est le total ?" }, { role: "assistant", content: "Le total est de 100,00 €." },
    ]);
  });
});

describe("the saved history a question sends", () => {
  it("sends each earlier answer after its own question, failed attempts left out", () => {
    // Saved in this order: question A, question B from a second tab, answer B, then answer A.
    const saved = [
      { id: "qa", role: "user" as const, reply_to: null, content: "Quel est le total ?" },
      { id: "qb", role: "user" as const, reply_to: null, content: "Quelle est la remise ?" },
      { id: "rb", role: "assistant" as const, reply_to: "qb", content: "La remise est de 5 %." },
      { id: "ra", role: "assistant" as const, reply_to: "qa", content: "Le total est de 100,00 €." },
    ];
    const history = [...inConversationOrder(saved).map((row) => message(row.id, row.role, row.content)), message("rf", "assistant", "", "failed")];
    expect(assistantHistoryInput(history)).toEqual([
      { role: "user", content: "Quel est le total ?" }, { role: "assistant", content: "Le total est de 100,00 €." },
      { role: "user", content: "Quelle est la remise ?" }, { role: "assistant", content: "La remise est de 5 %." },
    ]);
  });
});

describe("the AI source of a question", () => {
  it("pins the plan grant before resolving its model, so that the answer is signed with that subscription", async () => {
    vi.mocked(resolveAiRequest).mockResolvedValue({
      ok: true, source: "chatgpt_plan", preferences: { model: "fixture-model", reasoningEffort: "high" }, connection: null,
    } as never);
    const access = await resolveAssistantAccess(context, { source: "chatgpt_plan", model: "fixture-model", effort: "high" });
    const grant = { profileId: "fixture", authorizationId: "fixture-authorization" };
    expect(vi.mocked(resolveAiRequest).mock.calls[0]?.[0]).toEqual({ ...context, connection: grant });
    expect(access).toEqual({ source: "chatgpt_plan", connection: grant, preferences: { model: "fixture-model", reasoningEffort: "high" } });
  });
});

describe("saving a question and its answer", () => {
  it("writes nothing for a question the member stopped, and deletes a conversation opened for it", async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(saveAssistantQuestion(opened({ thread: null }), "Total ?", null, stop.signal)).rejects.toThrow();
    expect(createAssistantThread).not.toHaveBeenCalled();
    expect(appendAssistantMessage).not.toHaveBeenCalled();

    // Stopped while the conversation was being opened: the question is not saved and the conversation goes.
    const late = new AbortController();
    vi.mocked(createAssistantThread).mockImplementation(async () => { late.abort(); return thread; });
    await expect(saveAssistantQuestion(opened({ thread: null }), "Total ?", null, late.signal)).rejects.toThrow();
    expect(appendAssistantMessage).not.toHaveBeenCalled();
    expect(deleteAssistantThread).toHaveBeenCalledExactlyOnceWith(threadId);
  });

  it("leaves no empty conversation when its first question cannot be saved, and keeps the one that already existed", async () => {
    vi.mocked(createAssistantThread).mockResolvedValue(thread);
    vi.mocked(appendAssistantMessage).mockRejectedValue(new Error("row security"));
    vi.mocked(deleteAssistantThread).mockRejectedValueOnce(new Error("unreachable"));
    // The undo is a best effort: the question's own error is the one told, even when the undo fails.
    await expect(saveAssistantQuestion(opened({ thread: null }), "Total ?", null)).rejects.toThrow("row security");
    expect(deleteAssistantThread).toHaveBeenCalledExactlyOnceWith(threadId);
    await expect(saveAssistantQuestion(opened(), "Total ?", null)).rejects.toThrow("row security");
    expect(deleteAssistantThread).toHaveBeenCalledOnce();
  });

  it("saves a new question at once, opening its conversation under the question's own words", async () => {
    vi.mocked(createAssistantThread).mockResolvedValue(thread);
    const question = "Que dit le CCTP sur la robinetterie des logements collectifs et sur les vannes d’isolement de chaque colonne montante ?";
    const asked = await saveAssistantQuestion(opened({ thread: null }), question, { screen: "estimate_editor", versionId });
    expect(createAssistantThread).toHaveBeenCalledExactlyOnceWith(projectId,
      "Que dit le CCTP sur la robinetterie des logements collectifs et sur les vannes…");
    expect(appendAssistantMessage).toHaveBeenCalledExactlyOnceWith(context, {
      threadId, role: "user", content: question, screen: { screen: "estimate_editor", versionId },
    });
    expect(asked).toMatchObject({ thread, opened: true });
    await saveAssistantQuestion(opened(), "Et la TVA ?", null);
    expect(createAssistantThread).toHaveBeenCalledOnce();
  });

  it("saves the answer linked to its question, with the model that wrote it and what it cost", async () => {
    const saved = await saveAssistantAnswer(opened(), threadId, QUESTION, outcome({
      provenance: { model: "fixture-model", reasoningEffort: "high" }, tokenUsage: usage,
      activity: [{ name: "lire_devis", activity: "Lecture du devis", ok: true }],
    }));
    expect(appendAssistantMessage).toHaveBeenCalledExactlyOnceWith(context, {
      threadId, role: "assistant", replyTo: QUESTION, status: "complete", content: "Réponse.", model: "fixture-model", reasoningEffort: "high",
      tokenUsage: usage, errorCode: null, activity: [{ name: "lire_devis", activity: "Lecture du devis", ok: true }],
    });
    expect(saved).toMatchObject({ message: { status: "complete" }, error: null });
  });

  it("saves a failed or interrupted answer with its reason, and nothing for an answer stopped before a word", async () => {
    const failure = { code: "AI_TIMEOUT", message: "La réponse a dépassé le délai autorisé." };
    expect(await saveAssistantAnswer(opened(), threadId, QUESTION, outcome({ status: "failed", content: "Le total", errorCode: "AI_TIMEOUT", failure })))
      .toMatchObject({ message: { status: "failed" }, error: failure });
    expect(await saveAssistantAnswer(opened(), threadId, QUESTION, outcome({ status: "interrupted", content: "", empty: true })))
      .toEqual({ message: null, error: null });
    expect(appendAssistantMessage).toHaveBeenCalledOnce();
  });

  it("still ends the answer when it cannot be saved, saying so", async () => {
    vi.mocked(appendAssistantMessage).mockRejectedValue(new Error("row security"));
    expect(await saveAssistantAnswer(opened(), threadId, QUESTION, outcome())).toEqual({
      message: null, error: { code: "AI_NOT_SAVED", message: "La réponse n’a pas pu être enregistrée. Elle reste affichée jusqu’au rechargement." },
    });
  });
});
