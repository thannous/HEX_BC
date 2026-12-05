import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/app/dashboard/_actions/assistant", () => ({
  loadAssistantAiOptions: vi.fn(),
  loadAssistantThread: vi.fn(),
  loadAssistantThreads: vi.fn(async () => ({ ok: true, data: [] })),
  removeAssistantThread: vi.fn(),
  startAssistantThread: vi.fn(async () => ({ ok: true, data: { id: "fixture-thread" } })),
}));

vi.mock("@/lib/assistant/voice-client", async (importOriginal) => ({
  ...await importOriginal<object>(), connectAssistantVoice: vi.fn(),
}));

import { loadAssistantAiOptions, loadAssistantThread } from "@/app/dashboard/_actions/assistant";
import AssistantPanel, { AnswerText } from "@/components/assistant/AssistantPanel";
import { AssistantInteractionContext } from "@/components/assistant/interaction-context";
import { createTakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";
import { createTakeoffToolViewStore } from "@/components/takeoff/takeoff-tool-view";
import { connectAssistantVoice, IDLE_VOICE } from "@/lib/assistant/voice-client";

const connectionId = "11111111-1111-4111-8111-111111111111";
const key = {
  available: true, message: "Clé enregistrée.", preferences: { model: "fixture-key", reasoningEffort: "low" },
  models: [{ id: "fixture-key", name: "Modèle de test", reasoningEfforts: ["low", "high"], defaultReasoningEffort: "low" }],
} as const;
const options = { defaultSource: "personal_api_key" as const, keyConnectionId: connectionId,
  sources: { personal_api_key: { ...key, models: key.models.map((model) => ({ ...model, reasoningEfforts: [...model.reasoningEfforts] })) } } };

it("renders a plan link only on a verified reply that read a report", () => {
  const job = "11111111-1111-4111-8111-111111111111";
  const file = "22222222-2222-4222-8222-222222222222";
  const label = "Plan B, p. 6";
  const text = `[[plan:${job}/${file}/6|${label}]]`;
  const view = render(<AnswerText text={text} streaming={false} projectId="affaire" verified />);
  expect(screen.queryByRole("link", { name: label })).toBe(null);
  view.rerender(<AnswerText text={text} streaming={false} projectId="affaire" verified planProof />);
  expect(screen.getByRole("link", { name: label })).toHaveAttribute("href", `/api/takeoff/jobs/${job}/vector-plans/${file}#page=6`);
});

function panel() {
  render(<SWRConfig value={{ provider: () => new Map() }}>
    <AssistantPanel scope={{ projectId: "fixture-project", screen: { screen: "affaire" } }} activeThreadId={null}
      onActiveThreadChange={vi.fn()} onClose={vi.fn()} />
  </SWRConfig>);
}

afterEach(() => {
  swrCache.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shows the profile selection and ceiling before sending a starter with the edited settings", async () => {
  const user = userEvent.setup();
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  // jsdom has no scroll implementation.
  Object.defineProperty(HTMLDivElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  const post = vi.fn<typeof fetch>(async () => Response.json(
    { error: { message: "Demande de test refusée." } }, { status: 409 },
  ));
  vi.stubGlobal("fetch", post);
  panel();

  const source = await screen.findByLabelText("Source IA");
  expect(source).toHaveValue("personal_api_key");
  expect(source).toHaveAccessibleDescription(/0,50 \$ US par envoi, relance comprise/);
  expect(screen.getByLabelText("Modèle")).toHaveValue("fixture-key");
  await user.selectOptions(screen.getByLabelText("Effort de raisonnement"), "high");
  await user.click(screen.getByRole("button", { name: "Quels devis existent sur cette affaire ?" }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(post.mock.calls[0]?.[1]?.body))).toMatchObject({
    aiSettings: { source: "personal_api_key", model: "fixture-key", effort: "high", connectionId },
  });
  expect(await screen.findByTestId("assistant-error")).toHaveTextContent("Demande de test refusée.");
});

it("disables the composer and its shortcuts when the preferred source is unavailable", async () => {
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: { ...options, defaultSource: "chatgpt_plan",
    sources: { ...options.sources, chatgpt_plan: { available: false, message: "Reconnectez le forfait." } } } });
  panel();
  const source = await screen.findByLabelText("Source IA");
  expect(source).toHaveValue("");
  expect(source).toHaveAccessibleDescription(/Reconnectez le forfait/);
  expect(screen.getByRole("button", { name: "Envoyer" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Quels devis existent sur cette affaire ?" })).toBeDisabled();
});

/** The affaire conversation as the chatbox embeds it, with its voice. */
const swrCache = new Map();
function docked(activeThreadId: string | null = null, voiceContext: string | null = "/dashboard/affaires/fixture-project",
  onVoiceActiveChange?: (active: boolean) => void) {
  return (
    <SWRConfig value={{ provider: () => swrCache }}>
      <AssistantPanel scope={{ projectId: "fixture-project", screen: { screen: "affaire" } }} activeThreadId={activeThreadId}
        onActiveThreadChange={vi.fn()} onClose={vi.fn()} embedded owner={{ userId: "fixture-member", tenantId: "fixture-tenant" }}
        voiceContext={voiceContext} onVoiceActiveChange={onVoiceActiveChange} />
    </SWRConfig>
  );
}

function simulatedVoice() {
  const voice = { update: (() => {}) as Parameters<typeof connectAssistantVoice>[2] };
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    voice.update = change;
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop: vi.fn(), selectLine: vi.fn() };
  });
  return voice;
}

