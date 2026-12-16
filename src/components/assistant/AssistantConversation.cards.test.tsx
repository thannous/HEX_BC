import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef, type ComponentProps, type ContextType } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { loadAssistantAiOptions, loadAssistantConversations } from "@/app/dashboard/_actions/assistant";
import { readEstimateSendBlockersFromPage, readSelectedEstimateLineFromPage, suggestAssistantCctpFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { AssistantAiSettingsProvider, useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import { estimateLineDetail, type EstimateReading } from "@/lib/assistant/estimate-reading";
import type { AssistantAiOptions } from "@/lib/assistant/request-settings";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { connectAssistantVoice, IDLE_VOICE } from "@/lib/assistant/voice-client";

import { createTakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";
import { createTakeoffToolViewStore } from "@/components/takeoff/takeoff-tool-view";

import AssistantConversation from "./AssistantConversation";
import { AssistantInteractionContext } from "./interaction-context";

vi.mock("@/app/dashboard/_actions/assistant", () => ({
  loadAssistantAiOptions: vi.fn(), loadAssistantConversations: vi.fn(), loadAssistantThread: vi.fn(), removeAssistantThread: vi.fn(),
}));
vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({
  readSelectedEstimateLineFromPage: vi.fn(), readEstimateSendBlockersFromPage: vi.fn(), readAssistantCctpFromPage: vi.fn(),
  suggestAssistantCctpFromPage: vi.fn(),
}));
vi.mock("./AssistantAnswer", async (original) => ({ ...await original<object>(), AnswerText: ({ text }: { text: string }) => <p>{text}</p> }));
vi.mock("@/lib/assistant/voice-client", async (importOriginal) => ({
  ...await importOriginal<object>(), connectAssistantVoice: vi.fn(),
}));

const userId = "2d394786-f391-4cc7-9052-c48f8f104201";
const tenantId = "2d394786-f391-4cc7-9052-c48f8f104202";
const versionId = "2d394786-f391-4cc7-9052-c48f8f104203";
/** The affaire of the estimate, as the server reads it: the estimate's conversation is saved with it. */
const affaireId = "2d394786-f391-4cc7-9052-c48f8f104209";
const lineId = "2d394786-f391-4cc7-9052-c48f8f104204";
const pathname = `/dashboard/estimates/${versionId}/edit`;
const storageKey = `mergeone:assistant:v1:${userId}:${tenantId}`;
const keyConnectionId = "2d394786-f391-4cc7-9052-c48f8f104205";
const preferences = { model: "fixture-model", reasoningEffort: null };
const options: AssistantAiOptions = { defaultSource: "personal_api_key", keyConnectionId, sources: { personal_api_key: {
  available: true, message: "", preferences, models: [{ id: preferences.model, name: "Fixture", reasoningEfforts: [], defaultReasoningEffort: null }],
} } };

const reading: EstimateReading = {
  view: "editor",
  version: { id: versionId, label: "V1", title: null, status: "draft", engine: 3, currency: "EUR", amountsBasis: "stored" },
  params: {}, warnings: [],
  totals: { grossHtCents: null, discountCents: null, roundingCents: null, totalHtCents: null, totalTaxCents: null, totalTtcCents: null, costHtCents: null },
  nodes: [{ id: lineId, parentId: null, type: "line", title: "Tube cuivre 42×1,5", position: 1, line: {
    quantity: 120, unit: "m", pricingStatus: null, description: null, source: null,
    inputs: { unitPriceHtCents: 1250, kFo: 1.3, hMoPerUnit: 0.2, hMo: 24, kMo: 1.1, taxRateBp: 2000 },
    amounts: { puHtCents: 2665, totalHtCents: 319_800, netHtCents: 319_800, costHtCents: 252_000, foHtCents: 195_000, moHtCents: 124_800, hours: "24" },
    foCostText: null,
  } }],
};

type Interaction = NonNullable<ContextType<typeof AssistantInteractionContext>>;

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

function Panel({ interaction, ...props }: { interaction: Interaction } & Partial<ComponentProps<typeof AssistantConversation>>) {
  return (
    <SWRConfig value={{ provider: () => cache }}>
      <AssistantAiSettingsProvider userId={userId} tenantId={tenantId}>
        <LoadSettings />
        <AssistantInteractionContext.Provider value={interaction}>
          <AssistantConversation context={{ kind: "estimate", versionId }} userId={userId} tenantId={tenantId} pathname={pathname}
            visible covered={false} onHome={false} openHome={vi.fn()} onWorkbookExclusion={vi.fn()} onWorkbookReliabilityZero={() => false}
            onCollapse={vi.fn()} docked={false} {...props} />
        </AssistantInteractionContext.Provider>
      </AssistantAiSettingsProvider>
    </SWRConfig>
  );
}

const requirementIds = ["2d394786-f391-4cc7-9052-c48f8f104211", "2d394786-f391-4cc7-9052-c48f8f104212", "2d394786-f391-4cc7-9052-c48f8f104213"];
const cctpReport = { items: requirementIds.map((id, index) => ({ id, prescription: `Exigence fictive ${index + 1}`, citation: null })),
  nextAfterId: null, canDecide: true };
const tools = () => ({
  versionId, missingPrices: 12, showMissingPrices: vi.fn(), canCompareSuppliers: vi.fn((id: string) => id === lineId), compareSuppliers: vi.fn(),
});
const base = (overrides: Partial<Interaction> = {}): Interaction => ({
  selection: { versionId, lineId, label: "Tube cuivre 42×1,5" }, materialDraftOnPage: false, showWorkflow: () => true,
  estimateTools: tools(), cctp: { versionId, report: cctpReport }, ...overrides,
});
const ask = vi.fn<(url: string, request: RequestInit) => Promise<Response>>();

/** A pricing round of the page (TI-746): its view stays empty, its gestures are recorded. */
const pricingRound = () => ({
  versionId, store: { read: () => null, subscribe: () => () => undefined }, start: vi.fn(), asked: vi.fn(),
}) as unknown as NonNullable<Interaction["pricingRound"]>;

/** The microphone is available once the options say a key is connected. */
async function startVoice(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(screen.getByRole("button", { name: "Démarrer la voix" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Démarrer la voix" }));
}

// Each test reads the AI options afresh, as a newly opened chatbox does.
let cache = new Map();
beforeEach(() => {
  cache = new Map();
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: options });
  // The server names the page's own affaire, and the estimate's.
  vi.mocked(loadAssistantConversations).mockImplementation(async (context) => {
    const page = context as { kind: string; projectId?: string };
    return { ok: true, data: page.kind === "estimate" || page.kind === "project" ? { projectId: page.projectId ?? affaireId, threads: [] } : null };
  });
  // A response is read once: each question gets its own.
  ask.mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: "done", message: { content: "Le CCTP demande un calorifuge.", status: "complete" } })}\n\n`));
  vi.stubGlobal("fetch", ask);
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

// TI-746, review 1 (finding 17): where the page has a pricing round, the chip starts it (its card, the preselection
// first, the grid filtered), and a question that leaves tells the round.
it("starts the pricing round from the chip when the page has one, and tells it when a question leaves", async () => {
  const user = userEvent.setup();
  const round = pricingRound();
  const interaction = base({ pricingRound: round });
  render(<Panel interaction={interaction} />);
  const actions = screen.getByRole("group", { name: "Actions de la page" });
  await user.click(within(actions).getByRole("button", { name: "12 lignes sans prix" }));
  expect(round.start).toHaveBeenCalledOnce();
  expect(interaction.estimateTools!.showMissingPrices).not.toHaveBeenCalled();
  await user.type(screen.getByRole("textbox", { name: "Votre message à l’assistant" }), "Ligne suivante ?{Enter}");
  await waitFor(() => expect(ask).toHaveBeenCalled());
  expect(round.asked).toHaveBeenCalledOnce();
  // A spoken question tells it too (PR 973, Codex review).
  let spokenQuestion: (() => void) | undefined;
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, _change, _workflow, question) => {
    spokenQuestion = question;
    return { stop: vi.fn(), setMicrophoneMuted: vi.fn(), selectLine: vi.fn() };
  });
  await startVoice(user);
  act(() => spokenQuestion!());
  expect(round.asked).toHaveBeenCalledTimes(2);
});

// PR 973, Codex review: a proposal the browser's agent prepared before the assistant was first opened shows at once.
it("shows the pricing round's waiting proposal when the panel first mounts", () => {
  const amounts = { cost: 0, line: null, total: 439_140 };
  const waiting = {
    runId: "run-fictif", step: "line", lineId, title: "Tube cuivre 42×1,5", position: 1, total: 3, busy: null, notice: null,
    readOnly: false,
    proposal: { id: "proposition-fictive", lineId, title: "Tube cuivre 42×1,5", token: "t", lineState: "{}", data: "{}", patch: { k_fo: 1.2 },
      change: "K FO 1,3 → 1,2", offer: null, basis: "computed", netLineTotal: true, currency: "EUR",
      before: amounts, after: { ...amounts, total: 438_000 } },
  };
  const round = { ...pricingRound(), store: { read: () => waiting, subscribe: () => () => undefined } } as unknown as NonNullable<Interaction["pricingRound"]>;
  render(<Panel interaction={base({ pricingRound: round })} />);
  expect(screen.getByRole("button", { name: "Appliquer" })).toBeEnabled();
  expect(screen.getByText("K FO 1,3 → 1,2")).toBeInTheDocument();
});

it("shows each page action from what the page declared, and the selected line as context", async () => {
  const user = userEvent.setup();
  const interaction = base();
  const { rerender } = render(<Panel interaction={interaction} />);

  const actions = screen.getByRole("group", { name: "Actions de la page" });
  expect(within(actions).getAllByRole("button").map((button) => button.textContent))
    .toEqual(["Expliquer ce calcul", "12 lignes sans prix", "3 exigences CCTP à arbitrer"]);
  expect(screen.getByTestId("assistant-context-chip")).toHaveTextContent("Ligne · Tube cuivre 42×1,5");
  expect(screen.getByTestId("assistant-context-chip")).toHaveAttribute("title", "Ligne · Tube cuivre 42×1,5");
  await user.click(within(actions).getByRole("button", { name: "12 lignes sans prix" }));
  expect(interaction.estimateTools!.showMissingPrices).toHaveBeenCalledTimes(1);
  // The chip draws the requirements the page read as one card, without a model call; asking again replaces it.
  vi.mocked(suggestAssistantCctpFromPage).mockResolvedValue({ ok: true, data: { status: "none", reason: "Suggestion désactivée." } });
  await user.click(within(actions).getByRole("button", { name: "3 exigences CCTP à arbitrer" }));
  const log = screen.getByRole("log", { name: "Conversation" });
  expect(within(log).getByRole("article", { name: "Exigence à arbitrer 1 / 3" })).toBeVisible();
  await user.click(within(log).getByRole("button", { name: "Exigence suivante →" }));
  await user.click(within(actions).getByRole("button", { name: "3 exigences CCTP à arbitrer" }));
  expect(within(log).getAllByRole("article").map((card) => card.getAttribute("aria-label"))).toEqual(["Exigence à arbitrer 2 / 3"]);
  expect(ask).not.toHaveBeenCalled();

  rerender(<Panel interaction={base({ selection: { versionId, lineId: null }, estimateTools: { ...tools(), missingPrices: 0 }, cctp: null })} />);
  expect(screen.queryByRole("group", { name: "Actions de la page" })).not.toBeInTheDocument();
  expect(screen.getByTestId("assistant-context-chip")).toHaveTextContent("Ce devis");
});

it("asks each CCTP requirement's suggestion once on its page and keeps the position, whatever redraws the card", async () => {
  const user = userEvent.setup();
  let update: Parameters<typeof connectAssistantVoice>[2] = () => {};
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    update = change;
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop: vi.fn(), setMicrophoneMuted: vi.fn(), selectLine: vi.fn() };
  });
  vi.mocked(suggestAssistantCctpFromPage).mockResolvedValue({ ok: true, data: {
    status: "suggested", treatments: [{ treatment: "excluded", probability: 0.9 }], line: null, preselection: true, note: null } });
  const { rerender } = render(<Panel interaction={base()} />);
  const chip = () => within(screen.getByRole("group", { name: "Actions de la page" })).getByRole("button", { name: "3 exigences CCTP à arbitrer" });
  const log = screen.getByRole("log", { name: "Conversation" });
  const card = () => within(log).getByRole("article", { name: /^Exigence à arbitrer/ });
  const asked = () => vi.mocked(suggestAssistantCctpFromPage).mock.calls.map(([, , id]) => id);

  // The reviewer's case: requirement 1, requirement 2, the chip again.
  await user.click(chip());
  await within(card()).findByRole("status", { name: "Traitement suggéré" });
  await user.click(within(card()).getByRole("button", { name: "Exigence suivante →" }));
  await within(card()).findByRole("status", { name: "Traitement suggéré" });
  await user.click(chip());
  expect(card()).toHaveAccessibleName("Exigence à arbitrer 2 / 3");
  expect(within(card()).getByRole("status", { name: "Traitement suggéré" })).toBeVisible();
  expect(asked()).toEqual(requirementIds.slice(0, 2));

  // Back from the requirements page without a decision: the page reads the same list again.
  rerender(<Panel interaction={base()} pathname={`/dashboard/estimates/${versionId}/source-review/requirements`} />);
  rerender(<Panel interaction={base({ cctp: { versionId, report: { ...cctpReport } } })} />);
  await user.click(chip());
  expect(card()).toHaveAccessibleName("Exigence à arbitrer 2 / 3");
  expect(within(card()).getByRole("status", { name: "Traitement suggéré" })).toBeVisible();

  // A voice answer takes the card's place while the voice speaks; the card comes back as it was.
  await startVoice(user);
  const spoken = { ...IDLE_VOICE, status: "speaking" as const, activities: [], answers: [{ id: "voice-1", text: "Réponse vocale." }] };
  act(() => update(spoken));
  expect(within(log).queryByRole("article")).not.toBeInTheDocument();
  act(() => update({ ...spoken, status: "ended" }));
  expect(await within(log).findByRole("article", { name: "Exigence à arbitrer 2 / 3" })).toBeVisible();
  expect(within(card()).getByRole("status", { name: "Traitement suggéré" })).toBeVisible();
  expect(asked()).toEqual(requirementIds.slice(0, 2));
});

it("asks a failed CCTP suggestion again only through « Redemander la suggestion », not when the card is drawn again", async () => {
  const user = userEvent.setup();
  let update: Parameters<typeof connectAssistantVoice>[2] = () => {};
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    update = change;
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop: vi.fn(), setMicrophoneMuted: vi.fn(), selectLine: vi.fn() };
  });
  vi.mocked(suggestAssistantCctpFromPage).mockResolvedValueOnce({ ok: false, message: "Decisions ne répond pas." }).mockResolvedValue({ ok: true, data: {
    status: "suggested", treatments: [{ treatment: "excluded", probability: 0.9 }], line: null, preselection: true, note: null } });
  render(<Panel interaction={base()} />);
  const chip = () => within(screen.getByRole("group", { name: "Actions de la page" })).getByRole("button", { name: "3 exigences CCTP à arbitrer" });
  const log = screen.getByRole("log", { name: "Conversation" });
  const card = () => within(log).getByRole("article", { name: /^Exigence à arbitrer/ });

  await user.click(chip());
  expect(await within(card()).findByText("Suggestion indisponible : Decisions ne répond pas.")).toBeVisible();
  // The chip clicked again, then a voice answer that takes the card's place until the voice ends.
  await user.click(chip());
  await startVoice(user);
  const spoken = { ...IDLE_VOICE, status: "speaking" as const, activities: [], answers: [{ id: "voice-1", text: "Réponse vocale." }] };
  act(() => update(spoken));
  act(() => update({ ...spoken, status: "ended" }));
  expect(await within(log).findByRole("article", { name: "Exigence à arbitrer 1 / 3" })).toBeVisible();
  expect(within(card()).getByText("Suggestion indisponible : Decisions ne répond pas.")).toBeVisible();
  expect(suggestAssistantCctpFromPage).toHaveBeenCalledOnce();

  await user.click(within(card()).getByRole("button", { name: "Redemander la suggestion" }));
  expect(await within(card()).findByRole("status", { name: "Traitement suggéré" })).toBeVisible();
  expect(vi.mocked(suggestAssistantCctpFromPage).mock.calls.map(([, , id]) => id)).toEqual([requirementIds[0], requirementIds[0]]);
});

it("keeps the editor's CCTP card where it was when the chip was used on the requirements page meanwhile, until another member", async () => {
  const user = userEvent.setup();
  vi.mocked(suggestAssistantCctpFromPage).mockResolvedValue({ ok: true, data: {
    status: "suggested", treatments: [{ treatment: "excluded", probability: 0.9 }], line: null, preselection: true, note: null } });
  const { rerender } = render(<Panel interaction={base()} />);
  const chip = () => within(screen.getByRole("group", { name: "Actions de la page" })).getByRole("button", { name: "3 exigences CCTP à arbitrer" });
  const card = () => within(screen.getByRole("log", { name: "Conversation" })).getByRole("article", { name: /^Exigence à arbitrer/ });
  const asked = () => vi.mocked(suggestAssistantCctpFromPage).mock.calls.map(([, , id]) => id);

  await user.click(chip());
  await within(card()).findByRole("status", { name: "Traitement suggéré" });
  await user.click(within(card()).getByRole("button", { name: "Exigence suivante →" }));
  await within(card()).findByRole("status", { name: "Traitement suggéré" });

  // « Arbitrer dans la revue », then the chip on the requirements page: that page has its own card and first request.
  rerender(<Panel interaction={base()} pathname={`/dashboard/estimates/${versionId}/source-review/requirements`} />);
  await user.click(chip());
  expect(card()).toHaveAccessibleName("Exigence à arbitrer 1 / 3");
  await within(card()).findByRole("status", { name: "Traitement suggéré" });

  // Back on the editor without a decision.
  rerender(<Panel interaction={base({ cctp: { versionId, report: { ...cctpReport } } })} />);
  await user.click(chip());
  expect(card()).toHaveAccessibleName("Exigence à arbitrer 2 / 3");
  expect(within(card()).getByRole("status", { name: "Traitement suggéré" })).toBeVisible();
  expect(asked()).toEqual([...requirementIds.slice(0, 2), requirementIds[0]]);

  // Another member in the same tab, then the first one again: the card's memories went with the first member.
  rerender(<Panel interaction={base()} userId="2d394786-f391-4cc7-9052-c48f8f104299" />);
  rerender(<Panel interaction={base()} />);
  await user.click(chip());
  expect(card()).toHaveAccessibleName("Exigence à arbitrer 1 / 3");
});

it("keeps the cards asked before the editor names its affaire in the estimate's conversation, whatever the label says", async () => {
  const user = userEvent.setup();
  vi.mocked(suggestAssistantCctpFromPage).mockResolvedValue({ ok: true, data: { status: "none", reason: "Suggestion désactivée." } });
  vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValue({ ok: true, data: estimateLineDetail(reading, lineId) });
  // The chatbox opens on the route's estimate while the editor is still loading: the chips are there already.
  const { rerender } = render(<Panel interaction={base()} />);
  const actions = screen.getByRole("group", { name: "Actions de la page" });
  await user.click(within(actions).getByRole("button", { name: "3 exigences CCTP à arbitrer" }));
  await user.click(within(actions).getByRole("button", { name: "Expliquer ce calcul" }));
  const log = screen.getByRole("log", { name: "Conversation" });
  expect(await within(log).findByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" })).toBeVisible();
  expect(within(log).getByRole("article", { name: "Exigence à arbitrer 1 / 3" })).toBeVisible();

  // The editor has read the estimate and names its affaire: the same page, the same estimate, the same conversation.
  const editor = { kind: "project" as const, projectId: "2d394786-f391-4cc7-9052-c48f8f104206",
    screen: { screen: "estimate_editor" as const, versionId } };
  rerender(<Panel interaction={base()} context={editor} />);
  expect(within(log).getAllByRole("article").map((card) => card.getAttribute("aria-label")))
    .toEqual(["Calcul de la ligne Tube cuivre 42×1,5", "Exigence à arbitrer 1 / 3"]);

  // The label narrows or widens the next question, not the conversation: the cards stay.
  for (const label of ["Ligne · Tube cuivre 42×1,5", "Ce devis", "Affaire"]) {
    await user.click(await screen.findByRole("button", { name: "Retirer " + label + " du message" }));
  }
  expect(screen.queryByTestId("assistant-context-chip")).not.toBeInTheDocument();
  expect(within(log).getAllByRole("article")).toHaveLength(2);
});

it("draws the saved calculation of the selected line in the conversation without saving it or sending it to the model", async () => {
  const user = userEvent.setup();
  const detail = estimateLineDetail(reading, lineId);
  vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValue({ ok: true, data: detail });
  const interaction = base();
  render(<Panel interaction={interaction} />);
  const draft = screen.getByRole("textbox", { name: "Votre message à l’assistant" });
  await user.type(draft, "Brouillon gardé");

  await user.click(screen.getByRole("button", { name: "Expliquer ce calcul" }));
  const card = await screen.findByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" });
  expect(readSelectedEstimateLineFromPage).toHaveBeenCalledWith({ userId, tenantId }, versionId, lineId);
  expect(screen.getByRole("log", { name: "Conversation" })).toHaveTextContent("Explique le calcul de cette ligne");
  expect(card).toHaveTextContent(detail.calcul!.pu_ht!);
  expect(card).toHaveTextContent(detail.calcul!.total_ht!);
  expect(sessionStorage.getItem(storageKey) ?? "").not.toMatch(/Explique le calcul|3 198,00/);

  await user.click(within(card).getByRole("button", { name: "Comparer les fournisseurs" }));
  expect(interaction.estimateTools!.compareSuppliers).toHaveBeenCalledWith(lineId);
  await waitFor(() => expect(within(card).getByRole("button", { name: "Que dit le CCTP ?" })).toBeEnabled());
  await user.click(within(card).getByRole("button", { name: "Que dit le CCTP ?" }));
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  const body = JSON.parse(String(ask.mock.calls[0]![1].body));
  expect(body).toMatchObject({ content: "Que dit le CCTP sur « Tube cuivre 42×1,5 » ?", context: { kind: "estimate", versionId }, history: [],
    aiSettings: { source: "personal_api_key", model: "fixture-model", connectionId: keyConnectionId } });
  expect(JSON.stringify(body)).not.toContain("3 198,00");
  expect(await within(screen.getByRole("log", { name: "Conversation" })).findByText("Le CCTP demande un calorifuge.")).toBeVisible();
  expect(draft).toHaveValue("Brouillon gardé");
});

it("reads what blocks the send at the click, once per gesture, and draws its card without saving it or sending it to the model", async () => {
  const user = userEvent.setup();
  let resolve: (value: Awaited<ReturnType<typeof readEstimateSendBlockersFromPage>>) => void = () => {};
  vi.mocked(readEstimateSendBlockersFromPage).mockReturnValue(new Promise((done) => { resolve = done; }));
  render(<Panel interaction={base({ estimateTools: { ...tools(), sendBlockers: { count: 2 } } })} />);
  const actions = screen.getByRole("group", { name: "Actions de la page" });
  // Three actions in the row, nearest to the selection first: the send's check waits behind « +1 ».
  expect(within(actions).queryByRole("button", { name: "Ce qui bloque l’envoi 2" })).not.toBeInTheDocument();
  await user.click(within(actions).getByRole("button", { name: "1 autre action" }));
  const chip = within(actions).getByRole("button", { name: "Ce qui bloque l’envoi 2" });

  await user.click(chip);
  await user.click(chip);
  expect(readEstimateSendBlockersFromPage).toHaveBeenCalledTimes(1);
  expect(readEstimateSendBlockersFromPage).toHaveBeenCalledWith({ userId, tenantId }, versionId);
  expect(chip).toHaveAttribute("aria-busy", "true");
  expect(within(actions).getByRole("button", { name: "Expliquer ce calcul" })).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByText("Lecture du contrôle d’envoi…")).toBeVisible();

  await act(async () => resolve({ ok: true, data: {
    draft: true, versionId, checkedAt: "2026-12-01T13:05:00.000Z", warnings: [],
    blocking: [{ key: "missing_price", label: "Prix manquant (contrôle)", description: "Une ligne sans prix.", severity: "blocking", count: 1,
      forcing: "admin", target: { kind: "lines", lines: [{ id: lineId, title: "Tube cuivre 42×1,5" }], more: 0 } }],
  } }));
  const card = screen.getByRole("article", { name: "Contrôle d’envoi" });
  expect(screen.getByRole("log", { name: "Conversation" })).toHaveTextContent("Qu’est-ce qui bloque l’envoi ?");
  expect(within(card).getByRole("region", { name: "Bloquants (1)" })).toHaveTextContent("Prix manquant (contrôle)");
  expect(within(card).getByRole("link", { name: "Tube cuivre 42×1,5" })).toHaveAttribute("href", `${pathname}?focusItemId=${lineId}`);
  expect(chip).not.toHaveAttribute("aria-busy");
  expect(sessionStorage.getItem(storageKey) ?? "").not.toMatch(/bloque l’envoi|Prix manquant/);

  await waitFor(() => expect(screen.getByRole("button", { name: "Envoyer" })).toBeDisabled());
  await user.type(screen.getByRole("textbox", { name: "Votre message à l’assistant" }), "Et ensuite ?{Enter}");
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(ask.mock.calls[0]![1].body)).history).toEqual([]);
});

it("shows the send chip without a count until the editor has read the check, and its click reads the check again", async () => {
  const user = userEvent.setup();
  vi.mocked(readEstimateSendBlockersFromPage).mockRejectedValue(new TypeError("Failed to fetch"));
  render(<Panel interaction={base({ estimateTools: { ...tools(), sendBlockers: { count: null } } })} />);
  const actions = screen.getByRole("group", { name: "Actions de la page" });
  await user.click(within(actions).getByRole("button", { name: "1 autre action" }));
  const chip = within(actions).getAllByRole("button").at(-2)!;
  expect(chip).toHaveTextContent(/^Ce qui bloque l’envoi$/);

  // The preload could not be read: the click reads the check itself and says, in the conversation, that it failed.
  await user.click(chip);
  expect(readEstimateSendBlockersFromPage).toHaveBeenCalledWith({ userId, tenantId }, versionId);
  expect(await within(screen.getByRole("log", { name: "Conversation" })).findByRole("alert")).toHaveTextContent("Le contrôle d’envoi n’a pas pu être lu.");
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
});

it("drops the cards of a member when another member or company opens the chatbox", async () => {
  const user = userEvent.setup();
  vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValue({ ok: true, data: estimateLineDetail(reading, lineId) });
  const { rerender } = render(<Panel interaction={base()} />);
  await user.click(screen.getByRole("button", { name: "Expliquer ce calcul" }));
  expect(await screen.findByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" })).toBeVisible();

  rerender(<Panel interaction={base()} tenantId="2d394786-f391-4cc7-9052-c48f8f104299" />);
  await waitFor(() => expect(screen.queryByRole("article")).not.toBeInTheDocument());
  expect(screen.getByRole("log", { name: "Conversation" })).not.toHaveTextContent("Explique le calcul de cette ligne");
});

it("shows the whole conversation when a card is drawn, and opens on it again after a fold while it is the last thing", async () => {
  const user = userEvent.setup();
  vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValue({ ok: true, data: estimateLineDetail(reading, lineId) });
  const { rerender } = render(<Panel interaction={base()} />);
  const whole = screen.getByRole("button", { name: "Toute la conversation" });
  expect(whole).toHaveAttribute("aria-expanded", "false");
  await user.click(screen.getByRole("button", { name: "Expliquer ce calcul" }));
  expect(await screen.findByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" })).toBeVisible();
  expect(whole).toHaveAttribute("aria-expanded", "true");

  rerender(<Panel interaction={base()} visible={false} />);
  rerender(<Panel interaction={base()} />);
  expect(screen.getByRole("button", { name: "Toute la conversation" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" })).toBeVisible();
});

it("writes a refused reading in the conversation, without a card", async () => {
  const user = userEvent.setup();
  vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValue({ ok: false, message: "Ligne introuvable dans ce devis." });
  render(<Panel interaction={base()} />);
  await user.click(screen.getByRole("button", { name: "Expliquer ce calcul" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Ligne introuvable dans ce devis.");
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
});

it("adds a written answer of the voice to the conversation once, keeps only it while speaking, and never sends it back as history", async () => {
  const user = userEvent.setup();
  let update: Parameters<typeof connectAssistantVoice>[2] = () => {};
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    update = change;
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop: vi.fn(), setMicrophoneMuted: vi.fn(), selectLine: vi.fn() };
  });
  // Outside an affaire, the tab keeps the conversation and sends its history.
  sessionStorage.setItem(storageKey, JSON.stringify([
    { id: "q1", role: "user", text: "Question écrite", contextKey: JSON.stringify({ kind: "catalogue" }) },
    { id: "a1", role: "assistant", text: "Réponse écrite", contextKey: JSON.stringify({ kind: "catalogue" }) },
  ]));
  render(<Panel interaction={base({ selection: null, estimateTools: null, cctp: null })} context={{ kind: "catalogue" }} pathname="/dashboard/products" />);
  await startVoice(user);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Réduire l’assistant" })).not.toBeInTheDocument());
  const spoken = { ...IDLE_VOICE, status: "speaking" as const, activities: ["Lecture de la ligne sélectionnée"],
    answers: [{ id: "voice-1", text: "Offre à 84 euros préparée." }] };
  act(() => update(spoken));
  act(() => update({ ...spoken, transcript: "Offre à 84 euros." }));

  const log = screen.getByRole("log", { name: "Conversation" });
  expect(within(log).getAllByText("Offre à 84 euros préparée.")).toHaveLength(1);
  expect(log).not.toHaveTextContent("Question écrite");
  expect(screen.queryByRole("textbox", { name: "Votre message à l’assistant" })).not.toBeInTheDocument();

  act(() => update({ ...spoken, status: "ended" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Réduire l’assistant" })).toBeVisible());
  expect(log).toHaveTextContent("Question écrite");
  expect(within(log).getAllByText("Offre à 84 euros préparée.")).toHaveLength(1);
  // Its readings were said, one line at a time, while it spoke: none stays once the session is over.
  expect(log).not.toHaveTextContent("Lecture de la ligne sélectionnée");
  expect(JSON.parse(sessionStorage.getItem(storageKey)!)).toContainEqual(expect.objectContaining({ text: "Offre à 84 euros préparée.", voice: true }));

  await user.type(screen.getByRole("textbox", { name: "Votre message à l’assistant" }), "Et ensuite ?{Enter}");
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(ask.mock.calls[0]![1].body)).history).toEqual([
    { role: "user", content: "Question écrite" }, { role: "assistant", content: "Réponse écrite" },
  ]);
});

it("keeps the composer field, its focus and the draft when the AI options arrive with a key connection", async () => {
  const user = userEvent.setup();
  let resolve: (value: Awaited<ReturnType<typeof loadAssistantAiOptions>>) => void = () => {};
  vi.mocked(loadAssistantAiOptions).mockReturnValue(new Promise((done) => { resolve = done; }));
  render(<Panel interaction={base()} />);
  const field = screen.getByRole("textbox", { name: "Votre message à l’assistant" });
  await user.click(field);
  await user.type(field, "Bonj");

  await act(async () => resolve({ ok: true, data: options }));
  expect(await screen.findByRole("button", { name: "Démarrer la voix" })).toBeEnabled();
  expect(screen.getByRole("textbox", { name: "Votre message à l’assistant" })).toBe(field);
  expect(field).toHaveFocus();
  await user.keyboard("our");
  expect(field).toHaveValue("Bonjour");
});

it("puts the focus on « Arrêter la voix » when the voice starts, and back on the microphone when it ends", async () => {
  const user = userEvent.setup();
  let update: Parameters<typeof connectAssistantVoice>[2] = () => {};
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    update = change;
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop: vi.fn(), setMicrophoneMuted: vi.fn(), selectLine: vi.fn() };
  });
  render(<Panel interaction={base()} />);
  await startVoice(user);
  expect(screen.getByRole("button", { name: "Arrêter la voix" })).toHaveFocus();
  act(() => update({ ...IDLE_VOICE, status: "ended" }));
  expect(screen.getByRole("button", { name: "Démarrer la voix" })).toHaveFocus();
});

it("hides the page's actions while the voice speaks, and shows them again once it ends", async () => {
  const user = userEvent.setup();
  let update: Parameters<typeof connectAssistantVoice>[2] = () => {};
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    update = change;
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop: vi.fn(), setMicrophoneMuted: vi.fn(), selectLine: vi.fn() };
  });
  render(<Panel interaction={base()} />);
  expect(screen.getByRole("group", { name: "Actions de la page" })).toBeVisible();
  await startVoice(user);
  act(() => update({ ...IDLE_VOICE, status: "speaking", answers: [{ id: "v1", text: "Le total est de 3 198 € HT." }] }));
  expect(screen.queryByRole("group", { name: "Actions de la page" })).not.toBeInTheDocument();
  act(() => update({ ...IDLE_VOICE, status: "ended", answers: [{ id: "v1", text: "Le total est de 3 198 € HT." }] }));
  expect(screen.getByRole("group", { name: "Actions de la page" })).toBeVisible();
});

it("reads a line's calculation once at a time, whatever the clicks during the reading", async () => {
  const user = userEvent.setup();
  let resolve: (value: Awaited<ReturnType<typeof readSelectedEstimateLineFromPage>>) => void = () => {};
  vi.mocked(readSelectedEstimateLineFromPage).mockReturnValue(new Promise((done) => { resolve = done; }));
  render(<Panel interaction={base({ estimateTools: { ...tools(), sendBlockers: { count: 2 } } })} />);
  const explain = screen.getByRole("button", { name: "Expliquer ce calcul" });
  await user.click(screen.getByRole("button", { name: "1 autre action" }));
  const send = screen.getByRole("button", { name: "Ce qui bloque l’envoi 2" });
  // From the keyboard: the chip keeps the focus and says it is busy, without becoming disabled.
  explain.focus();
  await user.keyboard("{Enter}");
  await user.keyboard("{Enter}");
  await user.click(explain);
  expect(readSelectedEstimateLineFromPage).toHaveBeenCalledTimes(1);
  expect(explain).toHaveFocus();
  expect(explain).toBeEnabled();
  expect(explain).toHaveAttribute("aria-disabled", "true");
  expect(explain).toHaveAttribute("aria-busy", "true");
  // The other card chip says it is disabled too, rather than dropping a click in silence; it keeps the focus it gets.
  expect(send).toHaveAttribute("aria-disabled", "true");
  expect(send).not.toHaveAttribute("aria-busy");
  expect(screen.getByRole("button", { name: "12 lignes sans prix" })).not.toHaveAttribute("aria-disabled");
  send.focus();
  await user.keyboard("{Enter}");
  expect(readEstimateSendBlockersFromPage).not.toHaveBeenCalled();
  expect(send).toHaveFocus();
  explain.focus();

  await act(async () => resolve({ ok: true, data: estimateLineDetail(reading, lineId) }));
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(explain).toHaveFocus();
  expect(explain).not.toHaveAttribute("aria-disabled", "true");
  expect(send).not.toHaveAttribute("aria-disabled", "true");
});

it("asks a calculation card's question about its page, whatever the label says", async () => {
  const user = userEvent.setup();
  vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValue({ ok: true, data: estimateLineDetail(reading, lineId) });
  render(<Panel interaction={base()} />);
  await user.click(screen.getByRole("button", { name: "Expliquer ce calcul" }));
  const card = await screen.findByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" });
  for (const label of ["Ligne · Tube cuivre 42×1,5", "Ce devis", "Affaire"]) {
    await user.click(await screen.findByRole("button", { name: "Retirer " + label + " du message" }));
  }
  await waitFor(() => expect(within(card).getByRole("button", { name: "Que dit le CCTP ?" })).toBeEnabled());
  await user.click(within(card).getByRole("button", { name: "Que dit le CCTP ?" }));
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(ask.mock.calls[0]![1].body))).toMatchObject({
    context: { kind: "estimate", versionId }, page: "estimate", selectedLineId: null,
  });
});

it("comes back whole after being folded during the voice, and can start and stop another session", async () => {
  const user = userEvent.setup();
  const stop = vi.fn();
  let update: Parameters<typeof connectAssistantVoice>[2] = () => {};
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    update = change;
    change({ ...IDLE_VOICE, status: "connecting" });
    return { stop, setMicrophoneMuted: vi.fn(), selectLine: vi.fn() };
  });
  const { rerender } = render(<Panel interaction={base()} />);
  await startVoice(user);
  act(() => update({ ...IDLE_VOICE, status: "listening" }));
  // The header folds while the voice runs.
  expect(screen.queryByRole("button", { name: "Réduire l’assistant" })).not.toBeInTheDocument();

  rerender(<Panel interaction={base()} visible={false} />);
  expect(stop).toHaveBeenCalledTimes(1);
  rerender(<Panel interaction={base()} />);
  expect(screen.getByRole("button", { name: "Réduire l’assistant" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Arrêter la voix" })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Votre message à l’assistant" })).toBeVisible();

  await startVoice(user);
  expect(connectAssistantVoice).toHaveBeenCalledTimes(2);
  await user.click(screen.getByRole("button", { name: "Arrêter la voix" }));
  expect(stop).toHaveBeenCalledTimes(2);
});

it("lets a reading start on another page while the previous page's reading is still out", async () => {
  const user = userEvent.setup();
  vi.mocked(readSelectedEstimateLineFromPage).mockReturnValue(new Promise(() => {}));
  const otherVersion = "2d394786-f391-4cc7-9052-c48f8f104206";
  const otherLine = "2d394786-f391-4cc7-9052-c48f8f104207";
  const { rerender } = render(<Panel interaction={base()} />);
  await user.click(screen.getByRole("button", { name: "Expliquer ce calcul" }));

  rerender(<Panel interaction={base({ selection: { versionId: otherVersion, lineId: otherLine, label: "Vanne à sphère DN 50" } })}
    context={{ kind: "estimate", versionId: otherVersion }} pathname={`/dashboard/estimates/${otherVersion}/edit`} />);
  await user.click(screen.getByRole("button", { name: "Expliquer ce calcul" }));
  expect(readSelectedEstimateLineFromPage).toHaveBeenLastCalledWith({ userId, tenantId }, otherVersion, otherLine);
  expect(readSelectedEstimateLineFromPage).toHaveBeenCalledTimes(2);
});

it("lets a new reading start back on a page whose pending card was dropped, and drops that card's late result", async () => {
  const user = userEvent.setup();
  type Read = Awaited<ReturnType<typeof readSelectedEstimateLineFromPage>>;
  const answers: Array<(value: Read) => void> = [];
  vi.mocked(readSelectedEstimateLineFromPage).mockImplementation(() => new Promise<Read>((done) => { answers.push(done); }));
  const otherVersion = "2d394786-f391-4cc7-9052-c48f8f104206";
  const { rerender } = render(<Panel interaction={base()} />);
  await user.click(screen.getByRole("button", { name: "Expliquer ce calcul" }));

  rerender(<Panel interaction={base({ selection: { versionId: otherVersion, lineId: null } })}
    context={{ kind: "estimate", versionId: otherVersion }} pathname={`/dashboard/estimates/${otherVersion}/edit`} />);
  rerender(<Panel interaction={base()} />);
  const explain = screen.getByRole("button", { name: "Expliquer ce calcul" });
  expect(explain).not.toHaveAttribute("aria-disabled", "true");
  await user.click(explain);
  expect(readSelectedEstimateLineFromPage).toHaveBeenCalledTimes(2);
  expect(explain).toHaveAttribute("aria-busy", "true");

  // The first reading answers late: its card was dropped with its page, so nothing is drawn from it.
  const detail = estimateLineDetail(reading, lineId);
  await act(async () => answers[0]!({ ok: true, data: { ...detail, designation: "Lecture périmée" } }));
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
  expect(explain).toHaveAttribute("aria-busy", "true");
  await act(async () => answers[1]!({ ok: true, data: detail }));
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.getByRole("article")).toHaveAccessibleName("Calcul de la ligne Tube cuivre 42×1,5");
});

/** A voice session that stays in « À l’écoute » until the test ends it. */
function listeningVoice() {
  vi.mocked(connectAssistantVoice).mockImplementation((_input, _audio, change) => {
    change({ ...IDLE_VOICE, status: "listening" });
    return { stop: vi.fn(), setMicrophoneMuted: vi.fn(), selectLine: vi.fn() };
  });
}

it("sends no written question from a calculation card while the voice runs", async () => {
  const user = userEvent.setup();
  vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValue({ ok: true, data: estimateLineDetail(reading, lineId) });
  listeningVoice();
  render(<Panel interaction={base()} />);
  await user.click(screen.getByRole("button", { name: "Expliquer ce calcul" }));
  const card = await screen.findByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" });
  await waitFor(() => expect(within(card).getByRole("button", { name: "Que dit le CCTP ?" })).toBeEnabled());
  await startVoice(user);

  // The card is the conversation's last element: it stays on screen during the voice, its question does not.
  const shown = screen.getByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" });
  await user.click(within(shown).getByRole("button", { name: "Que dit le CCTP ?" }));
  expect(ask).not.toHaveBeenCalled();
  expect(within(shown).getByRole("button", { name: "Que dit le CCTP ?" })).toBeDisabled();
  expect(within(shown).getByRole("button", { name: "Comparer les fournisseurs" })).toBeEnabled();
});

it("refuses the home Web MCP question while the voice runs", async () => {
  const user = userEvent.setup();
  window.history.replaceState(null, "", "/dashboard");
  const tools = new Map<string, WebMcpTool>();
  Object.defineProperty(document, "modelContext", { configurable: true, value: {
    async registerTool(tool: WebMcpTool, { signal }: { signal: AbortSignal }) {
      tools.set(tool.name, tool);
      signal.addEventListener("abort", () => tools.delete(tool.name), { once: true });
    },
  } });
  listeningVoice();
  try {
    render(<Panel interaction={base({ selection: null })} context={{ kind: "home" }} pathname="/dashboard" onHome />);
    await startVoice(user);
    const tool = tools.get("poser_question_assistant_accueil")!;
    await act(async () => {
      await expect(tool.execute({ question: "Où suis-je ?" }, { signal: new AbortController().signal }))
        .resolves.toEqual({ erreur: "Une session vocale est en cours : arrêtez la voix avant de poser une question écrite." });
    });
    expect(ask).not.toHaveBeenCalled();
  } finally {
    window.history.replaceState(null, "", "/");
    Reflect.deleteProperty(document, "modelContext");
  }
});

it("sends the line its chip names with a written question, and opens only a well-formed preview of the answer", async () => {
  const user = userEvent.setup();
  const showWorkflow = vi.fn(() => true);
  const workflow = { kind: "cctp", versionId, report: { items: [], nextAfterId: null, canDecide: true }, openFirst: false };
  const answer = (text: string) => new Response([
    { type: "workflow", id: "2d394786-f391-4cc7-9052-c48f8f104206", workflow: { ...workflow, versionId: "devis-inconnu" } },
    { type: "workflow", id: "2d394786-f391-4cc7-9052-c48f8f104207", workflow },
    { type: "done", message: { content: text, status: "complete" } },
  ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
  ask.mockResolvedValueOnce(answer("Aucune exigence sans lien.")).mockResolvedValueOnce(answer("Sélectionnez une ligne."));
  const { rerender } = render(<Panel interaction={base({ showWorkflow, materialDraftOnPage: true, materialDraftBlocked: () => "pending" })} />);
  expect(screen.getByTestId("assistant-context-chip")).toHaveTextContent("Ligne · Tube cuivre 42×1,5");
  const field = screen.getByRole("textbox", { name: "Votre message à l’assistant" });
  await user.type(field, "Pourquoi ce prix pour cette ligne ?");
  await waitFor(() => expect(screen.getByRole("button", { name: "Envoyer" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Envoyer" }));
  expect(await within(screen.getByRole("log", { name: "Conversation" })).findByText("Aucune exigence sans lien.")).toBeVisible();
  expect(showWorkflow).toHaveBeenCalledExactlyOnceWith(workflow);
  expect(JSON.parse(String(ask.mock.calls[0]?.[1].body))).toMatchObject({
    context: { kind: "estimate", versionId }, page: "estimate", selectedLineId: lineId, materialDraftOnPage: true,
    materialDraftBlocked: "pending",
  });

  // Without a selected line the chip promises none, and the question carries none.
  rerender(<Panel interaction={base({ showWorkflow, selection: { versionId, lineId: null } })} />);
  expect(screen.getByTestId("assistant-context-chip")).toHaveTextContent("Ce devis");
  await user.type(field, "Et cette ligne ?");
  await user.click(screen.getByRole("button", { name: "Envoyer" }));
  expect(await within(screen.getByRole("log", { name: "Conversation" })).findByText("Sélectionnez une ligne.")).toBeVisible();
  const second = JSON.parse(String(ask.mock.calls[1]?.[1].body));
  expect(second).toMatchObject({ selectedLineId: null });
  expect(second).not.toHaveProperty("materialDraftOnPage");
  expect(second).not.toHaveProperty("materialDraftBlocked");
});

// TI-744: a written correction aims at the draft the card shows when the question leaves, and only at an open one.
it("sends the open material draft as the card shows it with a written question, and none while a save waits or without a draft", async () => {
  const user = userEvent.setup();
  const view = { id: "2d394786-f391-4cc7-9052-c48f8f1042c1", lines: [{ id: 0, productType: "Coude cuivre" }, { id: 3, productType: "Té cuivre" }] };
  let blocked: "open" | "pending" | undefined = "open";
  const reply = () => new Response(`data: ${JSON.stringify({ type: "done", message: { content: "Vu.", status: "complete" } })}\n\n`);
  ask.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply());
  render(<Panel interaction={base({ materialDraftOnPage: true, materialDraftBlocked: () => blocked, materialDraftView: () => view })} />);
  const field = screen.getByRole("textbox", { name: "Votre message à l’assistant" });
  const sent = async (question: string, index: number) => {
    await user.type(field, question);
    await waitFor(() => expect(screen.getByRole("button", { name: "Envoyer" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Envoyer" }));
    await waitFor(() => expect(within(screen.getByRole("log", { name: "Conversation" })).getAllByText("Vu.")).toHaveLength(index + 1));
    return JSON.parse(String(ask.mock.calls[index]?.[1].body)) as Record<string, unknown>;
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

// The takeoff's guided review of the gaps (TI-745): its chip reads nothing, counts the gaps only once the page shows them,
// and its card follows the page; leaving the page drops it.
it("counts the takeoff's gaps once the page shows them, reading nothing, and draws the review's card where it was started", async () => {
  const user = userEvent.setup();
  const projectId = "2d394786-f391-4cc7-9052-c48f8f104221";
  const takeoffPath = `/dashboard/affaires/${projectId}/takeoff`;
  window.history.replaceState(null, "", takeoffPath);
  const store = createTakeoffToolViewStore();
  const router = { push: vi.fn(), replace: vi.fn((href: string) => window.history.replaceState(null, "", href)) };
  const controller = createTakeoffReviewController(projectId, router, store);
  const takeoffPlanRef = crypto.randomUUID();
  const sheet = vi.spyOn(controller, "planRef").mockReturnValue(takeoffPlanRef);
  const interaction = base({ selection: null, estimateTools: null, cctp: null, takeoffReview: controller });
  const context = { kind: "project", projectId, screen: { screen: "takeoff_review" } } as const;
  const { rerender } = render(<Panel interaction={interaction} pathname={takeoffPath} context={context} />);
  const actions = screen.getByRole("group", { name: "Actions de la page" });
  expect(within(actions).getByRole("button")).toHaveTextContent(/^Écarts du métré à vérifier$/);

  await user.click(within(actions).getByRole("button"));
  expect(router.replace).toHaveBeenCalledWith(`${takeoffPath}?posteGap=review`, { scroll: false });
  const card = screen.getByRole("article", { name: "Revue des écarts du métré" });
  expect(card).toHaveTextContent("Ouverture de la revue des écarts…");
  act(() => { store.publish("table", { query: "posteGap=review", page: { total: 3, lines: [] } }); });
  expect(within(actions).getByRole("button")).toHaveTextContent(/^3 écarts du métré à vérifier$/);
  expect(ask).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(storageKey) ?? "").not.toMatch(/écarts/);

  // A written question carries the item whose detail is shown: the page opens a preparation on that item only.
  const itemId = "2d394786-f391-4cc7-9052-c48f8f104222";
  window.history.replaceState(null, "", `${takeoffPath}?posteGap=review&poste=${itemId}`);
  act(() => { store.publish("detail", { query: `posteGap=review&poste=${itemId}`, line: { itemId } as never, planName: null,
    planIdentity: { itemId, planRequest: "r1", page: 1, documentKey: null }, decision: { shown: true }, queue: null, canDecide: true,
    confirming: false, offered: [], actions: { move: vi.fn(), prepare: vi.fn(() => false), evidence: vi.fn() } }); });
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Votre message à l’assistant" })).toBeEnabled());
  await user.type(screen.getByRole("textbox", { name: "Votre message à l’assistant" }), "Écarte-le, doublon.{Enter}");
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(ask.mock.calls[0]![1].body))).toMatchObject({ page: "takeoff", takeoffItemId: itemId, takeoffPlanRef });

  // By the time a gesture reaches the page, the sheet has disappeared. Only the sheet's own notice changes.
  sheet.mockRestore();
  const review = store.read().review;
  await act(async () => {
    const refusal = await controller.run({ type: "plan", repere: takeoffPlanRef, geste: "entourer", texte: "WC" });
    expect(refusal).toBeTruthy();
    expect(store.read().planNotice?.message).toBe(refusal);
  });
  expect(store.read().review).toBe(review);

  // Leaving the page drops the card; coming back shows none until the review is started again.
  rerender(<Panel interaction={base({ selection: null, estimateTools: null, cctp: null })} pathname="/dashboard/affaires" context={{ kind: "affaires" }} />);
  rerender(<Panel interaction={interaction} pathname={takeoffPath} context={context} />);
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
});

// TI-741: a written question from the templates page carries the editor it shows (the server lets the agent prepare
// items in that editor only); from any other page, none.
it("carries the templates editor the page shows in a written question, from the templates page only", async () => {
  const user = userEvent.setup();
  const templateId = "2d394786-f391-4cc7-9052-c48f8f104231";
  const templatesPath = "/dashboard/takeoff/gabarits";
  const editorId = "2d394786-f391-4cc7-9052-c48f8f104232";
  const editor = vi.fn(() => ({ templateId, editorId }));
  const message = () => screen.getByRole("textbox", { name: "Votre message à l’assistant" });
  const { rerender } = render(<Panel interaction={base({ selection: null, estimateTools: null, cctp: null, itemTemplateEditor: editor })}
    pathname={templatesPath} context={{ kind: "templates" }} />);
  await waitFor(() => expect(message()).toBeEnabled());
  await user.type(message(), "Ajoute un tube PER en eau froide.{Enter}");
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(ask.mock.calls[0]![1].body))).toMatchObject({ context: { kind: "templates" }, itemTemplateEditor: { templateId, editorId } });

  rerender(<Panel interaction={base({ selection: null, estimateTools: null, cctp: null, itemTemplateEditor: editor })}
    pathname="/dashboard/affaires" context={{ kind: "affaires" }} />);
  await waitFor(() => expect(message()).toBeEnabled());
  await user.type(message(), "Une autre question.{Enter}");
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String(ask.mock.calls[1]![1].body))).not.toHaveProperty("itemTemplateEditor");
});
