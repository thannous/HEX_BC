import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReadableStream as NodeReadableStream } from "node:stream/web";
import { useEffect, useRef, type ComponentProps, type ContextType } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAssistantAiOptions, loadAssistantConversations, loadAssistantThread, removeAssistantThread } from "@/app/dashboard/_actions/assistant";
import { readSelectedEstimateLineFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { AssistantAiSettingsProvider, useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import { estimateLineDetail, type EstimateReading } from "@/lib/assistant/estimate-reading";
import type { AssistantAiOptions } from "@/lib/assistant/request-settings";
import { ASSISTANT_MAX_FILES } from "@/lib/assistant/session-files";
import type { AssistantMessage, AssistantThread } from "@/lib/assistant/threads-server";

import AssistantConversation from "./AssistantConversation";
import { RETRY_WITHOUT_FILES } from "./conversation-items";
import { AssistantInteractionContext } from "./interaction-context";

vi.mock("@/app/dashboard/_actions/assistant", () => ({
  loadAssistantAiOptions: vi.fn(), loadAssistantConversations: vi.fn(), loadAssistantThread: vi.fn(), removeAssistantThread: vi.fn(),
}));
vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({
  readSelectedEstimateLineFromPage: vi.fn(), readEstimateSendBlockersFromPage: vi.fn(), readAssistantCctpFromPage: vi.fn(),
  suggestAssistantCctpFromPage: vi.fn(),
}));
vi.mock("@/lib/assistant/voice-client", async (importOriginal) => ({ ...await importOriginal<object>(), connectAssistantVoice: vi.fn() }));

const userId = "4e394786-f391-4cc7-9052-c48f8f104201";
const tenantId = "4e394786-f391-4cc7-9052-c48f8f104202";
const projectId = "4e394786-f391-4cc7-9052-c48f8f104203";
const otherProject = "4e394786-f391-4cc7-9052-c48f8f104213";
const versionId = "4e394786-f391-4cc7-9052-c48f8f104204";
const lineId = "4e394786-f391-4cc7-9052-c48f8f104205";
const first = "4e394786-f391-4cc7-9052-c48f8f104210";
const opened = "4e394786-f391-4cc7-9052-c48f8f104212";
const pathname = `/dashboard/estimates/${versionId}/edit`;
const editor = { kind: "project" as const, projectId, screen: { screen: "estimate_editor" as const, versionId } };
const catalogue = { kind: "catalogue" as const };
const preferences = { model: "fixture-model", reasoningEffort: null };
const options: AssistantAiOptions = { defaultSource: "personal_api_key", keyConnectionId: "4e394786-f391-4cc7-9052-c48f8f104206",
  sources: { personal_api_key: { available: true, message: "", preferences,
    models: [{ id: preferences.model, name: "Fixture", reasoningEfforts: [], defaultReasoningEffort: null }] } } };
const at = "2026-12-01T10:00:00.000Z";
const thread = (id: string, title: string): AssistantThread => ({ id, projectId, title, updatedAt: at });
const message = (id: string, role: "user" | "assistant", content: string, status: AssistantMessage["status"] = "complete"): AssistantMessage =>
  ({ id, role, status, content, activity: [], errorCode: null, createdAt: at });
const lastShown = `mergeone:assistant:threads:v1:${userId}:${tenantId}`;
const tabStore = `mergeone:assistant:v1:${userId}:${tenantId}`;

type Interaction = NonNullable<ContextType<typeof AssistantInteractionContext>>;
const interaction = (overrides: Partial<Interaction> = {}): Interaction => ({
  selection: { versionId, lineId, label: "Tube cuivre 42×1,5" }, materialDraftOnPage: false, showWorkflow: () => true, ...overrides,
});
const plain = interaction({ selection: null });

/** The dock asks for the AI options when it opens; once is enough here. */
function LoadSettings() {
  const settings = useAssistantAiSettings();
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || !settings) return;
    asked.current = true;
    settings.refresh();
  }, [settings]);
  if (!settings?.options?.sources.chatgpt_plan?.available) return null;
  return <button onClick={() => settings.choose({ source: "chatgpt_plan", preferences })}>Utiliser le forfait pour ce message</button>;
}

