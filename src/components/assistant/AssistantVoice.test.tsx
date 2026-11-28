import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { connectAssistantVoice, IDLE_VOICE } from "@/lib/assistant/voice-client";
import { VOICE_PLAN_UNAVAILABLE, type VoiceStart } from "@/lib/assistant/voice-contract";

import { AssistantVoice } from "./AssistantVoice";

vi.mock("@/lib/assistant/voice-client", async (importOriginal) => ({
  ...await importOriginal<object>(), connectAssistantVoice: vi.fn(),
}));

const input: VoiceStart = {
  userId: "fixture-member", tenantId: "fixture-tenant", history: [], scope: { kind: "page", context: { kind: "help" } },
  aiSettings: { source: "chatgpt_plan", model: "fixture-model", effort: null },
};

it("shows the payer and captions, then closes from the stop control and on unmount", async () => {
  const user = userEvent.setup();
  const stop = vi.fn();
  let update: Parameters<typeof connectAssistantVoice>[2] = () => {};
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    update = change;
    change({ ...IDLE_VOICE, status: "connecting" });
    return stop;
  });
  const { unmount } = render(<AssistantVoice input={input} blocked={false} />);
  expect(screen.getByText("Forfait ChatGPT")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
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

it("shows the refusal in French and the personal key rate before starting", async () => {
  const user = userEvent.setup();
  vi.mocked(connectAssistantVoice).mockImplementationOnce((_input, _audio, change) => {
    change({ ...IDLE_VOICE, status: "error", message: VOICE_PLAN_UNAVAILABLE });
    return vi.fn();
  });
  const { rerender } = render(<AssistantVoice key="plan" input={input} blocked={false} />);
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Enregistrez une clé API OpenAI dans Mon profil");
  rerender(<AssistantVoice key="key" input={{ ...input, aiSettings: { ...input.aiSettings, source: "personal_api_key" } }} blocked={false} />);
  expect(screen.getByText(/0,05 \$ US\/min active.*10 min max/)).toBeVisible();
});
