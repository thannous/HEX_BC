import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/assistant/model", () => ({}));

import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import { StructuredAiError } from "@/lib/ai/structured-ai-diagnostic";
import type { AssistantStreamEvent } from "@/lib/assistant/conversation";
import { AssistantDocumentLedger } from "@/lib/assistant/document-citations";
import type { AssistantModelRequest, AssistantTool, CallAssistantModel } from "@/lib/assistant/loop";
import type { AssistantAccess } from "@/lib/assistant/model";

import { runAssistantTurn } from "./turn";

const usage = { inputTokens: 1, outputTokens: 1, reasoningTokens: 0, totalTokens: 2 };
const access = { source: "chatgpt_plan", preferences: { model: "fixture-model", reasoningEffort: "high" } } as AssistantAccess;
const cctp = "11111111-1111-4111-8111-111111111111";

/** The answer of one question: what the model was sent, what reached the browser, how it ended. */
async function turn(callModel: CallAssistantModel, { tools = [], stopped = new AbortController().signal, documents = new AssistantDocumentLedger() }: {
  tools?: AssistantTool[]; stopped?: AbortSignal; documents?: AssistantDocumentLedger;
} = {}) {
  const requests: AssistantModelRequest[] = [];
  const events: AssistantStreamEvent[] = [];
  const outcome = await runAssistantTurn({
    input: [{ role: "user", content: "Question ?" }], tools, access, documents, stopped, emit: (event) => events.push(event),
    model: { dispatched: () => requests.length > 0,
      callModel: (request, onDelta, signal) => { requests.push(structuredClone(request)); return callModel(request, onDelta, signal); } },
  });
  return { outcome, requests, events };
}

/** A read of pages 1 to 3 of a fictional CCTP, which this answer may then cite. */
function readTool(documents: AssistantDocumentLedger, to = 3): AssistantTool {
  return {
    name: "lire_piece", description: "Lit une pièce.", activity: "Lecture d’une pièce du dossier", input: z.object({}).passthrough(),
    run: async () => {
      documents.recordRead({ documentId: cctp, fileName: "CCTP.pdf", pagesTotal: 99, from: 1, to, pages: to, bytes: 10 });
      return { pages_lues: { de: 1, a: to } };
    },
  };
}