it("puts the focus on « Arrêter la voix » when the voice starts, and back on the microphone when it ends", async () => {
  const user = userEvent.setup();
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  Object.defineProperty(HTMLDivElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  const voice = simulatedVoice();
  render(docked());
  // The microphone is unavailable until the options say a key is connected.
  await waitFor(() => expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  expect(screen.getByRole("button", { name: "Arrêter la voix" })).toHaveFocus();
  act(() => voice.update({ ...IDLE_VOICE, status: "ended" }));
  expect(screen.getByRole("button", { name: "Démarrer la voix" })).toHaveFocus();
});

it("keeps the composer field and its draft when the conversation it belongs to changes", async () => {
  const user = userEvent.setup();
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: { id: "fixture-thread" }, messages: [] } } as never);
  Object.defineProperty(HTMLDivElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  const { rerender } = render(docked());
  const field = screen.getByRole("textbox", { name: "Votre question" });
  await user.type(field, "Et la remise ?");
  rerender(docked("fixture-thread"));
  expect(screen.getByRole("textbox", { name: "Votre question" })).toBe(field);
  expect(field).toHaveValue("Et la remise ?");
});

it("keeps « Réessayer » for a failed answer when a voice answer arrives", async () => {
  const user = userEvent.setup();
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  const at = "2026-12-01T10:00:00.000Z";
  vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: { id: "fixture-thread" }, messages: [
    { id: "q1", role: "user", status: "complete", content: "Quel est le total ?", activity: [], errorCode: null, createdAt: at },
    { id: "r1", role: "assistant", status: "failed", content: "", activity: [], errorCode: "AI_TIMEOUT", createdAt: at },
  ] } } as never);
  Object.defineProperty(HTMLDivElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  const voice = simulatedVoice();
  render(docked("fixture-thread"));
  expect(await screen.findByTestId("assistant-retry")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  act(() => voice.update({ ...IDLE_VOICE, status: "speaking", activities: ["Lecture du devis"],
    answers: [{ id: "v1", text: "Le total est de 3 198 € HT." }] }));
  act(() => voice.update({ ...IDLE_VOICE, status: "ended", activities: ["Lecture du devis"],
    answers: [{ id: "v1", text: "Le total est de 3 198 € HT." }] }));
  expect(await screen.findByText("Le total est de 3 198 € HT.")).toBeVisible();
  expect(screen.getByTestId("assistant-retry")).toBeVisible();
  // The voice's readings stay with its answer, as the readings of a written answer do.
  expect(screen.getAllByTestId("assistant-activity").at(-1)).toHaveTextContent("Lecture du devis");
});

it("comes back whole after being folded during the voice, and can start and stop another session", async () => {
  const user = userEvent.setup();
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  Object.defineProperty(HTMLDivElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  const voice = simulatedVoice();
  const onVoiceActiveChange = vi.fn();
  const { rerender } = render(docked(null, "/dashboard/affaires/fixture-project", onVoiceActiveChange));
  await waitFor(() => expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  act(() => voice.update({ ...IDLE_VOICE, status: "listening" }));

  // The chatbox folds: the dock stops giving this conversation a page.
  rerender(docked(null, null, onVoiceActiveChange));
  rerender(docked(null, "/dashboard/affaires/fixture-project", onVoiceActiveChange));
  expect(onVoiceActiveChange).toHaveBeenLastCalledWith(false);
  expect(screen.queryByRole("button", { name: "Arrêter la voix" })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Votre question" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  expect(connectAssistantVoice).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Arrêter la voix" })).toBeVisible();
});

