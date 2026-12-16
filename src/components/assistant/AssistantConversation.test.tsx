import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReadableStream as NodeReadableStream } from "node:stream/web";
import { useEffect, useRef, type ComponentProps, type ContextType } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAssistantAiOptions, loadAssistantConversations, loadAssistantThread, removeAssistantThread } from "@/app/dashboard/_actions/assistant";
import { AssistantAiSettingsProvider, useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import type { AssistantAiOptions } from "@/lib/assistant/request-settings";
import type { AssistantMessage, AssistantThread } from "@/lib/assistant/threads-server";
import { connectAssistantVoice, IDLE_VOICE } from "@/lib/assistant/voice-client";

import { AnswerText } from "./AssistantAnswer";
import AssistantConversation from "./AssistantConversation";
import { AssistantInteractionContext } from "./interaction-context";

vi.mock("@/app/dashboard/_actions/assistant", () => ({
  loadAssistantAiOptions: vi.fn(), loadAssistantConversations: vi.fn(), loadAssistantThread: vi.fn(), removeAssistantThread: vi.fn(),
}));
vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({
  readSelectedEstimateLineFromPage: vi.fn(), readEstimateSendBlockersFromPage: vi.fn(), readAssistantCctpFromPage: vi.fn(),
  suggestAssistantCctpFromPage: vi.fn(),
}));
vi.mock("@/lib/assistant/voice-client", async (importOriginal) => ({
  ...await importOriginal<object>(), connectAssistantVoice: vi.fn(),
}));

const userId = "3e394786-f391-4cc7-9052-c48f8f104201";
const tenantId = "3e394786-f391-4cc7-9052-c48f8f104202";
const projectId = "3e394786-f391-4cc7-9052-c48f8f104203";
const versionId = "3e394786-f391-4cc7-9052-c48f8f104204";
const lineId = "3e394786-f391-4cc7-9052-c48f8f104205";
const keyConnectionId = "3e394786-f391-4cc7-9052-c48f8f104206";
const first = "3e394786-f391-4cc7-9052-c48f8f104210";
const second = "3e394786-f391-4cc7-9052-c48f8f104211";
const opened = "3e394786-f391-4cc7-9052-c48f8f104212";
const pathname = `/dashboard/estimates/${versionId}/edit`;
const editor = { kind: "project" as const, projectId, screen: { screen: "estimate_editor" as const, versionId } };
const preferences = { model: "fixture-model", reasoningEffort: null };
const options: AssistantAiOptions = { defaultSource: "personal_api_key", keyConnectionId, sources: { personal_api_key: {
  available: true, message: "", preferences, models: [{ id: preferences.model, name: "Fixture", reasoningEfforts: [], defaultReasoningEffort: null }],
} } };
const at = "2026-12-01T10:00:00.000Z";
const thread = (id: string, title: string): AssistantThread => ({ id, projectId, title, updatedAt: at });
const message = (id: string, role: "user" | "assistant", content: string, status: AssistantMessage["status"] = "complete"): AssistantMessage =>
  ({ id, role, status, content, activity: [], errorCode: null, createdAt: at });
const lastShown = `mergeone:assistant:threads:v1:${userId}:${tenantId}`;

type Interaction = NonNullable<ContextType<typeof AssistantInteractionContext>>;
const interaction = (overrides: Partial<Interaction> = {}): Interaction => ({
  selection: { versionId, lineId, label: "Tube cuivre 42×1,5" }, materialDraftOnPage: false, showWorkflow: () => true, ...overrides,
});

/** The dock asks for the AI options when it opens; once is enough here. */
function LoadSettings() {
  const settings = useAssistantAiSettings();
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || !settings) return;
    asked.current = true;
    settings.refresh();
  }, [settings]);
  return null;
}

let cache = new Map();
function Conversation({ page = interaction(), ...props }: { page?: Interaction } & Partial<ComponentProps<typeof AssistantConversation>>) {
  return (
    <SWRConfig value={{ provider: () => cache }}>
      <AssistantAiSettingsProvider userId={userId} tenantId={tenantId}>
        <LoadSettings />
        <AssistantInteractionContext.Provider value={page}>
          <AssistantConversation context={editor} userId={userId} tenantId={tenantId} pathname={pathname} visible covered={false}
            onHome={false} openHome={vi.fn()} onWorkbookExclusion={vi.fn()} onWorkbookReliabilityZero={() => false}
            onCollapse={vi.fn()} docked={false} {...props} />
        </AssistantInteractionContext.Provider>
      </AssistantAiSettingsProvider>
    </SWRConfig>
  );
}