let cache = new Map();
function Conversation({ page = interaction(), ...props }: { page?: Interaction } & Partial<ComponentProps<typeof AssistantConversation>>) {
  return (
    <SWRConfig value={{ provider: () => cache }}>
      <AssistantAiSettingsProvider userId={props.userId ?? userId} tenantId={props.tenantId ?? tenantId}>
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
/** An answer the test writes event by event; the browser's Stop errors it, as a real fetch does. */
function live() {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const events = new NodeReadableStream<Uint8Array>({ start(started) { controller = started; } });
  return {
    respond: (_url: string, init: RequestInit) => {
      init.signal?.addEventListener("abort", () => controller!.error(new DOMException("Arrêtée", "AbortError")));
      return Promise.resolve(new Response(events as ReadableStream<Uint8Array>));
    },
    send: async (event: unknown) => controller!.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)),
    close: async () => controller!.close(),
    /** The connection drops. */
    drop: async () => controller!.error(new TypeError("Failed to fetch")),
  };
}
const body = (call = -1) => JSON.parse(String(ask.mock.calls.at(call)![1].body)) as Record<string, unknown>;
const field = () => screen.getByRole("textbox", { name: "Votre message à l’assistant" });
const log = () => within(screen.getByRole("log", { name: "Conversation" }));
/** The status line where what arrives live is said: the first, above the conversation. */
const status = () => screen.getAllByRole("status").find((element) => element.classList.contains("sr-only") && element.tagName === "P")!;
const STILL_READING = "La conversation de l’affaire se charge : envoyez dans un instant.";
const CHECKING = "L’assistant vérifie si la question a été enregistrée…";
const lineReading = { view: "editor", version: { id: versionId, label: "V1", title: null, status: "draft", engine: 3, currency: "EUR", amountsBasis: "stored" },
  params: {}, warnings: [], totals: { grossHtCents: null, discountCents: null, roundingCents: null, totalHtCents: null, totalTaxCents: null, totalTtcCents: null, costHtCents: null },
  nodes: [{ id: lineId, parentId: null, type: "line", title: "Tube cuivre 42×1,5", position: 1, line: { quantity: 1, unit: "m", pricingStatus: null, description: null, source: null,
    inputs: { unitPriceHtCents: 100, kFo: 1, hMoPerUnit: 0, hMo: 0, kMo: 1, taxRateBp: 2000 },
    amounts: { puHtCents: 100, totalHtCents: 100, netHtCents: 100, costHtCents: 100, foHtCents: 100, moHtCents: 0, hours: "0" }, foCostText: null } }],
} as EstimateReading;
const estimateTools = { versionId, missingPrices: 0, showMissingPrices: vi.fn(), canCompareSuppliers: () => false, compareSuppliers: vi.fn() };
async function write(user: ReturnType<typeof userEvent.setup>, question: string) {
  await user.type(field(), question);
  await waitFor(() => expect(screen.getByRole("button", { name: "Envoyer" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Envoyer" }));
}
const file = (name: string, size = 4) => new File(["x".repeat(size)], name, { type: "text/plain" });
const attach = (...files: File[]) => fireEvent.change(document.querySelector<HTMLInputElement>("input[type=file]")!, { target: { files } });

beforeEach(() => {
  cache = new Map();
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  vi.mocked(loadAssistantConversations).mockImplementation(async (context) => ({ ok: true, data:
    (context as { kind: string }).kind === "catalogue" ? null
      : { projectId: (context as { projectId?: string }).projectId ?? projectId, threads: [thread(first, "Quel est le total ?")] } }));
  vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: thread(first, "Quel est le total ?"),
    messages: [message("q1", "user", "Quel est le total ?"), message("r1", "assistant", "Le total est de 100,00 €.")] } });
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

describe("one-off assistant settings", () => {
  const planConnectionId = "4e394786-f391-4cc7-9052-c48f8f104207";
  beforeEach(() => {
    vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: { ...options, planConnectionId,
      sources: { ...options.sources, chatgpt_plan: options.sources.personal_api_key } } });
  });

  it("ignores an earlier tab preference when both sources are usable", async () => {
    sessionStorage.setItem(`mergeone:assistant:settings:v1:${userId}:${tenantId}`, JSON.stringify({ source: "chatgpt_plan", preferences }));
    render(<Conversation />);
    await screen.findByText("Utiliser le forfait pour ce message");
    await write(userEvent.setup(), "Quel est le coût ?");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(body().aiSettings).toMatchObject({ source: "personal_api_key", connectionId: options.keyConnectionId });
    await log().findByText("Réponse.");
  });

  it("cannot retry with the profile key after a one-off plan message failed", async () => {
    const user = userEvent.setup();
    ask.mockResolvedValueOnce(stream({ type: "started", question: message("q7", "user", "Quel est le coût ?"), thread: thread(opened, "Quel est le coût ?") },
      { type: "done", message: message("r7", "assistant", "", "failed"), error: { code: "AI_TIMEOUT", message: "Délai dépassé." } }));
    render(<Conversation />);
    const plan = await screen.findByText("Utiliser le forfait pour ce message");
    await user.click(plan);
    await write(user, "Quel est le coût ?");
    const retry = await screen.findByTestId("assistant-retry");
    expect(body().aiSettings).toMatchObject({ source: "chatgpt_plan", connectionId: planConnectionId });
    expect(retry).toBeDisabled();
    await user.click(retry);
    expect(ask).toHaveBeenCalledTimes(1);
    await user.click(plan);
    await user.click(retry);
    await log().findByText("Réponse.");
    expect(ask).toHaveBeenCalledTimes(2);
    expect(body().aiSettings).toEqual(body(0).aiSettings);
  });
});

describe("a question leaves only into its conversation", () => {
  it("does not send with Entrée while the affaire's conversation is read, and says so", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    let resolve: (value: Awaited<ReturnType<typeof loadAssistantThread>>) => void = () => {};
    vi.mocked(loadAssistantThread).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    render(<Conversation />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeInTheDocument());
    await user.type(field(), "Et la TVA ?{Enter}");
    expect(ask).not.toHaveBeenCalled();
    // Said once, by the field's alert, and gone once the conversation is read.
    expect(await screen.findByText(STILL_READING, { selector: "[role=alert]" })).toBeVisible();
    expect(screen.getAllByText(STILL_READING)).toHaveLength(1);
    await act(async () => resolve({ ok: true, data: { thread: thread(first, "Quel est le total ?"), messages: [message("q1", "user", "Quel est le total ?")] } }));
    expect(screen.queryByText(STILL_READING)).not.toBeInTheDocument();
    await user.type(field(), "{Enter}");
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect(await log().findByText("Et la TVA ?")).toBeInTheDocument();
    expect(log().getByText("Quel est le total ?")).toBeInTheDocument();
  });

  it("drops what arrives for a question once its conversation is left: no answer in another, nothing in the tab's", async () => {
    const user = userEvent.setup();
    const answer = live();
    ask.mockImplementationOnce(answer.respond);
    const { rerender } = render(<Conversation />);
    await write(user, "Quel est le coût ?");
    await act(() => answer.send({ type: "started", question: message("q7", "user", "Quel est le coût ?"), thread: thread(opened, "Quel est le coût ?") }));
    await act(() => answer.send({ type: "text", delta: "Le coût partiel" }));
    // The member leaves the affaire for the catalogue: its answer stops, the server keeps its words.
    rerender(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    await waitFor(() => expect(screen.queryByText("Le coût partiel")).not.toBeInTheDocument());
    await act(async () => { await Promise.resolve(); });
    expect(log().queryByText("Quel est le coût ?")).not.toBeInTheDocument();
    expect(sessionStorage.getItem(tabStore) ?? "").not.toMatch(/coût/);
  });

  it("gives an unsent question's draft back to its own composer only", async () => {
    const user = userEvent.setup();
    ask.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Arrêtée", "AbortError")));
    }));
    const { rerender } = render(<Conversation />);
    await write(user, "Question laissée");
    rerender(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    await act(async () => { await Promise.resolve(); });
    expect(field()).toHaveValue("");
    expect(screen.queryByText("Question laissée")).not.toBeInTheDocument();
  });

  it("goes on writing the answer while an estimate of the same affaire is read, and asks nothing meanwhile", async () => {
    const user = userEvent.setup();
    const answer = live();
    ask.mockImplementationOnce(answer.respond);
    let resolve: (value: Awaited<ReturnType<typeof loadAssistantConversations>>) => void = () => {};
    const { rerender } = render(<Conversation />);
    await write(user, "Quel est le coût ?");
    await act(() => answer.send({ type: "started", question: message("q7", "user", "Quel est le coût ?"), thread: thread(opened, "Quel est le coût ?") }));
    const reading = new Promise<Awaited<ReturnType<typeof loadAssistantConversations>>>((done) => { resolve = done; });
    vi.mocked(loadAssistantConversations).mockImplementation(() => reading);
    rerender(<Conversation context={{ kind: "estimate", versionId }} />);
    await act(() => answer.send({ type: "done", message: message("r7", "assistant", "Le coût est de 10 €."), error: null }));
    await act(() => answer.close());
    expect(await log().findByText("Le coût est de 10 €.")).toBeVisible();
    await user.type(field(), "Et la TVA ?{Enter}");
    expect(ask).toHaveBeenCalledOnce();
    await act(async () => resolve({ ok: true, data: { projectId, threads: [thread(opened, "Quel est le coût ?")] } }));
    expect(log().getByText("Le coût est de 10 €.")).toBeVisible();
  });
});

