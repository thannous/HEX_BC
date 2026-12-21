import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { assistantTurnSettings } from "@/components/ai/AssistantAiSettings";
import { defaultAiRequestSettings } from "@/lib/ai/request-settings";
import type { AssistantAiOptions } from "@/lib/assistant/request-settings";
import { connectAssistantVoice, createVoiceDisplay, IDLE_VOICE } from "@/lib/assistant/voice-client";
import type { VoiceStart } from "@/lib/assistant/voice-contract";

import { createTakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";
import { createTakeoffToolViewStore } from "@/components/takeoff/takeoff-tool-view";

import { useAssistantVoice, type VoiceAnswer } from "./AssistantVoice";
import { AssistantInteractionContext } from "./interaction-context";

vi.mock("@/lib/assistant/voice-client", async (importOriginal) => ({
  ...await importOriginal<object>(), connectAssistantVoice: vi.fn(),
}));

const input: Omit<VoiceStart, "aiSettings"> = {
  userId: "fixture-member", tenantId: "fixture-tenant", history: [], scope: { context: { kind: "help" } },
};
const planOnly: AssistantAiOptions = { defaultSource: "chatgpt_plan", keyConnectionId: null,
  sources: { chatgpt_plan: { available: true, message: "", preferences: { model: "plan-model", reasoningEffort: null },
    models: [{ id: "plan-model", name: "Plan", reasoningEfforts: [], defaultReasoningEffort: null }] } } };
const withKey: AssistantAiOptions = { ...planOnly, defaultSource: "personal_api_key", keyConnectionId: "9fa6211a-c303-4db4-b6a6-4678dbf80709",
  sources: { ...planOnly.sources, personal_api_key: { available: true, message: "",
    preferences: { model: "key-model", reasoningEffort: null },
    models: [{ id: "key-model", name: "API", reasoningEfforts: [], defaultReasoningEffort: null }] } } };

let update: Parameters<typeof connectAssistantVoice>[2] = () => {};
const stop = vi.fn();
const setMicrophoneMuted = vi.fn();
beforeEach(() => {
  vi.mocked(connectAssistantVoice).mockReset();
  stop.mockReset();
  setMicrophoneMuted.mockReset();
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    update = change;
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop, setMicrophoneMuted, selectLine: vi.fn() };
  });
});
afterEach(() => { vi.restoreAllMocks(); });

