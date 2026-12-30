import { afterEach, expect, it, vi } from "vitest";
import { callLocalChatGptStructured } from "@/lib/ai/chatgpt-local-inference";
import { classifyAffaireIntakeDocument } from "./intake-classification";
import type { IntakeAiRunner } from "./intake-ai-server";

vi.mock("@/lib/ai/chatgpt-local-auth", () => ({
  getLocalChatGptCredential: async () => ({ accessToken: "fixture", model: "fixture", profileId: "fixture" }),
}));
vi.mock("@/lib/pdf/page-render-server", () => ({
  renderPdfPages: async () => ({ pageCount: 1, pages: [{ page: 1, text: "PLAN D'IMPLANTATION" }] }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const plan: IntakeAiRunner = {
  source: "chatgpt_plan",
  async run(_stage, options) {
    const answer = await callLocalChatGptStructured({ userId: "fixture", tenantId: "fixture" }, options, undefined, { model: "fixture", reasoningEffort: null });
    return { data: answer.data, receipt: { source: "chatgpt_plan", model: answer.model, reasoningEffort: null } };
  },
};

function classifyAfter(delay: number, modelDelay = 0) {
  vi.stubEnv("MERGEONE_INTAKE_DECISIONS", "0");
  // Exercise the real request deadline without sleeping or calling the service.
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => (ms === 15_000 ? modelDelay : delay) > ms
    ? AbortSignal.abort(new DOMException("PRIVATE_TIMEOUT", "TimeoutError"))
    : new AbortController().signal);
  vi.stubGlobal("fetch", vi.fn(async (_url, request: RequestInit) => {
    request.signal?.throwIfAborted();
    if (request.method !== "POST") return Response.json({
      models: [{ slug: "fixture", display_name: "Fixture", visibility: "list" }],
    });
    const text = JSON.stringify({ documentKind: "plans", confidence: 0.9 });
    const completed = { type: "response.completed", response: { status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text }] }] } };
    return new Response(`data: ${JSON.stringify(completed)}\n\n`);
  }));
  return classifyAffaireIntakeDocument({
    fileName: "piece.pdf", mimeType: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]).buffer, ai: plan,
  });
}

it("accepts a slow visual classification without retrying the request", async () => {
  const result = await classifyAfter(90_000);
  expect(result).toMatchObject({ analysisSucceeded: true, source: "ai", result: { documentKind: "plans" } });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("limits a timed out response to one document and retains the reason after local title detection", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const result = await classifyAfter(181_000);
  expect(result.analysisFailure).toMatchObject({ scope: "document", code: "AI_TIMEOUT", message: expect.stringMatching(/délai/) });
  expect(result.result.issues).toContain(`Analyse IA : ${result.analysisFailure?.message}`);
  expect(result.result.issues).toContain("Titre de plan repéré dans le PDF. Vérifiez le type de vue.");
  expect(result.result.issues.join(" ")).not.toContain("Mon profil");
  expect(JSON.stringify([log.mock.calls, result])).not.toContain("PRIVATE_TIMEOUT");
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("stops the selection if listing the models times out before a document is sent", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const result = await classifyAfter(0, 20_000);
  expect(result.analysisFailure?.scope).toBe("provider");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("keeps the key's own timeout policy and stops on a provider failure", async () => {
  vi.stubEnv("MERGEONE_INTAKE_DECISIONS", "0");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const run = vi.fn().mockRejectedValue(new DOMException("PRIVATE_TIMEOUT", "TimeoutError"));
  const result = await classifyAffaireIntakeDocument({
    fileName: "piece.pdf", mimeType: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]).buffer,
    ai: { source: "personal_api_key", run },
  });
  expect(run.mock.calls[0][1].timeoutMs).toBeUndefined();
  expect(result.analysisFailure?.scope).toBe("provider");
});
