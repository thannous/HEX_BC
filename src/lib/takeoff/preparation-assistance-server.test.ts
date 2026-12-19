import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers({ host: "127.0.0.1:3000" })) }));
vi.mock("@/lib/ai/chatgpt-local-auth", () => ({ isLocalChatGptEnabled: vi.fn().mockReturnValue(false), assertLocalChatGptHost: vi.fn(), hasLocalChatGptPlanAccess: (profile: { accessToken?: string; refreshToken?: string; scopes: string[] }) => Boolean(profile.accessToken && profile.refreshToken && profile.scopes.includes("chatgpt.tokens.use.direct")) }));
vi.mock("@/lib/ai/chatgpt-local-store", () => ({ readChatGptStore: vi.fn() }));
vi.mock("@/lib/ai/structured-ai", () => ({ callStructuredAi: vi.fn() }));
vi.mock("@/lib/ai/decisions", () => ({ getOpenAiDecisionsCapability: vi.fn(), callOpenAiDecisions: vi.fn() }));
vi.mock("@/lib/ai/request-settings-server", () => ({
  AI_REQUEST_KEY_MISSING: "Configurez votre clé API OpenAI et son modèle dans Mon profil.",
  readAiRequestDefaultSource: vi.fn(), resolveAiRequest: vi.fn(),
}));
const keyAccess = vi.hoisted(() => ({ prepare: vi.fn(), execute: vi.fn() }));
vi.mock("@/lib/ai/access/openai-api", () => ({ openAiApiKeyAccess: () => keyAccess }));
import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import { formatUsdCeiling } from "@/lib/ai/access/openai-pricing";
import { AI_REQUEST_CEILINGS_NANO_USD } from "@/lib/ai/request-ceilings";
import { isLocalChatGptEnabled } from "@/lib/ai/chatgpt-local-auth";
import { readChatGptStore } from "@/lib/ai/chatgpt-local-store";
import { callOpenAiDecisions, getOpenAiDecisionsCapability } from "@/lib/ai/decisions";
import { AI_REQUEST_KEY_MISSING, readAiRequestDefaultSource, resolveAiRequest } from "@/lib/ai/request-settings-server";
import { callStructuredAi } from "@/lib/ai/structured-ai";
import { createEmptyTakeoffPreparation, evaluateTakeoffPreparation } from "@/lib/takeoff/preparation";
import { generateTakeoffPreparationAssistance, getTakeoffPreparationAssistanceCapabilities } from "@/lib/takeoff/preparation-assistance-server";

const owner = { userId: "user-a", tenantId: "tenant-a" };
function input() {
  const preparation = createEmptyTakeoffPreparation();
  preparation.sources = [{ document_id: "plan-a", document_name: "Plan R+1.pdf", source_version: "sha-a", revision: "A", kind: "plan",
    active: true, confirmed: false, pages: [1], file_path: "private-storage/plan.pdf", page_count: 1, plan_set_id: null, logical_document_id: null, content_hash: null, source_updated_at: null, mime_type: "application/pdf", page_triage: null }];
  return { owner, projectId: "project-a", preparation, sources: preparation.sources, revision: 1, sourceFingerprint: "sha-sources" };
}
const generated = { proposals: [
  { field: "scope.levels", values: ["R+1"], source_document_ids: ["plan-a"], explanation: "Niveau indiqué par la pièce" },
  { field: "scope.lots", values: ["Lot inventé"], source_document_ids: ["other-tenant-source"], explanation: "Référence invalide" },
], questions: [{ question: "La terrasse est-elle incluse ?", source_document_ids: ["plan-a"], explanation: "Zone à confirmer" }] };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readAiRequestDefaultSource).mockResolvedValue("chatgpt_plan");
  vi.mocked(isLocalChatGptEnabled).mockReturnValue(true);
  vi.mocked(readChatGptStore).mockResolvedValue({ selectedId: "profile-a", profiles: [{ id: "profile-a", model: "fixture-model", accessToken: "fixture", refreshToken: "fixture-refresh", scopes: ["chatgpt.tokens.use.direct"] }] } as never);
  vi.mocked(getOpenAiDecisionsCapability).mockReturnValue({ status: "disabled", model: "gpt-6-luna", billing: "separate_api", message: "Désactivé" });
  vi.mocked(callStructuredAi).mockResolvedValue({ data: generated, provider: "chatgpt", model: "fixture-model", tokenCount: 10 } as never);
});
afterEach(() => vi.unstubAllEnvs());