/** A conversation as the panels draw it: the bar while the voice runs, the composer (hidden then) with its microphone. */
function Conversation({ options, sessionKey = "page-1", enabled = true, onAnswer = vi.fn() }: {
  options: AssistantAiOptions; sessionKey?: string; enabled?: boolean; onAnswer?: (answer: VoiceAnswer) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const voice = useAssistantVoice({
    selection: assistantTurnSettings(defaultAiRequestSettings(options.defaultSource, options.sources), options),
    enabled, sessionKey, input, follows: "selection", options, blocked: false, onAnswer, root, returnFocus: () => field.current,
  });
  return (
    <div>
      <section id="mergeone-assistant">
        <div ref={root}>
          {voice.media}
          <ul aria-label="Lectures en cours">{voice.activities.map((activity) => <li key={activity}>{activity}</li>)}</ul>
          {voice.bar}
          <form hidden={voice.active}>
            <textarea ref={field} aria-label="Message" />
            {voice.mic}
            {voice.notice}
          </form>
        </div>
      </section>
      <button type="button">Ligne du devis</button>
    </div>
  );
}

it("names the microphone action and its price on hover", async () => {
  render(<Conversation options={withKey} />);
  await userEvent.setup().hover(screen.getByRole("button", { name: "Démarrer la voix" }));
  expect(await screen.findByRole("tooltip")).toHaveTextContent(/Démarrer la voix.*0,05 \$ US\/min/);
  expect(connectAssistantVoice).not.toHaveBeenCalled();
});

it("describes the price on the microphone, folds into the voice bar, adds each written answer once and stops", async () => {
  const user = userEvent.setup();
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  const onAnswer = vi.fn();
  const { unmount } = render(<Conversation options={withKey} onAnswer={onAnswer} />);
  const mic = screen.getByRole("button", { name: "Démarrer la voix" });
  expect(mic).toHaveAccessibleDescription(/0,05 \$ US\/min active.*10 min max/);
  await user.click(mic);
  expect(connectAssistantVoice).toHaveBeenCalledWith({ ...input, aiSettings: {
    source: "personal_api_key", model: "key-model", effort: null, connectionId: withKey.keyConnectionId,
  } }, expect.any(HTMLAudioElement), expect.any(Function), undefined, expect.any(Function));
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
  expect(onAnswer).toHaveBeenCalledWith({ id: "rep-1", text: "L’écart est de 2 140,50 € HT.", activities: ["Comparaison de deux devis"] });
  expect(within(screen.getByRole("list", { name: "Lectures en cours" })).getByText("Comparaison de deux devis")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("L’assistant parle");
  expect(screen.getByText("« L’écart est d’environ 2 140 euros HT. Autre chose ? »")).toBeVisible();
  expect(screen.getByRole("region", { name: "Transcription de la réponse vocale" })).toHaveTextContent("Bonjour. L’écart est d’environ");
  await user.click(screen.getByRole("button", { name: "Arrêter la voix" }));
  expect(stop).toHaveBeenCalledTimes(1);
  act(() => update({ ...IDLE_VOICE, status: "ended" }));
  expect(screen.getByRole("list", { name: "Lectures en cours" })).toBeEmptyDOMElement();
  expect(screen.getByRole("status")).toHaveTextContent("Session vocale terminée");
  expect(screen.queryByRole("button", { name: "Arrêter la voix" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  unmount();
  expect(stop).toHaveBeenCalledTimes(2);
});

it("switches the microphone control and status within the running conversation", async () => {
  const user = userEvent.setup();
  render(<Conversation options={withKey} />);
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  act(() => update({ ...IDLE_VOICE, status: "listening" }));
  await user.click(screen.getByRole("button", { name: "Couper le micro" }));
  expect(setMicrophoneMuted).toHaveBeenLastCalledWith(true);
  act(() => update({ ...IDLE_VOICE, status: "listening", microphoneMuted: true }));
  expect(screen.getByRole("status")).toHaveTextContent("Micro coupé");
  await user.click(screen.getByRole("button", { name: "Réactiver le micro" }));
  expect(setMicrophoneMuted).toHaveBeenLastCalledWith(false);
  act(() => update({ ...IDLE_VOICE, status: "listening" }));
  expect(screen.getByRole("status")).toHaveTextContent("À l’écoute");
  expect(stop).not.toHaveBeenCalled();
  expect(connectAssistantVoice).toHaveBeenCalledOnce();
});

it("hands each answer the readings made since the previous one", async () => {
  const user = userEvent.setup();
  const onAnswer = vi.fn();
  render(<Conversation options={withKey} onAnswer={onAnswer} />);
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  const first = { ...IDLE_VOICE, status: "speaking" as const, activities: ["Lecture du devis"], answers: [{ id: "a", text: "Première." }] };
  act(() => update(first));
  act(() => update({ ...first, activities: [...first.activities, "Lecture des lignes du devis", "Lecture d’une pièce"],
    answers: [...first.answers, { id: "b", text: "Seconde." }] }));
  expect(onAnswer.mock.calls.map(([answer]) => answer)).toEqual([
    { id: "a", text: "Première.", activities: ["Lecture du devis"] },
    { id: "b", text: "Seconde.", activities: ["Lecture des lignes du devis", "Lecture d’une pièce"] },
  ]);
});

it("hands each answer its own readings beyond the last 24 the client keeps", async () => {
  const user = userEvent.setup();
  let display: ReturnType<typeof createVoiceDisplay> | null = null;
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    display = createVoiceDisplay(change, vi.fn(), vi.fn());
    display.onMedia(JSON.stringify({ type: "session.started" }));
    return { stop, setMicrophoneMuted, selectLine: vi.fn() };
  });
  const onAnswer = vi.fn();
  render(<Conversation options={withKey} onAnswer={onAnswer} />);
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  const readings = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => `Lecture ${from + index}`);
  act(() => {
    for (const label of readings(1, 20)) display!.show({ type: "activity", label });
    display!.show({ type: "answer", id: "a", text: "Première." });
  });
  act(() => {
    for (const label of readings(21, 30)) display!.show({ type: "activity", label });
    display!.show({ type: "answer", id: "b", text: "Seconde." });
  });
  expect(onAnswer.mock.calls.map(([answer]) => answer.activities)).toEqual([readings(1, 20), readings(21, 30)]);
});

// PR 973, Codex review: the pricing round forgets the lines it left before each spoken question, as before a written one.
it("tells the page's pricing round once per spoken question, when the member starts speaking after the assistant", () => {
  const question = vi.fn();
  const display = createVoiceDisplay(vi.fn(), vi.fn(), vi.fn(), question);
  const media = (type: string, delta?: string) => display.onMedia(JSON.stringify({ type, ...(delta === undefined ? {} : { delta }) }));
  media("session.input_transcript.delta", "Avant le début");
  media("session.started");
  media("session.input_transcript.delta", " ");
  expect(question).not.toHaveBeenCalled();
  media("session.input_transcript.delta", "Retiens");
  media("session.input_transcript.delta", " l’offre Alpha");
  expect(question).toHaveBeenCalledOnce();
  media("session.output_transcript.delta", "Je prépare la proposition.");
  media("session.input_transcript.delta", "Et la suivante ?");
  expect(question).toHaveBeenCalledTimes(2);
});

// The focus moves of a start and an end are tested through both panels; here, what only the hook decides.
it("counts each connection's readings from zero when the voice starts again on the same page", async () => {
  const user = userEvent.setup();
  let display: ReturnType<typeof createVoiceDisplay> | null = null;
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    display = createVoiceDisplay(change, vi.fn(), vi.fn());
    display.onMedia(JSON.stringify({ type: "session.started" }));
    return { stop, setMicrophoneMuted, selectLine: vi.fn() };
  });
  const onAnswer = vi.fn();
  render(<Conversation options={withKey} onAnswer={onAnswer} />);
  const session = (labels: string[], id: string) => act(() => {
    for (const label of labels) display!.show({ type: "activity", label });
    display!.show({ type: "answer", id, text: `Réponse ${id}.` });
  });
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  session(["L1", "L2", "L3", "L4", "L5"], "a");
  act(() => display!.finish("ended"));
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  session(["M1", "M2", "M3"], "b");
  expect(onAnswer.mock.calls.map(([answer]) => answer)).toEqual([
    { id: "a", text: "Réponse a.", activities: ["L1", "L2", "L3", "L4", "L5"] },
    { id: "b", text: "Réponse b.", activities: ["M1", "M2", "M3"] },
  ]);
});