it("offers no « Réessayer » while the voice runs, and offers it again once the voice ends", async () => {
  const user = userEvent.setup();
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  const at = "2026-12-01T10:00:00.000Z";
  vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: { id: "fixture-thread" }, messages: [
    { id: "q1", role: "user", status: "complete", content: "Quel est le total ?", activity: [], errorCode: null, createdAt: at },
    { id: "r1", role: "assistant", status: "failed", content: "", activity: [], errorCode: "AI_TIMEOUT", createdAt: at },
  ] } } as never);
  Object.defineProperty(HTMLDivElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  const post = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", post);
  const voice = simulatedVoice();
  render(docked("fixture-thread"));
  expect(await screen.findByTestId("assistant-retry")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
  act(() => voice.update({ ...IDLE_VOICE, status: "listening" }));
  expect(screen.queryByTestId("assistant-retry")).not.toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
  act(() => voice.update({ ...IDLE_VOICE, status: "ended" }));
  expect(screen.getByTestId("assistant-retry")).toBeVisible();
});

it("sends the selected line of the estimate on screen with a written question, and opens only a well-formed preview of its answer", async () => {
  const user = userEvent.setup();
  const versionId = "33333333-3333-4333-8333-333333333331";
  const lineId = "33333333-3333-4333-8333-333333333332";
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  Object.defineProperty(HTMLDivElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  const workflow = { kind: "cctp", versionId, report: { items: [], nextAfterId: null, canDecide: true }, openFirst: false };
  const post = vi.fn<typeof fetch>(async () => new Response([
    { type: "workflow", id: "33333333-3333-4333-8333-333333333334", workflow: { ...workflow, versionId: "devis-inconnu" } },
    { type: "workflow", id: "33333333-3333-4333-8333-333333333333", workflow },
    { type: "done", message: null, error: null },
  ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")));
  vi.stubGlobal("fetch", post);
  const showWorkflow = vi.fn(() => true);
  vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: { id: "fixture-thread" }, messages: [] } } as never);
  render(<SWRConfig value={{ provider: () => swrCache }}>
    <AssistantInteractionContext.Provider value={{ selection: { versionId, lineId, label: "Tube cuivre" }, materialDraftOnPage: false, showWorkflow }}>
      <AssistantPanel scope={{ projectId: "fixture-project", screen: { screen: "estimate_editor", versionId } }} activeThreadId="fixture-thread"
        onActiveThreadChange={vi.fn()} onClose={vi.fn()} embedded owner={{ userId: "fixture-member", tenantId: "fixture-tenant" }}
        voiceContext={`/dashboard/estimates/${versionId}/edit`} />
    </AssistantInteractionContext.Provider>
  </SWRConfig>);
  expect(screen.getByTestId("assistant-context-chip")).toHaveTextContent("Ligne · Tube cuivre");
  await user.type(screen.getByRole("textbox", { name: "Votre question" }), "Que reste-t-il du CCTP ?");
  await waitFor(() => expect(screen.getByRole("button", { name: "Envoyer" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Envoyer" }));
  await waitFor(() => expect(showWorkflow).toHaveBeenCalledExactlyOnceWith(workflow));
  expect(JSON.parse(String(post.mock.calls[0]?.[1]?.body))).toMatchObject({
    content: "Que reste-t-il du CCTP ?", screen: { screen: "estimate_editor", versionId }, page: "estimate", selectedLineId: lineId,
  });
});

// TI-745: a question of an affaire's thread asked from the takeoff page carries the item whose detail is shown.
it("sends the takeoff item whose detail is shown with a written question", async () => {
  const user = userEvent.setup();
  const projectId = "33333333-3333-4333-8333-333333333340";
  const itemId = "33333333-3333-4333-8333-333333333341";
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  Object.defineProperty(HTMLDivElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  const post = vi.fn<typeof fetch>(async () => new Response(`data: ${JSON.stringify({ type: "done", message: null, error: null })}\n\n`));
  vi.stubGlobal("fetch", post);
  vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: { id: "fixture-thread" }, messages: [] } } as never);
  window.history.replaceState(null, "", `/dashboard/affaires/${projectId}/takeoff?poste=${itemId}`);
  const store = createTakeoffToolViewStore();
  store.publish("detail", { query: `poste=${itemId}`, line: { itemId } as never, planName: null,
    planIdentity: { itemId, planRequest: "r", page: 1, documentKey: null }, decision: { shown: true }, queue: null, canDecide: true,
    confirming: false, offered: [], actions: { move: vi.fn(), prepare: vi.fn(() => false), evidence: vi.fn() } });
  const takeoffReview = createTakeoffReviewController(projectId, { push: vi.fn(), replace: vi.fn() }, store);
  render(<SWRConfig value={{ provider: () => swrCache }}>
    <AssistantInteractionContext.Provider value={{ selection: null, materialDraftOnPage: false, showWorkflow: () => true, takeoffReview }}>
      <AssistantPanel scope={{ projectId, screen: { screen: "takeoff_review" } }} activeThreadId="fixture-thread"
        onActiveThreadChange={vi.fn()} onClose={vi.fn()} embedded owner={{ userId: "fixture-member", tenantId: "fixture-tenant" }}
        voiceContext={`/dashboard/affaires/${projectId}/takeoff`} />
    </AssistantInteractionContext.Provider>
  </SWRConfig>);
  await user.type(screen.getByRole("textbox", { name: "Votre question" }), "Écarte-le, doublon.");
  await waitFor(() => expect(screen.getByRole("button", { name: "Envoyer" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Envoyer" }));
  await waitFor(() => expect(post).toHaveBeenCalled());
  expect(JSON.parse(String(post.mock.calls[0]?.[1]?.body))).toMatchObject({ page: "takeoff", takeoffItemId: itemId });
});

// TI-744: on the affaire's page, the « Affaire » tab sends the open draft a written correction aims at, as the card shows
// it when the question leaves; none while a save waits, nor without a draft.
it("sends the open material draft as the card shows it with a written question, and none while a save waits or without a draft", async () => {
  const user = userEvent.setup();
  const projectId = "33333333-3333-4333-8333-333333333350";
  const view = { id: "33333333-3333-4333-8333-3333333333c1", lines: [{ id: 0, productType: "Coude cuivre" }, { id: 3, productType: "Té cuivre" }] };
  let blocked: "open" | "pending" | undefined = "open";
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  Object.defineProperty(HTMLDivElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  const post = vi.fn<typeof fetch>(async () => new Response(`data: ${JSON.stringify({ type: "done", message: null, error: null })}\n\n`));
  vi.stubGlobal("fetch", post);
  vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: { id: "fixture-thread" }, messages: [] } } as never);
  render(<SWRConfig value={{ provider: () => swrCache }}>
    <AssistantInteractionContext.Provider value={{ selection: null, materialDraftOnPage: true, showWorkflow: () => true,
      materialDraftBlocked: () => blocked, materialDraftView: () => view }}>
      <AssistantPanel scope={{ projectId, screen: { screen: "affaire" } }} activeThreadId="fixture-thread"
        onActiveThreadChange={vi.fn()} onClose={vi.fn()} embedded owner={{ userId: "fixture-member", tenantId: "fixture-tenant" }}
        voiceContext={`/dashboard/affaires/${projectId}`} />
    </AssistantInteractionContext.Provider>
  </SWRConfig>);
  const sent = async (question: string, index: number) => {
    await user.type(screen.getByRole("textbox", { name: "Votre question" }), question);
    await waitFor(() => expect(screen.getByRole("button", { name: "Envoyer" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Envoyer" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(index + 1));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Votre question" })).toBeEnabled());
    return JSON.parse(String(post.mock.calls[index]?.[1]?.body)) as Record<string, unknown>;
  };
  expect(await sent("La deuxième, c’est 8.", 0)).toMatchObject({ materialDraftOnPage: true, materialDraftBlocked: "open", materialDraft: view });
  blocked = "pending";
  const waiting = await sent("La première, c’est 15.", 1);
  expect(waiting).toMatchObject({ materialDraftBlocked: "pending" });
  expect(waiting).not.toHaveProperty("materialDraft");
  blocked = undefined;
  const none = await sent("Ajoute 4 tés.", 2);
  expect(none).toMatchObject({ materialDraftOnPage: true });
  expect(none).not.toHaveProperty("materialDraftBlocked");
  expect(none).not.toHaveProperty("materialDraft");
});
