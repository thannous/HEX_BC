import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import type { AssistantAiOptions } from "@/lib/assistant/request-settings";
import { connectAssistantVoice, IDLE_VOICE } from "@/lib/assistant/voice-client";
import type { VoiceStart } from "@/lib/assistant/voice-contract";

import { AssistantVoice } from "./AssistantVoice";

vi.mock("@/lib/assistant/voice-client", async (importOriginal) => ({
  ...await importOriginal<object>(), connectAssistantVoice: vi.fn(),
}));

const input: Omit<VoiceStart, "aiSettings"> = {
  userId: "fixture-member", tenantId: "fixture-tenant", history: [], scope: { kind: "page", context: { kind: "help" } },
};
const planOnly: AssistantAiOptions = { defaultSource: "chatgpt_plan", keyConnectionId: null,
  sources: { chatgpt_plan: { available: true, message: "", preferences: { model: "plan-model", reasoningEffort: null },
    models: [{ id: "plan-model", name: "Plan", reasoningEfforts: [], defaultReasoningEffort: null }] } } };
const withKey: AssistantAiOptions = { ...planOnly, keyConnectionId: "9fa6211a-c303-4db4-b6a6-4678dbf80709",
  sources: { ...planOnly.sources, personal_api_key: { available: true, message: "",
    preferences: { model: "key-model", reasoningEffort: null },
    models: [{ id: "key-model", name: "API", reasoningEfforts: [], defaultReasoningEffort: null }] } } };

beforeEach(() => { vi.mocked(connectAssistantVoice).mockReset(); });

it("shows the payer and captions, then closes from the stop control and on unmount", async () => {
  const user = userEvent.setup();
  const stop = vi.fn();
  let update: Parameters<typeof connectAssistantVoice>[2] = () => {};
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    update = change;
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop, selectLine: vi.fn() };
  });
  const { unmount } = render(<AssistantVoice input={input} options={withKey} blocked={false} />);
  expect(screen.getByText(/0,05 \$ US\/min active.*10 min max/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  expect(connectAssistantVoice).toHaveBeenCalledWith({ ...input, aiSettings: {
    source: "personal_api_key", model: "key-model", effort: null, connectionId: withKey.keyConnectionId,
  } }, expect.any(HTMLAudioElement), expect.any(Function), undefined);
  expect(screen.getByRole("status")).toHaveTextContent("Connexion du micro");
  act(() => update({ ...IDLE_VOICE, status: "listening" }));
  expect(screen.getByRole("status")).toHaveTextContent("À l’écoute");
  act(() => update({
    ...IDLE_VOICE, status: "speaking", transcript: "L’écart est d’environ 2 140 euros HT.",
    answers: [{ id: "rep-1", text: "L’écart est de 2 140,50 € HT." }], activities: ["Comparaison de deux devis"],
  }));
  expect(screen.getByRole("status")).toHaveTextContent("L’assistant parle");
  expect(screen.getByRole("region", { name: "Réponses de l’assistant vocal" })).toHaveTextContent("L’écart est de 2 140,50 € HT.");
  expect(screen.getByRole("region", { name: "Transcription de la réponse vocale" })).toHaveTextContent("environ 2 140 euros HT");
  expect(screen.getByRole("list", { name: "Lectures de l’assistant vocal" })).toHaveTextContent("Comparaison de deux devis");
  await user.click(screen.getByRole("button", { name: "Arrêter la voix" }));
  expect(stop).toHaveBeenCalledTimes(1);
  act(() => update({ ...IDLE_VOICE, status: "ended" }));
  expect(screen.getByRole("status")).toHaveTextContent("Session vocale terminée");
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  unmount();
  expect(stop).toHaveBeenCalledTimes(2);
});

it("keeps voice disabled without a key and explains it on hover", async () => {
  const user = userEvent.setup();
  render(<AssistantVoice input={input} options={planOnly} blocked={false} />);
  expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeDisabled();
  await user.hover(screen.getByTestId("assistant-voice-unavailable"));
  expect(await screen.findByRole("tooltip")).toHaveTextContent("La voix est disponible uniquement avec une clé API OpenAI.");
  expect(connectAssistantVoice).not.toHaveBeenCalled();
});