it("leaves the focus where the member put it outside the chatbox when the session ends", async () => {
  const user = userEvent.setup();
  render(<Conversation options={withKey} />);
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  screen.getByRole("button", { name: "Ligne du devis" }).focus();
  act(() => update({ ...IDLE_VOICE, status: "error", message: "Durée maximale atteinte." }));
  expect(screen.getByRole("button", { name: "Ligne du devis" })).toHaveFocus();
});

it("gives the focus back to the composer when the microphone cannot take it", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<Conversation options={withKey} />);
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  // The key connection is withdrawn meanwhile: the session ends and the microphone is unavailable.
  rerender(<Conversation options={planOnly} />);
  act(() => update({ ...IDLE_VOICE, status: "ended" }));
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
});

it("ends the running session and clears its bar when its key changes, keeping the composer", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<Conversation options={withKey} sessionKey="page-1" />);
  const field = screen.getByRole("textbox", { name: "Message", hidden: true });
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  expect(screen.getByRole("button", { name: "Arrêter la voix" })).toBeVisible();

  rerender(<Conversation options={withKey} sessionKey="page-2" />);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Arrêter la voix" })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Message" })).toBe(field);
  // The stopped session's late updates no longer show.
  act(() => update({ ...IDLE_VOICE, status: "speaking", answers: [{ id: "late", text: "Trop tard." }] }));
  expect(screen.queryByRole("button", { name: "Arrêter la voix" })).not.toBeInTheDocument();
});

it("shows no microphone when the source does not allow the voice: without an API key", () => {
  const { rerender } = render(<Conversation options={planOnly} />);
  expect(screen.queryByRole("button", { name: "Démarrer la voix" })).not.toBeInTheDocument();
  expect(connectAssistantVoice).not.toHaveBeenCalled();
  rerender(<Conversation options={{ ...withKey, defaultSource: "chatgpt_plan" }} />);
  expect(screen.queryByRole("button", { name: "Démarrer la voix" })).not.toBeInTheDocument();
  rerender(<Conversation options={withKey} />);
  expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeEnabled();
});