const ask = vi.fn<(url: string, request: RequestInit) => Promise<Response>>();
const stream = (...events: unknown[]) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
const body = (call = -1) => JSON.parse(String(ask.mock.calls.at(call)![1].body)) as Record<string, unknown>;
const field = () => screen.getByRole("textbox", { name: "Votre message à l’assistant" });
async function write(user: ReturnType<typeof userEvent.setup>, question: string) {
  await user.type(field(), question);
  await waitFor(() => expect(screen.getByRole("button", { name: "Envoyer" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Envoyer" }));
}

beforeEach(() => {
  cache = new Map();
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  vi.mocked(loadAssistantConversations).mockResolvedValue({ ok: true, data: { projectId, threads: [thread(second, "Et la remise ?"), thread(first, "Quel est le total ?")] } });
  vi.mocked(loadAssistantThread).mockImplementation(async (id) => ({ ok: true, data: { thread: thread(id, "Fil"), messages: id === first
    ? [message("q1", "user", "Quel est le total ?"), message("r1", "assistant", "Le total est de 100,00 €.")]
    : [message("q2", "user", "Et la remise ?"), message("r2", "assistant", "La remise est de 5 %.")] } }));
  // A response is read once: each question gets its own.
  ask.mockImplementation(async () => stream({ type: "done", message: message("r9", "assistant", "Réponse."), error: null }));
  vi.stubGlobal("fetch", ask);
  Object.defineProperty(HTMLDivElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("prépare la revue du devis affiché sans transmettre de question ni remplacer une saisie", async () => {
  const view = render(<Conversation beforeSend={{ projectId, versionId: first }} />);
  await waitFor(() => expect(field()).toHaveValue(""));
  view.rerender(<Conversation beforeSend={{ projectId, versionId }} />);
  expect(field()).toHaveProperty("value", expect.stringContaining("avant envoi"));
  const user = userEvent.setup();
  await user.clear(field());
  await user.type(field(), "Mon brouillon");
  view.rerender(<Conversation beforeSend={{ projectId, versionId }} />);
  expect(field()).toHaveValue("Mon brouillon");
  expect(ask).not.toHaveBeenCalled();
});

it("retire la question intacte à la sortie du devis et conserve les modifications du membre", async () => {
  const beforeSend = { projectId, versionId };
  const view = render(<Conversation beforeSend={beforeSend} />);
  expect(field()).toHaveProperty("value", expect.stringContaining("avant envoi"));
  const another = { ...editor, screen: { ...editor.screen, versionId: second } };
  view.rerender(<Conversation context={another} beforeSend={beforeSend} />);
  expect(field()).toHaveValue("");
  const again = { projectId, versionId };
  view.rerender(<Conversation beforeSend={again} />);
  await userEvent.setup().type(field(), " Priorité au réseau EF.");
  view.rerender(<Conversation context={another} beforeSend={again} />);
  expect(field()).toHaveProperty("value", expect.stringContaining("Priorité au réseau EF."));
  expect(ask).not.toHaveBeenCalled();
});

it("explique pourquoi une revue ne peut pas être préparée sans le contexte du devis", async () => {
  const user = userEvent.setup();
  const view = render(<Conversation />);
  await user.click(screen.getByRole("button", { name: "Retirer Ligne · Tube cuivre 42×1,5 du message" }));
  await user.click(screen.getByRole("button", { name: "Retirer Ce devis du message" }));
  view.rerender(<Conversation beforeSend={{ projectId, versionId }} />);
  expect(field()).toHaveValue("");
  expect(await screen.findByText(/Rétablissez le contexte/)).toBeVisible();
});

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

describe("the label of the next message", () => {
  it("says what the next message is about, most precise first, and sends what it says", async () => {
    const user = userEvent.setup();
    render(<Conversation />);
    const label = () => screen.queryByTestId("assistant-context-chip");
    expect(label()).toHaveTextContent("Ligne · Tube cuivre 42×1,5");
    await write(user, "Pourquoi ce prix ?");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(body()).toMatchObject({ context: editor, page: "estimate", selectedLineId: lineId });

    // Removed, the line gives way to the screen: the page without its selection.
    await user.click(screen.getByRole("button", { name: "Retirer Ligne · Tube cuivre 42×1,5 du message" }));
    expect(label()).toHaveTextContent("Ce devis");
    await waitFor(() => expect(screen.getByRole("button", { name: "Retirer Ce devis du message" })).toHaveFocus());
    await write(user, "Et ce devis ?");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(body()).toMatchObject({ context: editor, page: "estimate", selectedLineId: null });

    // Then the affaire alone, without anything of the page.
    await user.click(screen.getByRole("button", { name: "Retirer Ce devis du message" }));
    expect(label()).toHaveTextContent("Affaire");
    await write(user, "Et l’affaire ?");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(3));
    expect(body()).toMatchObject({ context: { kind: "project", projectId, screen: { screen: "affaire" } } });
    expect(body()).not.toHaveProperty("page");
    expect(body()).not.toHaveProperty("selectedLineId");

    // Then nothing: MergeOne's help, still in the affaire's conversation.
    await user.click(screen.getByRole("button", { name: "Retirer Affaire du message" }));
    expect(label()).not.toBeInTheDocument();
    await waitFor(() => expect(field()).toHaveFocus());
    await write(user, "Comment importer un classeur ?");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(4));
    expect(body()).toMatchObject({ context: { kind: "help" }, conversation: { projectId }, history: [] });
  });

  it("holds a removal until the page's selection changes", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Conversation />);
    await user.click(screen.getByRole("button", { name: "Retirer Ligne · Tube cuivre 42×1,5 du message" }));
    await user.click(screen.getByRole("button", { name: "Retirer Ce devis du message" }));
    rerender(<Conversation />);
    expect(screen.getByTestId("assistant-context-chip")).toHaveTextContent("Affaire");
    rerender(<Conversation page={interaction({ selection: { versionId, lineId: first, label: "Vanne à sphère DN 50" } })} />);
    expect(screen.getByTestId("assistant-context-chip")).toHaveTextContent("Ligne · Vanne à sphère DN 50");
  });
});

describe("the affaire's conversation", () => {
  it("opens on the conversation last open in this tab for the affaire, with its saved messages", async () => {
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    render(<Conversation />);
    const log = screen.getByRole("log", { name: "Conversation" });
    expect(await within(log).findByText("Le total est de 100,00 €.")).toBeVisible();
    expect(loadAssistantThread).toHaveBeenCalledExactlyOnceWith(first);
    expect(await screen.findByRole("heading", { name: "Quel est le total ?" })).toBeVisible();
  });

  it("opens a new conversation with its first question, names it after it, and asks the next one in it", async () => {
    const user = userEvent.setup();
    ask.mockResolvedValueOnce(stream(
      { type: "started", question: message("q7", "user", "Quel est le coût du chantier ?"), thread: thread(opened, "Quel est le coût du chantier ?") },
      { type: "done", message: message("r7", "assistant", "Le coût est de 10 €."), error: null },
    ));
    render(<Conversation />);
    expect(await screen.findByRole("heading", { name: "Nouvelle conversation" })).toBeVisible();
    await write(user, "Quel est le coût du chantier ?");
    expect(await within(screen.getByRole("log", { name: "Conversation" })).findByText("Le coût est de 10 €.")).toBeVisible();
    expect(body(0)).toMatchObject({ conversation: { projectId, threadId: null }, history: [] });
    expect(screen.getByRole("heading", { name: "Quel est le coût du chantier ?" })).toBeVisible();
    // The conversation opened is the one shown, after a reload and on the affaire's other pages.
    expect(JSON.parse(sessionStorage.getItem(lastShown)!)).toEqual({ [projectId]: opened });
    await write(user, "Et la TVA ?");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(body()).toMatchObject({ conversation: { projectId, threadId: opened }, history: [] });
    // Opened by its first question, it is not read again: what it shows is its own.
    expect(loadAssistantThread).not.toHaveBeenCalled();
  });

  it("lists the affaire's conversations most recent first, opens one, and deletes it once confirmed", async () => {
    const user = userEvent.setup();
    vi.mocked(removeAssistantThread).mockResolvedValue({ ok: true, data: null });
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    render(<Conversation />);
    await screen.findByText("Le total est de 100,00 €.");
    await user.click(screen.getByRole("button", { name: "Conversations de l’affaire" }));
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent))
      .toEqual(["Et la remise ?", "Quel est le total ?", "Supprimer la conversation"]);
    expect(within(menu).getByRole("menuitem", { name: "Quel est le total ?" })).toHaveAttribute("aria-current", "true");
    await user.click(within(menu).getByRole("menuitem", { name: "Et la remise ?" }));
    expect(await screen.findByText("La remise est de 5 %.")).toBeVisible();
    expect(screen.queryByText("Le total est de 100,00 €.")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Conversations de l’affaire" }));
    await user.click(screen.getByRole("menuitem", { name: "Supprimer la conversation" }));
    expect(removeAssistantThread).not.toHaveBeenCalled();
    await user.click(screen.getByRole("menuitem", { name: "Confirmer la suppression de la conversation" }));
    expect(removeAssistantThread).toHaveBeenCalledExactlyOnceWith(second);
    await waitFor(() => expect(screen.queryByText("La remise est de 5 %.")).not.toBeInTheDocument());
    expect(screen.getByRole("heading", { name: "Nouvelle conversation" })).toBeVisible();
  });

  it("starts a new conversation from the header, keeping the draft being written", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    render(<Conversation />);
    await screen.findByText("Le total est de 100,00 €.");
    await user.type(field(), "Et la remise ?");
    const draft = field();
    await user.click(screen.getByRole("button", { name: "Nouvelle conversation" }));
    expect(screen.queryByText("Le total est de 100,00 €.")).not.toBeInTheDocument();
    expect(field()).toBe(draft);
    expect(draft).toHaveValue("Et la remise ?");
    expect(screen.getByRole("button", { name: "Nouvelle conversation" })).toBeDisabled();
    expect(JSON.parse(sessionStorage.getItem(lastShown)!)).toEqual({});
  });

  it("keeps a question whose answer failed, says why, and asks it again with « Réessayer »", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    ask.mockResolvedValueOnce(stream(
      { type: "started", question: message("q3", "user", "Et la TVA ?") },
      { type: "text", delta: "La TV" },
      { type: "done", message: message("r3", "assistant", "La TV", "failed"),
        error: { code: "AI_TIMEOUT", message: "La réponse a dépassé le délai autorisé. Réessayez avec une question plus ciblée." } },
    ));
    render(<Conversation />);
    await screen.findByText("Le total est de 100,00 €.");
    await write(user, "Et la TVA ?");
    expect(await screen.findByTestId("assistant-error")).toHaveTextContent("La réponse a dépassé le délai autorisé.");
    expect(screen.getAllByTestId("assistant-message-user").map((bubble) => bubble.textContent)).toEqual(["Quel est le total ?", "Et la TVA ?"]);
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(body()).toMatchObject({ content: "Et la TVA ?", conversation: { projectId, threadId: first, retryOf: "q3" } });
    expect(await within(screen.getByRole("log", { name: "Conversation" })).findByText("Réponse.")).toBeVisible();
    expect(screen.getAllByTestId("assistant-message-user")).toHaveLength(2);
  });

  it("shows the conversation as it is now when a retry finds another question asked elsewhere", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    vi.mocked(loadAssistantThread).mockResolvedValueOnce({ ok: true, data: { thread: thread(first, "Fil"), messages: [
      message("q1", "user", "Quel est le total ?"), message("r1", "assistant", "", "failed"),
    ] } });
    ask.mockResolvedValueOnce(Response.json({ error: { code: "ASSISTANT_RETRY_STALE", message: "Cette conversation a changé ailleurs." } }, { status: 409 }));
    render(<Conversation />);
    const retry = await screen.findByRole("button", { name: "Réessayer" });
    await waitFor(() => expect(retry).toBeEnabled());
    await user.click(retry);
    expect(await screen.findByTestId("assistant-error")).toHaveTextContent("Cette conversation a changé ailleurs.");
    expect(await screen.findByText("Le total est de 100,00 €.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
  });

  it("gives back a refused question to the composer, and says where the fix is", async () => {
    const user = userEvent.setup();
    ask.mockResolvedValueOnce(Response.json({ error: { code: "AI_AUTH_REQUIRED", message: "Connectez votre compte ChatGPT dans Mon profil." } }, { status: 409 }));
    render(<Conversation />);
    await write(user, "Quel est le total ?");
    const failure = await screen.findByTestId("assistant-error");
    expect(failure).toHaveTextContent("Connectez votre compte ChatGPT dans Mon profil.");
    expect(within(failure).getByRole("link", { name: "Ouvrir Mon profil" })).toHaveAttribute("href", "/dashboard/profile");
    expect(field()).toHaveValue("Quel est le total ?");
    expect(screen.queryByTestId("assistant-message-user")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
  });

  it.each([
    { code: "AI_KEY_PROFILE_MISMATCH", message: "La clé enregistrée ne correspond plus à votre profil." },
    { code: "AI_KEY_REFUSED", message: "OpenAI a refusé cette clé. Remplacez-la dans Mon profil pour poursuivre." },
  ])("shows a single profile link for $code on both channels and leaves the draft in this tab", async (error) => {
    const user = userEvent.setup();
    vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
      change({ ...IDLE_VOICE, status: "error", message: error.message, errorCode: error.code });
      return { stop: vi.fn(), setMicrophoneMuted: vi.fn(), selectLine: vi.fn() };
    });
    ask.mockResolvedValueOnce(stream({ type: "done", message: null, error }));
    render(<Conversation />);
    const mic = await screen.findByRole("button", { name: "Démarrer la voix" });
    await user.type(field(), "Entoure les WC");
    await user.click(mic);
    const link = within(screen.getByRole("alert")).getByRole("link", { name: /Accès IA/ });
    expect(link).toHaveAttribute("href", "/dashboard/profile#section-cle-api");
    expect(link).toHaveAttribute("target", "_blank");
    expect(field()).toHaveValue("Entoure les WC");
    expect(ask).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Envoyer" }));
    const failed = await screen.findByTestId("assistant-error");
    expect(within(failed).getByRole("link", { name: /Accès IA/ })).toHaveAttribute("href", "/dashboard/profile#section-cle-api");
    await user.click(mic);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByRole("link", { name: /Accès IA/ })).toHaveLength(1);
    expect(connectAssistantVoice).toHaveBeenCalledTimes(2);
    expect(ask).toHaveBeenCalledOnce();
  });

  it("keeps an unconfirmed voice reservation visible after a written question", async () => {
    const user = userEvent.setup();
    const warning = "Fin de la session vocale non confirmée.";
    vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
      change({ ...IDLE_VOICE, status: "error", message: warning, errorCode: "CONFLICT" });
      return { stop: vi.fn(), setMicrophoneMuted: vi.fn(), selectLine: vi.fn() };
    });
    render(<Conversation />);
    const mic = await screen.findByRole("button", { name: "Démarrer la voix" });
    await waitFor(() => expect(mic).toBeEnabled());
    await user.click(mic);
    await write(user, "Le total ?");
    await within(screen.getByRole("log")).findByText("Réponse.");
    expect(screen.getByRole("alert")).toHaveTextContent(warning);
    expect(screen.queryByRole("link", { name: /Accès IA/ })).toBeNull();
  });

  it("offers no « Réessayer » while the voice runs, keeps it for the conversation's own last answer, and sends no question then", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    vi.mocked(loadAssistantThread).mockResolvedValueOnce({ ok: true, data: { thread: thread(first, "Fil"), messages: [
      message("q1", "user", "Quel est le total ?"), message("r1", "assistant", "", "failed"),
    ] } });
    let update: Parameters<typeof connectAssistantVoice>[2] = () => {};
    vi.mocked(connectAssistantVoice).mockImplementation((input, _audio, change) => {
      update = change;
      change({ ...IDLE_VOICE, status: "connecting" });
      return { stop: vi.fn(), setMicrophoneMuted: vi.fn(), selectLine: vi.fn() };
    });
    render(<Conversation />);
    expect(await screen.findByRole("button", { name: "Réessayer" })).toBeVisible();
    await waitFor(() => expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
    // The voice follows the affaire's conversation: the server reads its history.
    expect(vi.mocked(connectAssistantVoice).mock.calls[0]?.[0]).toMatchObject({
      scope: { context: editor, conversation: { projectId, threadId: first } }, history: [], selectedLineId: lineId,
    });
    act(() => update({ ...IDLE_VOICE, status: "listening" }));
    expect(screen.queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
    act(() => update({ ...IDLE_VOICE, status: "ended", activities: ["Lecture du devis"], answers: [{ id: "v1", text: "Le total est de 3 198 € HT." }] }));
    expect(await screen.findByText("Le total est de 3 198 € HT.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeVisible();
    expect(ask).not.toHaveBeenCalled();
  });

  it("waits for the affaire of an estimate the server reads, and says when it cannot be read", async () => {
    let resolve: (value: Awaited<ReturnType<typeof loadAssistantConversations>>) => void = () => {};
    vi.mocked(loadAssistantConversations).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    render(<Conversation context={{ kind: "estimate", versionId }} />);
    await waitFor(() => expect(loadAssistantAiOptions).toHaveBeenCalled());
    await userEvent.setup().type(field(), "Total ?");
    // The voice is held as the field is.
    expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Envoyer" })).toBeDisabled();
    expect(screen.queryByTestId("assistant-context-chip")).toHaveTextContent("Ligne · Tube cuivre 42×1,5");
    expect(screen.queryByRole("button", { name: "Retirer Ce devis du message" })).not.toBeInTheDocument();
    await act(async () => resolve({ ok: false, message: "Devis introuvable." }));
    expect(await screen.findByTestId("assistant-error")).toHaveTextContent("Devis introuvable.");
    expect(screen.getByRole("button", { name: "Envoyer" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeDisabled();
  });
});

describe("the tab's conversation, outside an affaire", () => {
  it("keeps its history in the tab, sends it, and starts again from the header", async () => {
    const user = userEvent.setup();
    const storageKey = `mergeone:assistant:v1:${userId}:${tenantId}`;
    sessionStorage.setItem(storageKey, JSON.stringify([
      { id: "q1", role: "user", text: "Où trouver le tube ?", contextKey: JSON.stringify({ kind: "catalogue" }) },
      { id: "a1", role: "assistant", text: "Dans le catalogue.", contextKey: JSON.stringify({ kind: "catalogue" }) },
    ]));
    render(<Conversation context={{ kind: "catalogue" }} pathname="/dashboard/products" page={interaction({ selection: null })} />);
    expect(await screen.findByText("Dans le catalogue.")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Où trouver le tube ?" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Conversations de l’affaire" })).not.toBeInTheDocument();
    expect(loadAssistantConversations).not.toHaveBeenCalled();
    await write(user, "Et le raccord ?");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(body()).toMatchObject({ context: { kind: "catalogue" }, page: "catalogue", history: [
      { role: "user", content: "Où trouver le tube ?" }, { role: "assistant", content: "Dans le catalogue." },
    ] });
    expect(body()).not.toHaveProperty("conversation");
    await within(screen.getByRole("log", { name: "Conversation" })).findByText("Réponse.");
    await user.click(screen.getByRole("button", { name: "Nouvelle conversation" }));
    expect(screen.queryByText("Dans le catalogue.")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Nouvelle conversation" })).toBeVisible();
    expect(JSON.parse(sessionStorage.getItem(storageKey) ?? "[]")).toEqual([]);
  });

  it("explains how to enable voice when there is no configured source", async () => {
    vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: {
      defaultSource: null, keyConnectionId: null, sources: {},
    } });
    render(<Conversation />);
    expect(await screen.findByText(/Pour la voix.*clé API/)).toBeVisible();
    expect(screen.getByRole("link", { name: /Accès IA/ })).toHaveAttribute("href", "/dashboard/profile#section-cle-api");
    expect(screen.queryByRole("button", { name: "Démarrer la voix" })).toBeNull();
    expect(connectAssistantVoice).not.toHaveBeenCalled();
  });

  it("disables sending while the preferred source is unavailable", async () => {
    vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: { ...options, defaultSource: "chatgpt_plan",
      sources: { ...options.sources, chatgpt_plan: { available: false, message: "Reconnectez le forfait." } } } });
    render(<Conversation context={{ kind: "catalogue" }} pathname="/dashboard/products" page={interaction({ selection: null })} />);
    expect(await screen.findByText("Choisissez une source et un modèle disponibles dans Réglages IA.")).toBeVisible();
    await userEvent.setup().type(field(), "Bonjour");
    expect(screen.getByRole("button", { name: "Envoyer" })).toBeDisabled();
  });
});