describe("a conversation that cannot be read", () => {
  it("says why an estimate's affaire could not be read, reads it again on « Réessayer » and on reopening", async () => {
    const user = userEvent.setup();
    vi.mocked(loadAssistantConversations).mockResolvedValueOnce({ ok: false, message: "Devis introuvable." });
    const { rerender } = render(<Conversation context={{ kind: "estimate", versionId }} />);
    expect(await screen.findByTestId("assistant-error")).toHaveTextContent("Devis introuvable.");
    await user.type(field(), "Total ?{Enter}");
    expect(ask).not.toHaveBeenCalled();
    expect(screen.getAllByRole("status").find((element) => element.tagName === "P" && element.classList.contains("sr-only"))).toHaveTextContent("Devis introuvable.");
    vi.mocked(loadAssistantConversations).mockResolvedValueOnce({ ok: false, message: "Devis introuvable." });
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(loadAssistantConversations).toHaveBeenCalledTimes(2));
    rerender(<Conversation context={{ kind: "estimate", versionId }} visible={false} />);
    rerender(<Conversation context={{ kind: "estimate", versionId }} />);
    await waitFor(() => expect(loadAssistantConversations).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByTestId("assistant-error")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Envoyer" }));
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
  });

  it("forgets a conversation deleted in another tab, says it once, and asks the next question in a new one", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    vi.mocked(loadAssistantThread).mockResolvedValue({ ok: false, message: "Conversation introuvable.", gone: true });
    render(<Conversation />);
    expect(await screen.findByTestId("assistant-notice")).toHaveTextContent("Cette conversation n’existe plus : une nouvelle conversation est ouverte.");
    expect(screen.queryByTestId("assistant-error")).not.toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem(lastShown)!)).toEqual({});
    await write(user, "Et la TVA ?");
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect(body()).toMatchObject({ conversation: { projectId, threadId: null } });
  });

  it("opens a new conversation when the one shown is deleted elsewhere while the member asks, giving the question back", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    ask.mockResolvedValueOnce(Response.json({ error: { code: "ASSISTANT_THREAD_NOT_FOUND", message: "Conversation introuvable." } }, { status: 404 }));
    render(<Conversation />);
    await log().findByText("Le total est de 100,00 €.");
    await write(user, "Et la TVA ?");
    expect(await screen.findByTestId("assistant-notice")).toBeVisible();
    expect(field()).toHaveValue("Et la TVA ?");
    expect(screen.getByRole("heading", { name: "Nouvelle conversation" })).toBeVisible();
  });

  it("takes a deletion that another tab made first as done", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    vi.mocked(removeAssistantThread).mockResolvedValue({ ok: false, message: "Conversation introuvable.", gone: true });
    render(<Conversation />);
    await log().findByText("Le total est de 100,00 €.");
    await user.click(screen.getByRole("button", { name: "Conversations de l’affaire" }));
    await user.click(screen.getByRole("menuitem", { name: "Supprimer la conversation" }));
    await user.click(screen.getByRole("menuitem", { name: "Confirmer la suppression de la conversation" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Nouvelle conversation" })).toBeVisible());
    expect(screen.queryByTestId("assistant-error")).not.toBeInTheDocument();
  });
});

