import { beforeEach, expect, it, vi } from "vitest";

import { AI_REQUEST_PROFILE_UNREADABLE } from "@/lib/ai/request-settings";
import { getMaterialRequestPhotoAnalysisAvailability } from "./document-analysis-server";

const { state, plan } = vi.hoisted(() => ({ state: vi.fn(), plan: vi.fn() }));
vi.mock("@/lib/ai/access/openai-api", () => ({ openAiApiKeyAccess: () => ({ state }) }));
vi.mock("@/lib/ai/chatgpt-local-auth", () => ({ isLocalChatGptEnabled: () => true }));
vi.mock("@/lib/ai/structured-ai", () => ({ getStructuredAiAvailability: plan }));

const owner = { tenantId: "equipe-fictive", userId: "membre-fictif" };
beforeEach(() => {
  vi.resetAllMocks();
  plan.mockResolvedValue({ available: true, message: "Forfait connecté." });
});

it.each(["personal_api_key", "chatgpt_plan"])("keeps the selected photo payer %s during profile upgrade", async (billingSource) => {
  state.mockResolvedValue({ status: "empty", notice: "Nouvelle saisie nécessaire.", noticeCode: "AI_KEY_PROFILE_REQUIRED",
    analysisPreferences: { billingSource } });
  const result = await getMaterialRequestPhotoAnalysisAvailability(owner);
  if (billingSource === "personal_api_key") {
    expect(result).toMatchObject({ status: "unavailable", message: expect.stringContaining("Vérifier et enregistrer") });
    expect(plan).not.toHaveBeenCalled();
  } else {
    expect(result.status).toBe("available");
    expect(plan).toHaveBeenCalledOnce();
  }
});

it("does not consult the plan if profile protection failed", async () => {
  state.mockResolvedValue({ status: "unavailable", notice: "Autre protection." });
  expect(await getMaterialRequestPhotoAnalysisAvailability(owner))
    .toEqual({ status: "unavailable", message: AI_REQUEST_PROFILE_UNREADABLE });
  expect(plan).not.toHaveBeenCalled();
});