describe("the panel's two sizes", () => {
  const bubble = (text: string) => screen.getByText(text, { selector: "[data-testid=assistant-message-user] p" });

  it("opens on one question, shows the whole conversation when asked, and opens on one question again once folded", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    const { rerender } = render(<Conversation />);
    // The last answer above the field; the question before it waits in the conversation.
    expect(await screen.findByText("Le total est de 100,00 €.")).toBeVisible();
    expect(bubble("Quel est le total ?")).not.toBeVisible();
    const whole = screen.getByRole("button", { name: "Toute la conversation" });
    expect(whole).toHaveAttribute("aria-expanded", "false");

    await user.click(whole);
    expect(whole).toHaveAttribute("aria-expanded", "true");
    expect(bubble("Quel est le total ?")).toBeVisible();
    expect(screen.getByText("Le total est de 100,00 €.")).toBeVisible();

    rerender(<Conversation visible={false} />);
    rerender(<Conversation />);
    expect(screen.getByRole("button", { name: "Toute la conversation" })).toHaveAttribute("aria-expanded", "false");
    expect(bubble("Quel est le total ?")).not.toBeVisible();
  });

  it("shows the whole conversation on its own when a refusal asks for a gesture", async () => {
    const user = userEvent.setup();
    ask.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "AI_AUTH_REQUIRED", message: "Reconnectez votre compte ChatGPT." } }),
      { status: 401, headers: { "content-type": "application/json" } }));
    render(<Conversation />);
    await write(user, "Quel est le total ?");
    expect(await screen.findByTestId("assistant-error")).toHaveTextContent("Reconnectez votre compte ChatGPT.");
    expect(screen.getByRole("button", { name: "Toute la conversation" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Ouvrir Mon profil" })).toBeVisible();
  });

  it("names the reading while it runs, and keeps only a reading that failed once answered", async () => {
    const user = userEvent.setup();
    let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
    const events = new NodeReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
    const send = async (event: unknown) => stream!.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
    ask.mockResolvedValueOnce(new Response(events as ReadableStream<Uint8Array>));
    render(<Conversation />);
    await write(user, "Quel est le total ?");
    expect(await screen.findByText("L’assistant répond…")).toBeVisible();

    await act(() => send({ type: "tool_started", callId: "c1", name: "lire_devis", activity: "Lecture du devis" }));
    expect(await screen.findByText("Lecture du devis…")).toBeVisible();
    expect(screen.queryByText("L’assistant répond…")).not.toBeInTheDocument();

    await act(async () => {
      await send({ type: "tool_finished", callId: "c1", ok: true });
      await send({ type: "done", error: null, message: { ...message("r5", "assistant", "Le total est de 100,00 €."), activity: [
        { name: "lire_devis", activity: "Lecture du devis", ok: true },
        { name: "lire_piece", activity: "Lecture d’une pièce du dossier", ok: false },
      ] } });
      stream!.close();
    });
    expect(await within(screen.getByRole("log", { name: "Conversation" })).findByText("Le total est de 100,00 €.")).toBeVisible();
    expect(screen.queryByTestId("assistant-reading")).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Lectures refusées" })).toHaveTextContent(/^Lecture d’une pièce du dossier \(refusée\)$/);
    expect(screen.queryByText(/Lecture du devis/)).not.toBeInTheDocument();
  });

  it("says the source and its cost under the field, opens « Réglages IA » from it, and gives the keys' hint", async () => {
    const user = userEvent.setup();
    render(<Conversation />);
    const source = await screen.findByRole("button", { name: /^Clé API · .+ au plus par message · Réglages IA$/ });
    expect(screen.getByText("Entrée envoie · Maj Entrée, à la ligne")).toBeInTheDocument();
    await user.click(source);
    expect(await screen.findByRole("dialog", { name: "Réglages IA" })).toBeVisible();
  });
});