describe("one answer of the assistant", () => {
  it("ends complete with what it read, the model that wrote it and what it cost", async () => {
    const { outcome, events } = await turn(async (_request, onDelta) => {
      onDelta({ type: "text", delta: "La TVA est de 20,00 €." });
      return { text: "La TVA est de 20,00 €.", toolCalls: [], replayItems: [], usage };
    });
    expect(outcome).toEqual({
      status: "complete", content: "La TVA est de 20,00 €.", activity: [], errorCode: null, failure: null,
      provenance: { model: "fixture-model", reasoningEffort: "high" }, tokenUsage: usage, empty: false,
    });
    expect(events).toEqual([{ type: "text", delta: "La TVA est de 20,00 €." }]);
  });

  it("keeps a document citation only for a page this answer read, under the document's own name", async () => {
    const documents = new AssistantDocumentLedger();
    const answer = `Le CCTP impose du cuivre [[doc:${cctp}/2|art. 4]] ; la robinetterie est en [[doc:${cctp}/7|art. 9]].`;
    let calls = 0;
    const { outcome } = await turn(async (_request, onDelta) => {
      calls += 1;
      if (calls === 1) return { text: "", toolCalls: [{ callId: "c1", name: "lire_piece", arguments: "{}" }], replayItems: [], usage };
      onDelta({ type: "text", delta: answer });
      return { text: answer, toolCalls: [], replayItems: [], usage };
    }, { tools: [readTool(documents)], documents });
    expect(outcome.content).toBe(`Le CCTP impose du cuivre [[doc:${cctp}/2|CCTP.pdf, p. 2]] ; la robinetterie est en art. 9 (source non vérifiée).`);
    expect(outcome.activity).toEqual([{ name: "lire_piece", activity: "Lecture d’une pièce du dossier", ok: true }]);
  });

  it("keeps as text a citation written before the read that fetched its page, and starts a paragraph after a read", async () => {
    const documents = new AssistantDocumentLedger();
    let calls = 0;
    const { outcome } = await turn(async (_request, onDelta) => {
      calls += 1;
      const text = calls === 1 ? `Le CCTP dit [[doc:${cctp}/2|art. 4]].` : `Je confirme [[doc:${cctp}/2|art. 4]].`;
      onDelta({ type: "text", delta: text });
      return calls === 1
        ? { text, toolCalls: [{ callId: "c1", name: "lire_piece", arguments: "{}" }], replayItems: [], usage }
        : { text, toolCalls: [], replayItems: [], usage };
    }, { tools: [readTool(documents)], documents });
    expect(outcome).toMatchObject({ status: "complete",
      content: `Le CCTP dit art. 4 (source non vérifiée).\n\nJe confirme [[doc:${cctp}/2|CCTP.pdf, p. 2]].` });
  });

  it("keeps as text a citation of a page whose request failed, with what was written and why", async () => {
    const documents = new AssistantDocumentLedger();
    let calls = 0;
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { outcome } = await turn(async (_request, onDelta) => {
      calls += 1;
      if (calls === 1) return { text: "", toolCalls: [{ callId: "c1", name: "lire_piece", arguments: "{}" }], replayItems: [], usage };
      onDelta({ type: "text", delta: `Le CCTP dit [[doc:${cctp}/2|art. 4]]` });
      throw new StructuredAiError("AI_REQUEST_REJECTED", "ChatGPT a refusé le document ou le format demandé.", 400);
    }, { tools: [readTool(documents)], documents });
    expect(outcome).toMatchObject({
      status: "failed", content: "Le CCTP dit art. 4 (source non vérifiée)", errorCode: "AI_REQUEST_REJECTED",
      // Worded for the assistant's request, not for a document.
      failure: { code: "AI_REQUEST_REJECTED", message: expect.stringContaining("demande de l’assistant") },
      activity: [{ name: "lire_piece", activity: "Lecture d’une pièce du dossier", ok: true }], empty: false,
    });
    error.mockRestore();
  });

  it("keeps what was written when the provider fails mid-answer, and logs only the refusal and its status", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { outcome } = await turn(async (_request, onDelta) => {
      onDelta({ type: "text", delta: "Le total " });
      throw new StructuredAiError("AI_QUOTA", "Limite du forfait ChatGPT atteinte.", 429);
    });
    expect(outcome).toMatchObject({ status: "failed", content: "Le total", errorCode: "AI_QUOTA",
      failure: { code: "AI_QUOTA", message: "Limite du forfait ChatGPT atteinte." }, provenance: { model: "fixture-model" } });
    expect(error).toHaveBeenCalledWith("assistant_reply_failed", "AI_QUOTA", 429);
    error.mockRestore();
  });

  it("keeps the partial answer with a durable reason when the key's next request does not fit, and tells no error", async () => {
    const { outcome } = await turn(async (_request, onDelta) => {
      onDelta({ type: "text", delta: "Voici le total." });
      throw new ApiKeyError("AI_KEY_CEILING");
    });
    expect(outcome).toMatchObject({ status: "interrupted", content: "Voici le total.", errorCode: "AI_KEY_CEILING", failure: null, empty: false });
  });

  it("keeps what was written when the member stops the answer, without an error", async () => {
    const controller = new AbortController();
    const { outcome } = await turn(async (_request, onDelta, signal) => {
      onDelta({ type: "text", delta: "Le total est" });
      controller.abort();
      signal.throwIfAborted();
      throw new Error("unreachable");
    }, { stopped: controller.signal });
    expect(outcome).toMatchObject({ status: "interrupted", content: "Le total est", errorCode: null, failure: null, empty: false });
  });

  it("leaves nothing to keep for an answer stopped before a word or a read, and names no model that was never asked", async () => {
    const controller = new AbortController();
    controller.abort();
    const { outcome, requests } = await turn(async () => { throw new Error("never called"); }, { stopped: controller.signal });
    expect(requests).toEqual([]);
    expect(outcome).toMatchObject({ status: "interrupted", empty: true, provenance: {} });
  });

  it("fails, to be asked again, when the forced last request only asks for a tool", async () => {
    const documents = new AssistantDocumentLedger();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { outcome, requests } = await turn(async () => ({ text: "", toolCalls: [{ callId: "c1", name: "lire_piece", arguments: "{}" }], replayItems: [], usage }),
      { tools: [readTool(documents, 30)], documents });
    // The reading budget is spent: the second request is the last one and offers no tool.
    expect(requests.map((request) => request.toolsAllowed)).toEqual([true, false]);
    expect(outcome).toMatchObject({ status: "failed", errorCode: "AI_PROVIDER_FAILED", failure: { code: "AI_PROVIDER_FAILED" } });
  });
});
