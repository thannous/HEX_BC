import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
afterEach(() => { vi.restoreAllMocks(); });

function voice(options: AssistantAiOptions, onAnswer = vi.fn(), onStateChange = vi.fn()) {
  return render(<AssistantVoice input={input} options={options} blocked={false} onAnswer={onAnswer} onStateChange={onStateChange}>
    {({ active, mic, bar, notice }) => <div>{active ? bar : mic}{notice}</div>}
  </AssistantVoice>);
}

it("describes the price on the microphone, folds into the voice bar, adds each written answer once and stops", async () => {
  const user = userEvent.setup();
  const stop = vi.fn();
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  let update: Parameters<typeof connectAssistantVoice>[2] = () => {};
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    update = change;
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop, selectLine: vi.fn() };
  });
  const onAnswer = vi.fn();
  const onStateChange = vi.fn();
  const { unmount } = voice(withKey, onAnswer, onStateChange);
  const mic = screen.getByRole("button", { name: "Démarrer la voix" });
  expect(mic).toHaveAccessibleDescription(/0,05 \$ US\/min active.*10 min max/);
  await user.click(mic);
  expect(connectAssistantVoice).toHaveBeenCalledWith({ ...input, aiSettings: {
    source: "personal_api_key", model: "key-model", effort: null, connectionId: withKey.keyConnectionId,
  } }, expect.any(HTMLAudioElement), expect.any(Function), undefined);
  expect(screen.getByRole("status")).toHaveTextContent("Connexion du micro");
  expect(screen.queryByRole("button", { name: "Démarrer la voix" })).not.toBeInTheDocument();
  act(() => update({ ...IDLE_VOICE, status: "listening", startedAt: now - 134_400 }));
  expect(screen.getByRole("status")).toHaveTextContent("À l’écoute");
  expect(screen.getByText("02:14 / 10:00")).toBeVisible();
  expect(screen.getByText("≈ 0,11 $")).toBeVisible();
  const speaking = {
    ...IDLE_VOICE, status: "speaking" as const, startedAt: now - 134_400, transcript: "Bonjour.\n\nL’écart est d’environ 2 140 euros HT.",
    answers: [{ id: "rep-1", text: "L’écart est de 2 140,50 € HT." }], activities: ["Comparaison de deux devis"],
  };
  act(() => update(speaking));
  act(() => update({ ...speaking, transcript: speaking.transcript + " Autre chose ?" }));
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(onAnswer).toHaveBeenCalledWith({ id: "rep-1", text: "L’écart est de 2 140,50 € HT." });
  expect(onStateChange).toHaveBeenLastCalledWith({ active: true, activities: ["Comparaison de deux devis"] });
  expect(screen.getByRole("status")).toHaveTextContent("L’assistant parle");
  expect(screen.getByText("« L’écart est d’environ 2 140 euros HT. Autre chose ? »")).toBeVisible();
  expect(screen.getByRole("region", { name: "Transcription de la réponse vocale" })).toHaveTextContent("Bonjour. L’écart est d’environ");
  await user.click(screen.getByRole("button", { name: "Arrêter la voix" }));
  expect(stop).toHaveBeenCalledTimes(1);
  act(() => update({ ...IDLE_VOICE, status: "ended" }));
  expect(onStateChange).toHaveBeenLastCalledWith({ active: false, activities: [] });
  expect(screen.getByRole("status")).toHaveTextContent("Session vocale terminée");
  expect(screen.queryByRole("button", { name: "Arrêter la voix" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  unmount();
  expect(stop).toHaveBeenCalledTimes(2);
});

it("keeps voice disabled without a key and explains it on hover", async () => {
  const user = userEvent.setup();
  voice(planOnly);
  expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeDisabled();
  await user.hover(screen.getByTestId("assistant-voice-unavailable"));
  expect(await screen.findByRole("tooltip")).toHaveTextContent("La voix est disponible uniquement avec une clé API OpenAI.");
  expect(connectAssistantVoice).not.toHaveBeenCalled();
});