it("never shows a stopped session again when its page comes back", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<Conversation options={withKey} sessionKey="page-a" />);
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  const first = update;
  act(() => first({ ...IDLE_VOICE, status: "listening" }));

  rerender(<Conversation options={withKey} sessionKey="page-b" />);
  rerender(<Conversation options={withKey} sessionKey="page-a" />);
  expect(screen.queryByRole("button", { name: "Arrêter la voix" })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();

  // A new session on that page is not touched by the old connection's late updates, its end included.
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  act(() => update({ ...IDLE_VOICE, status: "listening" }));
  act(() => first({ ...IDLE_VOICE, status: "ended" }));
  expect(screen.getByRole("button", { name: "Arrêter la voix" })).toBeVisible();
});


// TI-745: on the takeoff page the voice carries the item whose detail is shown, at the start and on each move, so that a
// spoken « écarte-le » opens the confirmation on that item only.
it("sends the takeoff item shown when the voice starts, and each item shown next", async () => {
  const user = userEvent.setup();
  const projectId = "8c0c5a63-5f29-4c6a-9a35-1f0c3c2a0100";
  const [first, second] = ["8c0c5a63-5f29-4c6a-9a35-1f0c3c2a0101", "8c0c5a63-5f29-4c6a-9a35-1f0c3c2a0102"];
  window.history.replaceState(null, "", `/dashboard/affaires/${projectId}/takeoff?poste=${first}`);
  const store = createTakeoffToolViewStore();
  const takeoffReview = createTakeoffReviewController(projectId, { push: vi.fn(), replace: vi.fn() }, store);
  const planRef = crypto.randomUUID();
  const sheet = vi.spyOn(takeoffReview, "planRef").mockReturnValue(planRef);
  const show = (itemId: string) => act(() => {
    window.history.replaceState(null, "", `/dashboard/affaires/${projectId}/takeoff?poste=${itemId}`);
    store.publish("detail", { query: `poste=${itemId}`, line: { itemId } as never, planName: null,
      planIdentity: { itemId, planRequest: "r", page: 1, documentKey: null }, decision: { shown: true }, queue: null, canDecide: true,
      confirming: false, offered: [], actions: { move: vi.fn(), prepare: vi.fn(() => false), evidence: vi.fn() } });
  });
  const selectTakeoffItem = vi.fn();
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop, setMicrophoneMuted, selectLine: vi.fn(), selectTakeoffItem };
  });
  show(first);
  render(<AssistantInteractionContext.Provider value={{ selection: null, materialDraftOnPage: false, showWorkflow: () => true, takeoffReview }}>
    <Conversation options={withKey} />
  </AssistantInteractionContext.Provider>);
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  expect(vi.mocked(connectAssistantVoice).mock.calls[0]![0]).toMatchObject({ takeoffItemId: first, takeoffPlanRef: planRef });
  sheet.mockReturnValue(null);
  show(second);
  expect(selectTakeoffItem).toHaveBeenLastCalledWith(second, undefined);
});

// TI-744 (corrections): the page's material draft, as the voice follows it while the session runs.
it("sends the page's material draft when the voice starts, and each change the page tells of", async () => {
  const user = userEvent.setup();
  const followMaterial = vi.fn();
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop, setMicrophoneMuted, selectLine: vi.fn(), followMaterial };
  });
  const view = (productType: string) => ({ id: "8c0c5a63-5f29-4c6a-9a35-1f0c3c2a0200", lines: [{ id: 0, productType }] });
  let page: { blocked?: "open" | "pending"; draft?: ReturnType<typeof view> } = { blocked: "open", draft: view("Coude") };
  const listeners = new Set<() => void>();
  const tell = (next: typeof page) => act(() => {
    page = next;
    listeners.forEach((listener) => listener());
  });
  render(<AssistantInteractionContext.Provider value={{
    selection: null, materialDraftOnPage: true, showWorkflow: () => true,
    materialDraftBlocked: () => page.blocked, materialDraftView: () => page.draft,
    subscribeMaterialDraft: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  }}>
    <Conversation options={withKey} />
  </AssistantInteractionContext.Provider>);
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  expect(vi.mocked(connectAssistantVoice).mock.calls[0]![0]).toMatchObject({
    materialDraftOnPage: true, materialDraftBlocked: "open", materialDraft: view("Coude"),
  });
  followMaterial.mockClear();
  tell({ blocked: "open", draft: view("Vanne") });
  tell({ blocked: "pending", draft: view("Vanne") });
  tell({ blocked: undefined, draft: undefined });
  expect(followMaterial.mock.calls).toEqual([
    [{ blocked: "open", draft: view("Vanne") }], [{ blocked: "pending", draft: null }], [{ blocked: null, draft: null }],
  ]);
});
