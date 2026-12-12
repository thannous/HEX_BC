import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadAssistantAiOptions } from "@/app/dashboard/_actions/assistant";
import { AiAccessCard } from "@/components/ai/AiAccessCard";
import { AssistantAiSettingsProvider, useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import { aiAccessApi } from "@/components/ai/ai-access-api";
import type { ApiKeyAccessState } from "@/lib/ai/access/contracts";
import { offeredOpenAiModels } from "@/lib/ai/access/openai-pricing";

vi.mock("@/app/dashboard/_actions/assistant", () => ({ loadAssistantAiOptions: vi.fn() }));
vi.mock("@/app/dashboard/_actions/chatgpt", () => ({ chooseChatGptPreferences: vi.fn() }));
vi.mock("@/components/ai/ChatGptConnectionCard", () => ({ ChatGptConnectionCard: () => null }));

let state: Extract<ApiKeyAccessState, { status: "saved" }>;
vi.mock("@/components/ai/ApiKeyAccessEntry", () => ({
  ApiKeyAccessEntry({ onStateChange }: { onStateChange(value: ApiKeyAccessState): void }) {
    useEffect(() => onStateChange(state), [onStateChange]);
    return null;
  },
}));

function AssistantSource() {
  const assistant = useAssistantAiSettings()!;
  return <button onClick={assistant.refresh}>{assistant.options?.defaultSource ?? (assistant.error ? "Réessayer" : "Ouvrir")}</button>;
}

const astra = "gpt-6.3-astra";
const terra = "gpt-6.1-terra";
const sol = "gpt-6.2-sol";
const connectionId = "768402c7-8fa9-48bb-8e16-11a82318fc1b";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("Mon profil and an already opened assistant", () => {
  it("discards the previous payer on a failed refresh and recovers on retry without refetching on profile mount", async () => {
    state = {
      status: "saved",
      connection: {
        provider: "openai", place: "local", placeLabel: "Sur ce Mac", suffix: "demo", version: 1, connectionId,
        verification: "models_listed", savedAt: "2026-12-12T10:00:00Z", lastUsedAt: null, lastTest: null,
        offeredModels: offeredOpenAiModels(new Set([astra])),
      },
      analysisPreferences: { billingSource: "personal_api_key", apiModel: astra, apiReasoningEffort: "high" },
    };
    vi.mocked(loadAssistantAiOptions)
      .mockResolvedValueOnce({ ok: true, data: { defaultSource: "personal_api_key", sources: {}, keyConnectionId: connectionId } })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true, data: { defaultSource: "chatgpt_plan", sources: {}, keyConnectionId: connectionId } });
    vi.spyOn(aiAccessApi, "saveAnalysisPreferences").mockImplementation(async analysisPreferences => ({ ...state, analysisPreferences }));
    function Dashboard() {
      const [profile, show] = useState(false);
      return <><AssistantSource />{profile ? <AiAccessCard /> : <button onClick={() => show(true)}>Profil</button>}</>;
    }
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <AssistantAiSettingsProvider userId="membre" tenantId="équipe"><Dashboard /></AssistantAiSettingsProvider>
      </SWRConfig>
    );
    fireEvent.click(screen.getByText("Ouvrir"));
    await screen.findByText("personal_api_key");
    fireEvent.click(screen.getByText("Profil"));
    const source = await screen.findByLabelText("Source");
    expect(loadAssistantAiOptions).toHaveBeenCalledTimes(1);
    fireEvent.change(source, { target: { value: "chatgpt_plan" } });
    fireEvent.click(await screen.findByText("Réessayer"));
    await screen.findByText("chatgpt_plan");
    expect(loadAssistantAiOptions).toHaveBeenCalledTimes(3);
  });

  it.each([
    { listed: true, tested: null, saved: null, model: astra, effort: "high" },
    { listed: true, tested: null, saved: terra, model: terra, effort: "xhigh" },
    { listed: false, tested: astra, saved: null, model: astra, effort: "high" },
    { listed: false, tested: sol, saved: null, model: sol, effort: "medium" },
  ])("picks $model / $effort for a listed=$listed key, tested=$tested, saved=$saved", async ({ listed, tested, saved, model, effort }) => {
    const at = "2026-12-12T10:00:00Z";
    state = {
      status: "saved",
      connection: {
        provider: "openai", place: "local", placeLabel: "Sur ce Mac", suffix: "demo", version: 1, connectionId,
        verification: listed ? "models_listed" : "model_tested", savedAt: at, lastUsedAt: null,
        lastTest: tested ? { at, model: tested } : null,
        offeredModels: offeredOpenAiModels(listed ? new Set([terra, astra]) : null),
      },
      analysisPreferences: { billingSource: "chatgpt_plan", apiModel: saved, ...(saved ? { apiReasoningEffort: "xhigh" } : {}) },
    };
    vi.mocked(loadAssistantAiOptions).mockImplementation(async () => ({
      ok: true, data: { defaultSource: state.analysisPreferences!.billingSource, sources: {}, keyConnectionId: connectionId },
    }));
    const save = vi.spyOn(aiAccessApi, "saveAnalysisPreferences").mockImplementation(async analysisPreferences => {
      state = { ...state, analysisPreferences };
      return state;
    });
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <AssistantAiSettingsProvider userId="membre" tenantId="équipe">
          <AssistantSource />
          <AiAccessCard />
        </AssistantAiSettingsProvider>
      </SWRConfig>
    );
    expect(loadAssistantAiOptions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Ouvrir"));
    await screen.findByText("chatgpt_plan");
    fireEvent.change(screen.getByLabelText("Source"), { target: { value: "personal_api_key" } });
    await waitFor(() => expect(save).toHaveBeenCalledWith({
      billingSource: "personal_api_key", apiModel: model, apiReasoningEffort: effort,
    }, connectionId));
    await screen.findByText("personal_api_key");
    expect(loadAssistantAiOptions).toHaveBeenCalledTimes(2);
    const restore = screen.queryByRole("button", { name: "Rétablir les réglages par défaut" });
    if (saved) {
      fireEvent.click(restore!);
      await waitFor(() => expect(save).toHaveBeenLastCalledWith({
        billingSource: "personal_api_key", apiModel: astra, apiReasoningEffort: "high",
      }, connectionId));
    } else {
      expect(restore).toBeNull();
    }
  });
});
