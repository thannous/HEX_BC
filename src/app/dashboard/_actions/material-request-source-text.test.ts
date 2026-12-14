import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/material-requests/server-shared", () => ({ requireProjectAccess: vi.fn() }));
vi.mock("@/lib/ai/structured-ai", () => ({ callStructuredAi: vi.fn(), getStructuredAiAvailability: vi.fn() }));
vi.mock("@/lib/ai/api-key-structured-call", () => ({ callApiKeyStructured: vi.fn() }));
vi.mock("@/lib/ai/request-settings-server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ai/request-settings-server")>(),
  readAiRequestDefaultSource: vi.fn(), readAiRequestOptions: vi.fn(), resolveAiRequest: vi.fn(),
}));

import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import { callApiKeyStructured } from "@/lib/ai/api-key-structured-call";
import {
  AI_REQUEST_KEY_MISSING, readAiRequestDefaultSource, readAiRequestOptions, resolveAiRequest,
} from "@/lib/ai/request-settings-server";
import { callStructuredAi, getStructuredAiAvailability } from "@/lib/ai/structured-ai";
import { requireProjectAccess } from "@/lib/material-requests/server-shared";

import { readMaterialRequestTextAiAvailability, suggestMaterialRequestText } from "./material-request-source-text";

const PROJECT = "aaaaaaaa-0000-4000-8000-000000000020";
const context = { userId: "aaaaaaaa-0000-4000-8000-000000000001", tenantId: "aaaaaaaa-0000-4000-8000-000000000010" };
const PREFERENCES = { model: "modele-fictif", reasoningEffort: "medium" } as const;
const KEY = { ok: true, source: "personal_api_key", preferences: PREFERENCES, connection: { id: "cle-fictive", version: 2 } } as const;
const PLAN = { ok: true, source: "chatgpt_plan", preferences: PREFERENCES, connection: null } as const;
// A fictional request whose split leaves the need without quantity: the review is asked.
const texts = ["Prévoir des coudes cuivre pour la chaufferie"];
const answer = { data: { lines: [] } };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireProjectAccess).mockResolvedValue({ context } as never);
  vi.mocked(callStructuredAi).mockResolvedValue(answer as never);
  vi.mocked(callApiKeyStructured).mockResolvedValue({ ...answer, model: PREFERENCES.model, reasoningEffort: "medium" } as never);
});

describe("relecture du texte d’une demande de matériel", () => {
  it("reads on the member's key, imposed by the profile, within a short question's ceiling, and never on the plan", async () => {
    vi.mocked(resolveAiRequest).mockResolvedValue(KEY as never);
    await expect(suggestMaterialRequestText({ projectId: PROJECT, texts })).resolves.toMatchObject({ ok: true });
    expect(resolveAiRequest).toHaveBeenCalledWith(context, { allowedSources: ["chatgpt_plan", "personal_api_key"], sourcePolicy: "profile" }, { expectedConnectionId: undefined });
    expect(callApiKeyStructured).toHaveBeenCalledExactlyOnceWith(context, expect.objectContaining({
      preferences: PREFERENCES, connection: KEY.connection, ceilingNanoUsd: 5_410_000_000,
    }));
    expect(callStructuredAi).not.toHaveBeenCalled();
  });

  it("reads on the plan with the profile's model and effort when the profile names the plan", async () => {
    vi.mocked(resolveAiRequest).mockResolvedValue(PLAN as never);
    await expect(suggestMaterialRequestText({ projectId: PROJECT, texts })).resolves.toMatchObject({ ok: true });
    expect(callStructuredAi).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ timeoutMs: 20_000 }), undefined, PREFERENCES);
    expect(callApiKeyStructured).not.toHaveBeenCalled();
  });

  it("says the key is missing, with the profile's own message, and calls nothing", async () => {
    vi.mocked(resolveAiRequest).mockResolvedValue({ ok: false, reason: "source_unavailable", message: AI_REQUEST_KEY_MISSING } as never);
    await expect(suggestMaterialRequestText({ projectId: PROJECT, texts })).resolves.toEqual({ ok: false, message: AI_REQUEST_KEY_MISSING });
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(callApiKeyStructured).not.toHaveBeenCalled();
  });

  it("keeps the key's own refusal and words any other failure without naming ChatGPT", async () => {
    vi.mocked(resolveAiRequest).mockResolvedValue(KEY as never);
    vi.mocked(callApiKeyStructured).mockRejectedValueOnce(new ApiKeyError("AI_KEY_CEILING"));
    const refused = await suggestMaterialRequestText({ projectId: PROJECT, texts });
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining(new ApiKeyError("AI_KEY_CEILING").message) });
    vi.mocked(callApiKeyStructured).mockRejectedValueOnce(new Error("réponse perdue"));
    const failed = await suggestMaterialRequestText({ projectId: PROJECT, texts });
    expect(failed).toEqual({ ok: false, message: "La relecture par l’IA est indisponible. Vous pouvez corriger les lignes dans l’aperçu." });
  });

  it("offers the review to a key default whose key is ready, without opening it or asking the plan", async () => {
    vi.mocked(readAiRequestDefaultSource).mockResolvedValue("personal_api_key");
    vi.mocked(readAiRequestOptions).mockResolvedValue({ defaultSource: "personal_api_key", options: { personal_api_key: KEY } } as never);
    await expect(readMaterialRequestTextAiAvailability(PROJECT)).resolves.toBe(true);
    expect(getStructuredAiAvailability).not.toHaveBeenCalled();
    vi.mocked(readAiRequestOptions).mockResolvedValue({ defaultSource: "personal_api_key",
      options: { personal_api_key: { ok: false, reason: "source_unavailable", message: AI_REQUEST_KEY_MISSING } } } as never);
    await expect(readMaterialRequestTextAiAvailability(PROJECT)).resolves.toBe(false);
  });
});