describe("structured preparation assistance", () => {
  it("proposes reading roles from the brief only for retained documents and asks for review on ambiguity", async () => {
    const request = input();
    const rule = { mode: "areas" as const, text: "Atelier uniquement, garder le niveau pour information." };
    request.preparation.scope.instruction = rule;
    const plan = request.sources[0];
    request.sources.push(
      { ...plan, document_id: "support", document_name: "Schéma.pdf", drawing_view: { kind: "synoptique" } },
      { ...plan, document_id: "niveau" },
      { ...plan, document_id: "atelier" },
      { ...plan, document_id: "locked", confirmed: true },
      { ...plan, document_id: "ambiguous", drawing_view: { kind: "coupe" } },
      { ...plan, document_id: "duplicate" },
      { ...plan, document_id: "missing" },
      { ...plan, document_id: "prescriptions", kind: "cctp" },
      { ...plan, document_id: "unselected", document_name: "Autre.pdf", active: false },
    );
    const roles = [["plan-a", "measure"], ["niveau", "consult"], ["atelier", "zone"], ["support", "cross_check"], ["locked", "consult"],
      ["ambiguous", "measure"], ["duplicate", "measure"], ["duplicate", "consult"], ["foreign", "measure"], ["prescriptions", "reference"]]
      .map(([document_id, role]) => ({ document_id, role, explanation: "Selon le périmètre" }));
    vi.mocked(callStructuredAi).mockResolvedValue({ data: { roles }, provider: "chatgpt", model: "fixture-model", tokenCount: 10 } as never);
    const before = structuredClone(request.preparation);
    const briefDocumentIds = request.sources.filter(s => s.active).map(s => s.document_id);
    const answer = await generateTakeoffPreparationAssistance({ ...request, brief: { summary: "Aménagement" }, briefDocumentIds });
    expect(answer.status).toBe("available");
    expect(answer.document_roles?.rows.map(r => [r.document_id, r.role])).toEqual([
      ["plan-a", "measure"], ["support", "cross_check"], ["niveau", "consult"], ["atelier", "zone"], ["locked", "review"],
      ["ambiguous", "review"], ["duplicate", "review"], ["missing", "review"], ["prescriptions", "reference"],
    ]);
    expect(answer.provenance.prompt_version).toBe("brief_document_roles_v2");
    expect(request.preparation).toEqual(before);
    const prompt = vi.mocked(callStructuredAi).mock.calls[0][0].prompt;
    expect(prompt).toContain(rule.text);
    expect(prompt).toContain("Aménagement");
    expect(prompt).not.toMatch(/Autre.pdf|private-storage/);
    expect(callStructuredAi).toHaveBeenCalledTimes(1);
    expect(callOpenAiDecisions).not.toHaveBeenCalled();
    expect(keyAccess.execute).not.toHaveBeenCalled();
  });

  it("rejects stale or unselected documents and missing instructions before any model call", async () => {
    const request = input();
    const ask = (briefDocumentIds: string[]) => generateTakeoffPreparationAssistance({ ...request, briefDocumentIds });
    expect((await ask(["plan-a"])).status).toBe("unavailable");
    request.preparation.scope.instruction = { mode: "areas", text: "Atelier uniquement" };
    expect((await ask(["plan-a", "foreign"])).status).toBe("unavailable");
    expect((await ask(["plan-a", "plan-a"])).status).toBe("unavailable");
    request.sources = [{ ...request.sources[0], source_version: "updated" }];
    expect((await ask(["plan-a"])).status).toBe("unavailable");
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(callOpenAiDecisions).not.toHaveBeenCalled();
  });

  it("returns sourced proposals only, without modifying or confirming existing preparation", async () => {
    const request = input();
    request.preparation.scope.levels = ["RDC"];
    request.preparation.scope.confirmed = true;
    const before = structuredClone(request.preparation);
    const result = await generateTakeoffPreparationAssistance({ ...request, instruction: "Ajouter R+1" });
    expect(result.status).toBe("available");
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0]).toMatchObject({ field: "scope.levels", values: ["R+1"], source_document_ids: ["plan-a"], status: "proposed" });
    expect(request.preparation).toEqual(before);
    expect(result.provenance).toMatchObject({ tenant_id: "tenant-a", project_id: "project-a", revision: 1, model: "fixture-model", token_count: 10 });
    const prompt = vi.mocked(callStructuredAi).mock.calls[0][0].prompt;
    expect(prompt).toContain("Ajouter R+1");
    expect(prompt).not.toContain("private-storage");
    expect(vi.mocked(callStructuredAi).mock.calls[0][1]).toEqual(owner);
  });

  it("keeps source-free exclusions tied to the full label and explicit intent", async () => {
    const request = input();
    const explanation = "Interprétation de la consigne saisie";
    vi.mocked(callStructuredAi).mockResolvedValue({ data: { proposals: [
      { field: "scope.exclusions", values: ["Locaux techniques"], source_document_ids: [], explanation },
      { field: "scope.exclusions", values: ["Parking"], source_document_ids: [], explanation },
      { field: "scope.exclusions", values: ["Locaux techniques", "Parking"], source_document_ids: [], explanation },
      { field: "scope.zones", values: ["Locaux techniques"], source_document_ids: [], explanation },
      { field: "conventions.unit", values: ["m"], source_document_ids: [], explanation },
      { field: "scope.exclusions", values: ["Locaux techniques"], source_document_ids: ["unknown-file"], explanation },
    ], questions: [] }, provider: "chatgpt", model: "fixture-model", tokenCount: 10 } as never);

    const result = await generateTakeoffPreparationAssistance({ ...request, instruction: "Ne pas considérer les locaux techniques. Unité m." });
    expect(result.proposals).toEqual([expect.objectContaining({ field: "scope.exclusions", values: ["Locaux techniques"], source_document_ids: [], origin: "instruction" })]);
    expect(request.preparation.scope.exclusions).toEqual([]);
    const withoutInstruction = await generateTakeoffPreparationAssistance(request);
    expect(withoutInstruction.proposals).toEqual([]);
    expect(withoutInstruction.provenance.preparation_fingerprint).not.toBe(result.provenance.preparation_fingerprint);
    for (const instruction of [
      "Inclure les locaux techniques.",
      "Exclure les locaux techniques ?",
      "Exclure les locaux techniques si le client le demande.",
    ]) {
      const { proposals } = await generateTakeoffPreparationAssistance({ ...request, instruction });
      expect(proposals, instruction).toEqual([]);
    }
    // A label cut short by the model gives way to the member's own words.
    const { proposals } = await generateTakeoffPreparationAssistance({ ...request, instruction: "Exclure les locaux techniques provisoires." });
    expect(proposals).toEqual([expect.objectContaining({ values: ["Locaux techniques provisoires"], source_document_ids: [], origin: "instruction" })]);
  });

  it("does not escalate after writing assistance fails", async () => {
    vi.mocked(callStructuredAi).mockRejectedValue(new Error("private provider error"));
    const result = await generateTakeoffPreparationAssistance(input());
    expect(result.status).toBe("failed");
    expect(result.proposals).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("private provider error");
    expect(callStructuredAi).toHaveBeenCalledTimes(1);
    expect(callOpenAiDecisions).not.toHaveBeenCalled();
  });

  it("keeps every blocking question despite a low or refused model priority", async () => {
    vi.mocked(getOpenAiDecisionsCapability).mockReturnValue({ status: "available", model: "gpt-6-luna", billing: "separate_api", message: "API" });
    vi.mocked(callOpenAiDecisions).mockResolvedValue({ status: "partial", message: "Réponses partielles", answers: [
      { name: "question_0", status: "answered", value: 0 }, { name: "question_1", status: "refused", value: null },
      { name: "next_action", status: "answered", value: "launch" },
    ], provenance: { request_fingerprint: "request-a", model: "gpt-6-luna", usage: { input_tokens: 20, output_tokens: 0, total_tokens: 20 } } } as never);
    const request = input();
    request.preparation.unknowns = [{ id: "height", question: "Quelle hauteur retenir ?", impact: "blocking", status: "open",
      answer: null, responsible: null, source_document_id: "plan-a", page: 1 }];
    const before = evaluateTakeoffPreparation(request.preparation);
    const result = await generateTakeoffPreparationAssistance(request);
    expect(result.decisions.ordered_question_ids).toContain("height");
    expect(result.decisions.ordered_question_ids).toHaveLength(2);
    expect(result.decisions.next_action).toBeNull();
    expect(evaluateTakeoffPreparation(request.preparation)).toEqual(before);
    expect(before.can_launch).toBe(false);
  });

  it("keeps a selected but unconfigured ChatGPT account distinct from the paid API", async () => {
    vi.mocked(isLocalChatGptEnabled).mockReturnValue(true);
    vi.mocked(readChatGptStore).mockResolvedValue({ selectedId: "profile-a", profiles: [{ id: "profile-a", model: null, accessToken: "fixture", refreshToken: "fixture-refresh", scopes: ["chatgpt.tokens.use.direct"] }] } as never);
    const capabilities = await getTakeoffPreparationAssistanceCapabilities(owner);
    expect(capabilities.writing).toMatchObject({ status: "unavailable", provider: "chatgpt", billing: "chatgpt_plan" });
    const result = await generateTakeoffPreparationAssistance(input());
    expect(result.status).toBe("unavailable");
    expect(callStructuredAi).not.toHaveBeenCalled();
  });

  it("never switches a confirmed key request to a newly selected subscription", async () => {
    vi.mocked(readAiRequestDefaultSource).mockResolvedValue("chatgpt_plan");
    const result = await generateTakeoffPreparationAssistance({ ...input(), offerId: "old-offer" });
    expect(result.status).toBe("unavailable");
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(keyAccess.prepare).not.toHaveBeenCalled();
  });

  it("writes with the member's own key, its model and its effort, when Mon profil chooses the key", async () => {
    vi.mocked(readAiRequestDefaultSource).mockResolvedValue("personal_api_key");
    vi.mocked(resolveAiRequest).mockResolvedValue({ ok: true, source: "personal_api_key",
      preferences: { model: "fixture-key-model", reasoningEffort: "low" }, connection: { id: "connection-a", version: 3 } } as never);
    keyAccess.prepare.mockImplementation(async (_owner, call) => ({ model: call.model, reasoningEffort: call.reasoningEffort }));
    keyAccess.execute.mockResolvedValue({ data: generated, model: "fixture-key-model", usage: { total: 42 }, costNanoUsd: 1_000, refused: false, schemaError: null });

    const result = await generateTakeoffPreparationAssistance(input());
    expect(resolveAiRequest).toHaveBeenCalledWith(owner, expect.objectContaining({ sourcePolicy: "profile" }), { source: "personal_api_key" });
    expect(keyAccess.prepare).toHaveBeenCalledWith(owner, expect.objectContaining({ model: "fixture-key-model", reasoningEffort: "low",
      expectedVersion: 3, expectedConnectionId: "connection-a", files: [] }));
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(result.capabilities.writing).toMatchObject({ status: "available", provider: "openai_api", billing: "personal_api_key" });
    expect(result.status).toBe("available");
    expect(result.proposals).toEqual([expect.objectContaining({ field: "scope.levels", values: ["R+1"] })]);
    expect(result.provenance).toMatchObject({ provider: "openai_api", model: "fixture-key-model", token_count: 42 });
  });

  it("reports a failed key call in fixed words, without trying the ChatGPT plan", async () => {
    vi.mocked(readAiRequestDefaultSource).mockResolvedValue("personal_api_key");
    vi.mocked(resolveAiRequest).mockResolvedValue({ ok: true, source: "personal_api_key",
      preferences: { model: "fixture-key-model", reasoningEffort: null }, connection: { id: "connection-a", version: 3 } } as never);
    keyAccess.prepare.mockResolvedValue({ model: "fixture-key-model" });
    keyAccess.execute.mockRejectedValue(new Error("private provider error"));
    const failed = await generateTakeoffPreparationAssistance(input());
    expect(failed).toMatchObject({ status: "failed", message: expect.stringMatching(/^L’API OpenAI n’a pas répondu/) });
    expect(JSON.stringify(failed)).not.toContain("private provider error");

    keyAccess.execute.mockRejectedValue(new ApiKeyError("AI_KEY_SPEND_LIMIT"));
    const limited = await generateTakeoffPreparationAssistance(input());
    expect(limited.message).toBe(new ApiKeyError("AI_KEY_SPEND_LIMIT").message);
    expect(callStructuredAi).not.toHaveBeenCalled();
  });

  it("keeps no answer past its ceiling or of an unknown cost, says why in French, and never turns to the plan", async () => {
    vi.mocked(readAiRequestDefaultSource).mockResolvedValue("personal_api_key");
    vi.mocked(resolveAiRequest).mockResolvedValue({ ok: true, source: "personal_api_key",
      preferences: { model: "fixture-key-model", reasoningEffort: null }, connection: { id: "connection-a", version: 3 } } as never);
    keyAccess.prepare.mockResolvedValue({ model: "fixture-key-model" });
    const ceiling = AI_REQUEST_CEILINGS_NANO_USD.generationOrDocument;
    keyAccess.execute.mockResolvedValue({ data: generated, model: "fixture-key-model", usage: { total: 42 }, costNanoUsd: ceiling + 1_000_000_000,
      refused: false, schemaError: null });
    const exceeded = await generateTakeoffPreparationAssistance(input());
    expect(exceeded).toMatchObject({ status: "failed", proposals: [], questions: [],
      message: `OpenAI a annoncé ${formatUsdCeiling(ceiling + 1_000_000_000)} pour cette assistance, au-delà de son plafond : ses propositions ne sont pas reprises. Vérifiez votre consommation OpenAI. Vos données sont conservées ; continuez manuellement.` });
    expect(exceeded.provenance).toMatchObject({ model: null, token_count: null });

    keyAccess.execute.mockResolvedValue({ data: generated, model: "fixture-key-model", usage: { total: 42 }, costNanoUsd: null, refused: false, schemaError: null });
    const unknown = await generateTakeoffPreparationAssistance(input());
    expect(unknown).toMatchObject({ status: "failed", proposals: [], questions: [],
      message: "Le coût de cet appel à OpenAI n’est pas connu : ses propositions ne sont pas reprises. Vérifiez votre consommation OpenAI. Vos données sont conservées ; continuez manuellement." });

    expect(keyAccess.execute).toHaveBeenCalledTimes(2);
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(readChatGptStore).not.toHaveBeenCalled();
  });

  it("names the missing key and calls nothing, even with a ChatGPT plan connected", async () => {
    vi.mocked(readAiRequestDefaultSource).mockResolvedValue("personal_api_key");
    vi.mocked(resolveAiRequest).mockResolvedValue({ ok: false, reason: "source_unavailable", message: AI_REQUEST_KEY_MISSING });
    const result = await generateTakeoffPreparationAssistance(input());
    expect(result).toMatchObject({ status: "unavailable", message: "Ajoutez votre clé API OpenAI dans Mon profil." });
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(keyAccess.prepare).not.toHaveBeenCalled();
  });

  it("writes with the ChatGPT plan when Mon profil chooses it, and never turns to the key", async () => {
    vi.mocked(callStructuredAi).mockRejectedValue(new Error("private provider error"));
    const failed = await generateTakeoffPreparationAssistance(input());
    expect(failed.status).toBe("failed");
    expect(callStructuredAi).toHaveBeenCalledTimes(1);
    expect(resolveAiRequest).not.toHaveBeenCalled();
    expect(keyAccess.prepare).not.toHaveBeenCalled();

    vi.mocked(readChatGptStore).mockResolvedValue({ selectedId: null, profiles: [] } as never);
    const missing = await generateTakeoffPreparationAssistance(input());
    expect(missing).toMatchObject({ status: "unavailable", message: "Connectez ChatGPT dans Mon profil." });
    expect(callStructuredAi).toHaveBeenCalledTimes(1);
    expect(keyAccess.prepare).not.toHaveBeenCalled();
  });

  it("proposes the consigne's explicit exclusions without any AI", async () => {
    vi.mocked(isLocalChatGptEnabled).mockReturnValue(false);
    const request = input();
    const result = await generateTakeoffPreparationAssistance({ ...request, instruction: "Locaux techniques hors lot. Pas de parking." });
    expect(result.status).toBe("unavailable");
    expect(result.proposals).toEqual([
      expect.objectContaining({ field: "scope.exclusions", values: ["Locaux techniques"], source_document_ids: [], origin: "instruction", status: "proposed" }),
      expect.objectContaining({ field: "scope.exclusions", values: ["Parking"], origin: "instruction" }),
    ]);
    const marché = await generateTakeoffPreparationAssistance({ ...request, instruction: "Les locaux techniques sont hors marché." });
    expect(marché.proposals).toEqual([expect.objectContaining({ values: ["Locaux techniques"] })]);
    for (const instruction of ["Locaux techniques hors lot sauf au R+1.", "Locaux techniques ou gaines hors lot.", "Compter les vannes, sans les locaux techniques."]) {
      const { proposals } = await generateTakeoffPreparationAssistance({ ...request, instruction });
      expect(proposals, instruction).toEqual([]);
    }
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(keyAccess.prepare).not.toHaveBeenCalled();
    expect(request.preparation.scope.exclusions).toEqual([]);
  });
});