describe("nothing asked is dropped while the affaire is read", () => {
  it("asks a saved question again at once after its failure, while the affaire's conversations are read again", async () => {
    const user = userEvent.setup();
    // The list is read once, then its re-read after the answer does not end.
    vi.mocked(loadAssistantConversations).mockResolvedValueOnce({ ok: true, data: { projectId, threads: [] } })
      .mockReturnValue(new Promise(() => {}));
    ask.mockResolvedValueOnce(stream({ type: "started", question: message("q7", "user", "Quel est le coût ?"), thread: thread(opened, "Quel est le coût ?") },
      { type: "done", message: message("r7", "assistant", "", "failed"), error: { code: "AI_TIMEOUT", message: "La réponse a dépassé le délai autorisé." } }));
    render(<Conversation />);
    await write(user, "Quel est le coût ?");
    expect(await screen.findByTestId("assistant-error")).toHaveTextContent("La réponse a dépassé le délai autorisé.");
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(body()).toMatchObject({ conversation: { projectId, threadId: opened, retryOf: "q7" } });
    expect(await log().findByText("Réponse.")).toBeInTheDocument();
    expect(log().getAllByTestId("assistant-message-user")).toHaveLength(1);
  });

  it("keeps the page's chips from being activated while the affaire is read, and gives them back once it is", async () => {
    const user = userEvent.setup();
    let resolve: (value: Awaited<ReturnType<typeof loadAssistantConversations>>) => void = () => {};
    vi.mocked(loadAssistantConversations).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValue({ ok: true, data: estimateLineDetail(lineReading, lineId) });
    render(<Conversation context={{ kind: "estimate", versionId }} page={interaction({ estimateTools })} />);
    const chip = screen.getByRole("button", { name: "Expliquer ce calcul" });
    expect(chip).toHaveAttribute("aria-disabled", "true");
    await user.click(chip);
    expect(readSelectedEstimateLineFromPage).not.toHaveBeenCalled();
    expect(chip).toHaveFocus();
    await act(async () => resolve({ ok: true, data: { projectId, threads: [] } }));
    await waitFor(() => expect(chip).not.toHaveAttribute("aria-disabled"));
    await user.click(chip);
    expect(await log().findByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" })).toBeInTheDocument();
  });
});

describe("a question the server may have saved before it said so", () => {
  it("shows the saved question with « Réessayer » when the connection dropped before the answer started", async () => {
    const user = userEvent.setup();
    ask.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.mocked(loadAssistantConversations).mockResolvedValueOnce({ ok: true, data: { projectId, threads: [] } })
      .mockResolvedValue({ ok: true, data: { projectId, threads: [thread(opened, "Quel est le coût ?")] } });
    vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: thread(opened, "Quel est le coût ?"),
      messages: [message("q7", "user", "Quel est le coût ?")] } });
    render(<Conversation />);
    await waitFor(() => expect(loadAssistantConversations).toHaveBeenCalled());
    await write(user, "Quel est le coût ?");
    expect(await screen.findByTestId("assistant-error")).toHaveTextContent("La question est enregistrée, mais sa réponse n’est pas arrivée.");
    expect(field()).toHaveValue("");
    expect(log().getAllByTestId("assistant-message-user")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(body()).toMatchObject({ conversation: { projectId, threadId: opened, retryOf: "q7" } });
  });

  it("gives the draft back when the question is not in the conversation", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    ask.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<Conversation />);
    await log().findByText("Le total est de 100,00 €.");
    await write(user, "Et la TVA ?");
    await waitFor(() => expect(field()).toHaveValue("Et la TVA ?"));
    expect(log().queryByText("Et la TVA ?")).not.toBeInTheDocument();
  });
});

describe("what a conversation shows and says", () => {
  it("is not read out when it is read, and says once what arrives live", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    render(<Conversation />);
    await log().findByText("Le total est de 100,00 €.");
    expect(screen.getByRole("log", { name: "Conversation" })).toHaveAttribute("aria-live", "off");
    expect(status()).toHaveTextContent("");
    await write(user, "Et la TVA ?");
    await waitFor(() => expect(status()).toHaveTextContent("Réponse."));
    ask.mockResolvedValueOnce(stream({ type: "done", message: null, error: { code: "AI_TIMEOUT", message: "La réponse a dépassé le délai autorisé." } }));
    await write(user, "Et la remise ?");
    await waitFor(() => expect(status()).toHaveTextContent("La réponse a dépassé le délai autorisé."));
    expect(log().queryByRole("alert")).not.toBeInTheDocument();
  });

  it("asks again without the files under a question that had them, and says so under it", async () => {
    const user = userEvent.setup();
    ask.mockResolvedValueOnce(stream({ type: "started", question: message("q3", "user", "Résume le fichier.") },
      { type: "done", message: message("r3", "assistant", "", "failed"), error: { code: "AI_TIMEOUT", message: "Délai dépassé." } }));
    render(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    attach(file("note.txt"));
    await write(user, "Résume le fichier.");
    expect(await screen.findByTestId("assistant-retry-files")).toHaveTextContent(RETRY_WITHOUT_FILES);
    expect(body()).toHaveProperty("files");
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(body()).not.toHaveProperty("files");
    expect(body()).toMatchObject({ content: "Résume le fichier.", history: [] });
  });

  it("keeps a card drawn after a question in its place when the question gets its saved identity", async () => {
    const user = userEvent.setup();
    vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValue({ ok: true, data: estimateLineDetail(lineReading, lineId) });
    const answer = live();
    ask.mockImplementationOnce(answer.respond);
    render(<Conversation page={interaction({ estimateTools })} />);
    await write(user, "Quel est le coût ?");
    await user.click(screen.getByRole("button", { name: "Expliquer ce calcul" }));
    await screen.findByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" });
    await act(() => answer.send({ type: "started", question: message("q7", "user", "Quel est le coût ?"), thread: thread(opened, "Quel est le coût ?") }));
    const question = log().getAllByTestId("assistant-message-user")[0]!;
    const card = log().getByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" });
    expect(question.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(() => answer.close());
  });

  it("keeps an interrupted answer within the bounds of a saved one", async () => {
    const user = userEvent.setup();
    const answer = live();
    ask.mockImplementationOnce(answer.respond);
    render(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    await write(user, "Long ?");
    await act(() => answer.send({ type: "started", question: message("q7", "user", "Long ?") }));
    await act(() => answer.send({ type: "text", delta: "a".repeat(70_000) }));
    for (let index = 0; index < 30; index++) {
      await act(() => answer.send({ type: "tool_started", callId: `c${index}`, name: "lire_devis", activity: `Lecture ${index}` }));
      await act(() => answer.send({ type: "tool_finished", callId: `c${index}`, ok: false }));
    }
    await user.click(screen.getByRole("button", { name: "Arrêter la réponse" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Envoyer" })).toBeInTheDocument());
    const kept = JSON.parse(sessionStorage.getItem(tabStore)!).at(-1);
    expect(kept.text.length).toBeLessThanOrEqual(60_000);
    expect(kept.activity.length).toBeLessThanOrEqual(24);
    expect(kept.status).toBe("interrupted");
  });

  it("never writes an affaire's messages to the tab's storage, even while the conversation changes", async () => {
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    sessionStorage.setItem(tabStore, JSON.stringify([{ id: "t1", role: "user", text: "Question du catalogue", contextKey: "{}" }]));
    const written = vi.spyOn(Storage.prototype, "setItem");
    const { rerender } = render(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    await log().findByText("Question du catalogue");
    rerender(<Conversation />);
    await log().findByText("Le total est de 100,00 €.");
    rerender(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    await log().findByText("Question du catalogue");
    expect(written.mock.calls.filter(([key]) => key === tabStore).map(([, value]) => value).join("")).not.toMatch(/100,00/);
    written.mockRestore();
  });

  it("keeps the source links and file names this session showed when the conversation is read again", async () => {
    const user = userEvent.setup();
    ask.mockResolvedValueOnce(stream(
      { type: "started", question: message("q7", "user", "Résume le fichier."), thread: thread(opened, "Résume le fichier.") },
      { type: "done", message: message("r7", "assistant", "Voir le catalogue."), error: null, sources: [{ label: "Catalogue", href: "/dashboard/products" }] }));
    vi.mocked(loadAssistantConversations).mockResolvedValue({ ok: true, data: { projectId, threads: [thread(opened, "Résume le fichier.")] } });
    vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: thread(opened, "Résume le fichier."),
      messages: [message("q7", "user", "Résume le fichier."), message("r7", "assistant", "Voir le catalogue.")] } });
    render(<Conversation />);
    attach(file("note.txt"));
    await write(user, "Résume le fichier.");
    await log().findByText("Voir le catalogue.");
    await user.click(screen.getByRole("button", { name: "Conversations de l’affaire" }));
    await user.click(screen.getByRole("menuitem", { name: "Résume le fichier." }));
    await waitFor(() => expect(loadAssistantThread).toHaveBeenCalledWith(opened));
    expect(await log().findByRole("link", { name: "Catalogue" })).toBeVisible();
    expect(log().getByRole("list", { name: "Fichiers joints", hidden: true })).toHaveTextContent("note.txt");
  });
});

describe("the label of the next message, taken back", () => {
  it("puts back a removed label, and says that MergeOne's help answers when none is left", async () => {
    const user = userEvent.setup();
    render(<Conversation />);
    await user.click(screen.getByRole("button", { name: "Retirer Ligne · Tube cuivre 42×1,5 du message" }));
    expect(screen.getByTestId("assistant-context-chip")).toHaveTextContent("Ce devis");
    await user.click(screen.getByRole("button", { name: "Remettre Ligne · Tube cuivre 42×1,5" }));
    expect(screen.getByTestId("assistant-context-chip")).toHaveTextContent("Ligne · Tube cuivre 42×1,5");
    await waitFor(() => expect(screen.getByRole("button", { name: "Retirer Ligne · Tube cuivre 42×1,5 du message" })).toHaveFocus());
    for (const name of ["Ligne · Tube cuivre 42×1,5", "Ce devis", "Affaire"]) {
      await user.click(await screen.findByRole("button", { name: `Retirer ${name} du message` }));
    }
    expect(screen.getByTestId("assistant-no-label")).toHaveTextContent("L’aide de MergeOne répond");
    expect(screen.getByRole("button", { name: "Remettre Affaire" })).toBeVisible();
  });

  it("keeps « Ce devis » removed when « Affaire » arrives once the estimate's affaire is read", async () => {
    const user = userEvent.setup();
    let resolve: (value: Awaited<ReturnType<typeof loadAssistantConversations>>) => void = () => {};
    vi.mocked(loadAssistantConversations).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    render(<Conversation context={{ kind: "estimate", versionId }} page={plain} />);
    await user.click(screen.getByRole("button", { name: "Retirer Ce devis du message" }));
    await act(async () => resolve({ ok: true, data: { projectId, threads: [] } }));
    expect(await screen.findByTestId("assistant-context-chip")).toHaveTextContent("Affaire");
  });
});

describe("the tab's conversation", () => {
  it("asks a failed question again in the tab, with the history before it", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(tabStore, JSON.stringify([
      { id: "t1", role: "user", text: "Où est le tube ?", contextKey: JSON.stringify(catalogue) },
      { id: "t2", role: "assistant", text: "Dans le catalogue.", contextKey: JSON.stringify(catalogue) },
    ]));
    ask.mockResolvedValueOnce(stream({ type: "done", message: null, error: { code: "AI_TIMEOUT", message: "Délai dépassé." } }));
    render(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    await write(user, "Et le raccord ?");
    await user.click(await screen.findByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(body()).toMatchObject({ content: "Et le raccord ?", history: [
      { role: "user", content: "Où est le tube ?" }, { role: "assistant", content: "Dans le catalogue." }] });
    expect(log().getAllByTestId("assistant-message-user").map((bubble) => bubble.textContent)).toEqual(["Où est le tube ?", "Et le raccord ?"]);
  });

  it("refuses too many files and an unreadable one, removes one, and sends the others with the question", async () => {
    const user = userEvent.setup();
    render(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    attach(...Array.from({ length: ASSISTANT_MAX_FILES + 1 }, (_, index) => file(`note-${index}.txt`)));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByRole("list", { name: "Fichiers à envoyer" })).not.toBeInTheDocument();
    attach(file("plan.exe"));
    expect(screen.getByRole("alert")).toHaveTextContent("Choisissez un fichier lisible et non vide.");
    attach(file("a.txt"), file("b.txt"));
    await user.click(screen.getByRole("button", { name: "Retirer a.txt" }));
    expect(screen.getByRole("list", { name: "Fichiers à envoyer" })).toHaveTextContent("b.txt");
    await write(user, "Résume.");
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect((body().files as { name: string }[]).map(({ name }) => name)).toEqual(["b.txt"]);
    expect(screen.queryByRole("list", { name: "Fichiers à envoyer" })).not.toBeInTheDocument();
  });

  it("coalesces a burst of words and keeps the last unpainted text when stopped", async () => {
    const user = userEvent.setup();
    const answer = live();
    ask.mockImplementationOnce(answer.respond);
    render(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    await write(user, "Total ?");
    await act(() => answer.send({ type: "started", question: message("q7", "user", "Total ?") }));
    await act(() => answer.send({ type: "text", delta: "Le prix" }));
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 123);
    try {
      await act(() => answer.send({ type: "text", delta: " est de " }));
      await act(() => answer.send({ type: "text", delta: "120 € HT" }));
      expect(raf).toHaveBeenCalledOnce();
      expect(screen.getByTestId("assistant-draft")).toHaveTextContent("Le prix");
      expect(screen.getByTestId("assistant-draft")).not.toHaveTextContent("120");
      fireEvent.click(screen.getByRole("button", { name: "Arrêter la réponse" }));
      expect(await log().findByText("Le prix est de 120 € HT")).toBeVisible();
      expect(screen.queryByTestId("assistant-draft")).toBeNull();
    } finally { raf.mockRestore(); }
  });

  it("stops an answer with « Arrêter la réponse », keeping what was written", async () => {
    const user = userEvent.setup();
    const answer = live();
    ask.mockImplementationOnce(answer.respond);
    render(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    await write(user, "Long ?");
    await act(() => answer.send({ type: "started", question: message("q7", "user", "Long ?") }));
    await act(() => answer.send({ type: "text", delta: "Le début" }));
    await user.click(screen.getByRole("button", { name: "Arrêter la réponse" }));
    expect(await log().findByText("Réponse interrompue.")).toBeVisible();
    expect(log().getByText("Le début")).toBeVisible();
    expect(ask.mock.calls[0]![1].signal!.aborted).toBe(true);
  });

  it("shows another member or company in the same tab none of the first's conversation", async () => {
    sessionStorage.setItem(tabStore, JSON.stringify([{ id: "t1", role: "user", text: "Question du premier", contextKey: "{}" }]));
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    const { rerender } = render(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    await log().findByText("Question du premier");
    const other = "4e394786-f391-4cc7-9052-c48f8f104299";
    rerender(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} userId={other} />);
    await waitFor(() => expect(screen.queryByText("Question du premier")).not.toBeInTheDocument());
    rerender(<Conversation page={plain} tenantId={other} />);
    await waitFor(() => expect(loadAssistantConversations).toHaveBeenCalled());
    expect(loadAssistantThread).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Nouvelle conversation" })).toBeVisible();
  });
});

describe("the page's running workflow", () => {
  it("keeps the pricing round's card on screen after « Nouvelle conversation »", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [otherProject]: first }));
    const amounts = { cost: 0, line: null, total: 439_140 };
    const waiting = {
      runId: "run-fictif", step: "line", lineId, title: "Tube cuivre 42×1,5", position: 1, total: 3, busy: null, notice: null, readOnly: false,
      proposal: { id: "proposition-fictive", lineId, title: "Tube cuivre 42×1,5", token: "t", lineState: "{}", data: "{}", patch: { k_fo: 1.2 },
        change: "K FO 1,3 → 1,2", offer: null, basis: "computed", netLineTotal: true, currency: "EUR", before: amounts, after: { ...amounts, total: 438_000 } },
    };
    const round = { versionId, store: { read: () => waiting, subscribe: () => () => undefined }, start: vi.fn(), asked: vi.fn() } as unknown as NonNullable<Interaction["pricingRound"]>;
    render(<Conversation context={{ ...editor, projectId: otherProject }} page={interaction({ pricingRound: round })} />);
    await log().findByText("Le total est de 100,00 €.");
    expect(screen.getByText("K FO 1,3 → 1,2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Nouvelle conversation" }));
    expect(screen.queryByText("Le total est de 100,00 €.")).not.toBeInTheDocument();
    expect(screen.getByText("K FO 1,3 → 1,2")).toBeInTheDocument();
  });

  it("gives the focus to the card a chip brought when the chips leave a tool screen's sheet under 64rem", async () => {
    const user = userEvent.setup();
    vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValue({ ok: true, data: estimateLineDetail(lineReading, lineId) });
    render(<Conversation docked narrow page={interaction({ estimateTools })} />);
    const chip = await screen.findByRole("button", { name: "Expliquer ce calcul" });
    act(() => chip.focus());
    await user.keyboard("{Enter}");
    const card = await log().findByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" });
    await waitFor(() => expect(within(card).getByRole("heading")).toHaveFocus());
    expect(screen.queryByRole("group", { name: "Actions de la page" })).not.toBeInTheDocument();
  });
});

describe("what a question is compared with, before it leaves", () => {
  it("holds a question until the affaire's conversations are read, and never takes an older one for it when the send fails", async () => {
    const user = userEvent.setup();
    const older = [thread(first, "Résume les fichiers joints.")];
    let resolve: (value: Awaited<ReturnType<typeof loadAssistantConversations>>) => void = () => {};
    vi.mocked(loadAssistantConversations).mockReturnValueOnce(new Promise((done) => { resolve = done; }))
      .mockResolvedValue({ ok: true, data: { projectId, threads: older } });
    vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: older[0]!,
      messages: [message("q1", "user", "Résume les fichiers joints."), message("r1", "assistant", "Ancienne réponse.")] } });
    ask.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<Conversation />);
    attach(file("note.txt"));
    await user.type(field(), "{Enter}");
    expect(ask).not.toHaveBeenCalled();
    await act(async () => resolve({ ok: true, data: { projectId, threads: older } }));
    await user.click(await screen.findByRole("button", { name: "Envoyer" }));
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    // The draft and its file come back; the older conversation is not shown as the one just asked.
    await waitFor(() => expect(screen.getByRole("list", { name: "Fichiers à envoyer" })).toHaveTextContent("note.txt"));
    expect(screen.queryByText("Ancienne réponse.")).not.toBeInTheDocument();
    expect(loadAssistantThread).not.toHaveBeenCalled();
  });

  it("holds a question in a conversation whose messages could not be read, says why where it is shown, and reads it again", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    vi.mocked(loadAssistantThread).mockResolvedValueOnce({ ok: false, message: "Impossible de lire la conversation." });
    render(<Conversation />);
    expect(await screen.findByTestId("assistant-error")).toHaveTextContent("Impossible de lire la conversation.");
    // Said once, as it comes.
    expect(status()).toHaveTextContent("Impossible de lire la conversation.");
    await user.type(field(), "Et la TVA ?{Enter}");
    expect(ask).not.toHaveBeenCalled();
    expect(screen.getByTestId("assistant-error")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    await log().findByText("Le total est de 100,00 €.");
    await user.type(field(), "{Enter}");
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
  });

  it("says it checks whether a question that failed was saved, with nothing to stop, then gives the draft back", async () => {
    const user = userEvent.setup();
    let resolve: (value: Awaited<ReturnType<typeof loadAssistantConversations>>) => void = () => {};
    vi.mocked(loadAssistantConversations).mockResolvedValueOnce({ ok: true, data: { projectId, threads: [] } })
      .mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    ask.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<Conversation />);
    await write(user, "Quel est le coût ?");
    expect(await log().findByText(CHECKING)).toBeVisible();
    expect(log().queryByText("L’assistant répond…")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Arrêter la réponse" })).not.toBeInTheDocument();
    await user.type(field(), "{Enter}");
    expect(screen.getByText(CHECKING, { selector: "[role=alert]" })).toBeVisible();
    await act(async () => resolve({ ok: true, data: { projectId, threads: [] } }));
    await waitFor(() => expect(field()).toHaveValue("Quel est le coût ?"));
    expect(screen.queryByText(CHECKING)).not.toBeInTheDocument();
  });

  it("keeps a card drawn after a question under it when the conversation shows the question as the server saved it", async () => {
    const user = userEvent.setup();
    vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValue({ ok: true, data: estimateLineDetail(lineReading, lineId) });
    vi.mocked(loadAssistantConversations).mockResolvedValueOnce({ ok: true, data: { projectId, threads: [] } })
      .mockResolvedValue({ ok: true, data: { projectId, threads: [thread(opened, "Quel est le coût ?")] } });
    vi.mocked(loadAssistantThread).mockResolvedValue({ ok: true, data: { thread: thread(opened, "Quel est le coût ?"),
      messages: [message("q7", "user", "Quel est le coût ?")] } });
    const answer = live();
    ask.mockImplementationOnce(answer.respond);
    render(<Conversation page={interaction({ estimateTools })} />);
    await write(user, "Quel est le coût ?");
    await user.click(screen.getByRole("button", { name: "Expliquer ce calcul" }));
    const card = await log().findByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" });
    await act(() => answer.drop());
    expect(await screen.findByTestId("assistant-error")).toHaveTextContent("La question est enregistrée, mais sa réponse n’est pas arrivée.");
    const question = log().getAllByTestId("assistant-message-user").find((bubble) => bubble.textContent === "Quel est le coût ?")!;
    expect(question.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("what is said, and when", () => {
  it("says an answer as the member reads it, its citations by their labels, and clears it for another conversation", async () => {
    const user = userEvent.setup();
    ask.mockResolvedValueOnce(stream({ type: "done", message: message("r9", "assistant", `Voir [[ligne:${versionId}/${lineId}|Tube cuivre 42×1,5]].`), error: null }));
    render(<Conversation />);
    await write(user, "Où est le tube ?");
    await waitFor(() => expect(status()).toHaveTextContent("Voir Tube cuivre 42×1,5."));
    expect(status().textContent).not.toContain(lineId);
    await user.click(screen.getByRole("button", { name: "Nouvelle conversation" }));
    expect(status()).toHaveTextContent("");
  });

  it("says once that a deletion failed, and keeps the conversation the server only refused to delete", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    vi.mocked(removeAssistantThread).mockResolvedValue({ ok: false, message: "Affaire introuvable." });
    render(<Conversation />);
    await log().findByText("Le total est de 100,00 €.");
    await user.click(screen.getByRole("button", { name: "Conversations de l’affaire" }));
    await user.click(screen.getByRole("menuitem", { name: "Supprimer la conversation" }));
    await user.click(screen.getByRole("menuitem", { name: "Confirmer la suppression de la conversation" }));
    await waitFor(() => expect(status()).toHaveTextContent("Affaire introuvable."));
    expect(screen.getByTestId("assistant-error")).toHaveTextContent("Affaire introuvable.");
    expect(screen.getByRole("heading", { name: "Quel est le total ?" })).toBeVisible();
    expect(screen.queryByTestId("assistant-notice")).not.toBeInTheDocument();
  });

  it("says what a refusal is when it is not the conversation's own absence, the conversation kept", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(lastShown, JSON.stringify({ [projectId]: first }));
    ask.mockResolvedValueOnce(Response.json({ error: { code: "NOT_FOUND", message: "Devis introuvable." } }, { status: 404 }));
    render(<Conversation />);
    await log().findByText("Le total est de 100,00 €.");
    await write(user, "Et la TVA ?");
    expect(await screen.findByTestId("assistant-error")).toHaveTextContent("Devis introuvable.");
    expect(screen.queryByTestId("assistant-notice")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Quel est le total ?" })).toBeVisible();
    expect(field()).toHaveValue("Et la TVA ?");
    expect(JSON.parse(sessionStorage.getItem(lastShown)!)).toEqual({ [projectId]: first });
  });

  it("says beside « Réessayer » that it asks again without the files, after a Stop that unfolds nothing", async () => {
    const user = userEvent.setup();
    const answer = live();
    ask.mockImplementationOnce(answer.respond);
    render(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    attach(file("note.txt"));
    await write(user, "Résume le fichier.");
    await act(() => answer.send({ type: "started", question: message("q3", "user", "Résume le fichier.") }));
    await act(() => answer.send({ type: "text", delta: "Le fichier dit" }));
    await user.click(screen.getByRole("button", { name: "Arrêter la réponse" }));
    expect(await screen.findByRole("button", { name: "Réessayer" })).toBeVisible();
    expect(screen.getByText(RETRY_WITHOUT_FILES)).toBeVisible();
  });
});

describe("a turn tied to its conversation and its page", () => {
  it("never paints an answer being written under another conversation", async () => {
    const user = userEvent.setup();
    const answer = live();
    ask.mockImplementationOnce(answer.respond);
    const { rerender } = render(<Conversation />);
    await write(user, "Quel est le coût ?");
    await act(() => answer.send({ type: "text", delta: "Le coût partiel" }));
    expect(log().getByText("Le coût partiel")).toBeVisible();
    rerender(<Conversation context={catalogue} pathname="/dashboard/products" page={plain} />);
    expect(screen.queryByText("Le coût partiel")).not.toBeInTheDocument();
  });

  it("stops the answer when the conversation leaves the page, and writes nothing after", async () => {
    const user = userEvent.setup();
    const answer = live();
    ask.mockImplementationOnce(answer.respond);
    const { unmount } = render(<Conversation />);
    await write(user, "Quel est le coût ?");
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    const reads = vi.mocked(loadAssistantConversations).mock.calls.length;
    unmount();
    expect(ask.mock.calls[0]![1].signal!.aborted).toBe(true);
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    expect(sessionStorage.getItem(lastShown)).toBeNull();
    expect(loadAssistantConversations).toHaveBeenCalledTimes(reads);
    expect(loadAssistantThread).not.toHaveBeenCalled();
  });

  it("holds the voice while the page's affaire is read, as the field is", async () => {
    let resolve: (value: Awaited<ReturnType<typeof loadAssistantConversations>>) => void = () => {};
    vi.mocked(loadAssistantConversations).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    render(<Conversation context={{ kind: "estimate", versionId }} />);
    await screen.findByText(/Clé API/);
    expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeDisabled();
    await act(async () => resolve({ ok: true, data: { projectId, threads: [] } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeEnabled());
  });
});
