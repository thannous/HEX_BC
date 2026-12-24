import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { AssistantDockContext, type WorkbookStatus } from "@/components/assistant/dock-context";
import { formatAiCeiling, AI_REQUEST_CEILINGS_NANO_USD } from "@/lib/ai/request-ceilings";
import { inspectCostingWorkbookColumns } from "@/lib/catalogue/costing-workbook";

import { WorkbookAssistantProvider, type WorkbookAssistant } from "./assistant";
import { RowExclusions } from "./RowExclusions";

it("clears the selected proposal when the assistant prepares a different criterion", async () => {
  const user = userEvent.setup();
  const rows = [
    ["ID", "Type_ligne", "Caractéristique", "Matériau", "Unité", "PR. FO", "Fiabilité (/10)"],
    ["TUBE-20", "Art", "Tube", "Inox", "m", 10, 0],
  ];
  const setWorkbookStatus = vi.fn<(status: WorkbookStatus | null) => void>();
  const workbookControls = document.createElement("div");
  render(<AssistantDockContext.Provider value={{
    register: vi.fn(), setShellTarget: vi.fn(), setStatusTarget: vi.fn(), setWorkspacePlace: vi.fn(), setWorkspaceEntry: vi.fn(), setWorkbookStatus, workbookControls, workbookActive: true, openWorkbook: vi.fn(),
  }}>
    <div ref={(node) => { if (node) node.appendChild(workbookControls); }} />
    <RowExclusions rows={rows} originalRows={rows} inspection={inspectCostingWorkbookColumns(rows)} disabled={false} onApply={vi.fn()} />
  </AssistantDockContext.Provider>);

  const criterion = screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" });
  await user.type(criterion, "Fiabilité à zéro");
  await user.click(screen.getByRole("button", { name: "Analyser 1 ligne" }));
  const selection = within(await screen.findByRole("dialog", { name: "Lignes dont la fiabilité Excel est à zéro" }));
  await user.click(selection.getByRole("checkbox"));
  expect(selection.getByRole("button", { name: "Écarter 1 ligne de l’import" })).toBeEnabled();
  await user.click(selection.getByRole("button", { name: "Fermer les résultats" }));

  const prepared = "Écarte les lignes en acier galvanisé";
  const status = setWorkbookStatus.mock.lastCall?.[0];
  expect(status?.result).toBe(true);
  act(() => status?.prepare(prepared));

  expect(criterion).toHaveValue(prepared);
  expect(screen.queryByRole("button", { name: "Consulter les résultats de l’analyse IA" })).not.toBeInTheDocument();
  expect(setWorkbookStatus).toHaveBeenLastCalledWith(expect.objectContaining({ result: false }));
});

it("analyses the whole tab by default and says so in visible words, with the way to narrow it (lot 4a)", async () => {
  const user = userEvent.setup();
  const rows = [
    ["ID", "Type_ligne", "Caractéristique", "Matériau", "Unité", "PR. FO", "Fiabilité (/10)"],
    ...Array.from({ length: 120 }, (_, index) => [`TUBE-${index + 1}`, "Art", "Tube", "Inox", "m", 10, index % 2]),
  ];
  render(<RowExclusions rows={rows} originalRows={rows} inspection={inspectCostingWorkbookColumns(rows)} disabled={false} onApply={vi.fn()} />);

  // The scope is text next to the field, not a choice hidden behind a small select: 120 rows, 3 requests.
  const scope = screen.getByRole("combobox", { name: /^Analyse :/ });
  expect(scope).toHaveDisplayValue("tout l’onglet (120 lignes)");
  expect(screen.getByText("Jusqu’à 3 demandes successives.")).toBeVisible();

  await user.type(screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" }), "Fiabilité à zéro");
  expect(screen.getByRole("button", { name: "Analyser 120 lignes" })).toBeEnabled();

  await user.selectOptions(scope, "lignes 2 à 51 seulement");
  expect(screen.getByRole("button", { name: "Analyser 50 lignes" })).toBeEnabled();

  await user.selectOptions(scope, "tout l’onglet (120 lignes)");
  await user.click(screen.getByRole("button", { name: "Analyser 120 lignes" }));
  const result = within(await screen.findByRole("dialog", { name: "Lignes dont la fiabilité Excel est à zéro" }));
  expect(result.getByText("60 lignes proposées sur 120 lignes analysées")).toBeVisible();
  expect(result.getByRole("list", { name: "Lignes proposées à écarter" })).toBeVisible();
});

it("says the scope in words when the tab fits in one request (lot 4a)", () => {
  const rows = [
    ["ID", "Type_ligne", "Caractéristique", "Matériau", "Unité", "PR. FO"],
    ["TUBE-20", "Art", "Tube", "Inox", "m", 10],
  ];
  render(<RowExclusions rows={rows} originalRows={rows} inspection={inspectCostingWorkbookColumns(rows)} disabled={false} onApply={vi.fn()} />);
  expect(screen.getByText("Analyse : tout l’onglet (1 ligne)")).toBeVisible();
  expect(screen.queryByRole("combobox", { name: /^Analyse :/ })).not.toBeInTheDocument();
});

const HEADER = ["ID", "Type_ligne", "Caractéristique", "Matériau", "Unité", "PR. FO"];
const sheet = (count: number) => [HEADER, ...Array.from({ length: count }, (_, index) => [`TUBE-${index + 1}`, "Art", "Tube", "Inox", "m", 10])];
const UNAVAILABLE = { available: false, message: "Indisponible.", models: [], preferences: null };
function assistant(provider: "chatgpt_plan" | "personal_api_key"): WorkbookAssistant {
  return {
    sources: { defaultProvider: provider, providers: {
      chatgpt_plan: UNAVAILABLE, personal_api_key: UNAVAILABLE, decisions: { available: false, message: "" }, [provider]: {
        available: true, message: "", models: [{ id: "m", name: "Modèle fictif", reasoningEfforts: ["low"], defaultReasoningEffort: "low" }],
        preferences: { model: "m", reasoningEffort: "low" },
      },
    } } as unknown as WorkbookAssistant["sources"],
    provider, requestOptions: { provider, model: "m" }, settingsLocked: false,
    lockSettings: () => () => undefined, chooseSettings: vi.fn(), loadProviders: vi.fn(),
  };
}
const requests: Array<{ lines: unknown[] }> = [];
function stubSuggestions(answer: () => Promise<Response> | null = () => null) {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>((_input, init) => {
    const body = JSON.parse(String(init?.body)) as { lines: Array<{ row: number }> };
    requests.push(body);
    return answer() ?? Promise.resolve(new Response(JSON.stringify({ ok: true, data: {
      task: "row_exclusions", provider: "chatgpt_plan", model: "m", status: "available", message: "", analysed: body.lines.length, items: [],
    } }), { status: 200, headers: { "content-type": "application/json" } }));
  }));
}
function renderAnalysis(rows: unknown[][], provider: "chatgpt_plan" | "personal_api_key" = "chatgpt_plan") {
  const element = (current: unknown[][], visible = true) => (
    <WorkbookAssistantProvider value={assistant(provider)}>
      <RowExclusions rows={current as never} originalRows={current as never} inspection={inspectCostingWorkbookColumns(current as never)}
        disabled={false} visible={visible} onApply={vi.fn()} />
    </WorkbookAssistantProvider>
  );
  const view = render(element(rows));
  return {
    rerender: (next: unknown[][]) => view.rerender(element(next)),
    show: (visible: boolean) => view.rerender(element(rows, visible)),
  };
}

afterEach(() => {
  requests.length = 0;
  vi.unstubAllGlobals();
});

it("asks before a whole-tab analysis of more than ten requests, and lets the office narrow it (lot 4a)", async () => {
  const user = userEvent.setup();
  stubSuggestions();
  renderAnalysis(sheet(600), "personal_api_key");
  const ceiling = formatAiCeiling(AI_REQUEST_CEILINGS_NANO_USD.shortQuestion, 12);
  // What the scope will use is said in plain text next to the send button, before anything is sent.
  expect(screen.getByText(`Jusqu’à 12 demandes et ${ceiling} au total.`)).toBeVisible();

  await user.type(screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" }), "Les tubes{Enter}");
  const confirm = within(await screen.findByRole("alertdialog", { name: "Analyser tout l’onglet ?" }));
  expect(confirm.getByText(`600 lignes, en 12 demandes successives, ${ceiling} au plus.`)).toBeVisible();
  expect(requests).toEqual([]);

  await user.click(confirm.getByRole("button", { name: "Réduire l’analyse" }));
  const scope = screen.getByRole("combobox", { name: /^Analyse :/ });
  await waitFor(() => expect(scope).toHaveFocus());
  expect(requests).toEqual([]);

  await user.selectOptions(scope, "lignes 2 à 51 seulement");
  await user.click(screen.getByRole("button", { name: "Analyser 50 lignes" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

it("launches the whole-tab analysis once confirmed, and sends ten requests or fewer at once (lot 4a)", async () => {
  const user = userEvent.setup();
  stubSuggestions();
  const { rerender } = renderAnalysis(sheet(500));
  expect(screen.getByText("Jusqu’à 10 demandes successives.")).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" }), "Les tubes{Enter}");
  await waitFor(() => expect(requests).toHaveLength(10));
  // The field takes no input until the last request is answered.
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" })).toBeEnabled());
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

  requests.length = 0;
  rerender(sheet(501));
  await user.type(screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" }), " encore{Enter}");
  const confirm = within(await screen.findByRole("alertdialog", { name: "Analyser tout l’onglet ?" }));
  expect(confirm.getByText("501 lignes, en 11 demandes successives.")).toBeVisible();
  await user.click(confirm.getByRole("button", { name: "Lancer l’analyse" }));
  await waitFor(() => expect(requests).toHaveLength(11));
});

it("says that a change of the workbook interrupted the analysis (lot 4a)", async () => {
  const user = userEvent.setup();
  stubSuggestions(() => new Promise<Response>(() => undefined));
  const { rerender } = renderAnalysis(sheet(3));
  await user.type(screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" }), "Les tubes{Enter}");
  await waitFor(() => expect(requests).toHaveLength(1));

  rerender(sheet(4));

  expect(await screen.findByText("L’analyse a été interrompue parce que le classeur a changé. Relancez-la.")).toBeVisible();
});

it("does not ask again about a long analysis when the page comes back (lot 4b, 8.2)", async () => {
  const user = userEvent.setup();
  stubSuggestions();
  const { show } = renderAnalysis(sheet(600));
  await user.type(screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" }), "Les tubes{Enter}");
  expect(await screen.findByRole("alertdialog", { name: "Analyser tout l’onglet ?" })).toBeVisible();

  show(false);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  show(true);
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(requests).toEqual([]);
});

it("gives the focus to the result once the long analysis is launched, and to the field when it ends (lot 4b, 8.3)", async () => {
  const user = userEvent.setup();
  const answer = Promise.withResolvers<Response>();
  let calls = 0;
  // The first request waits; the others answer at once.
  stubSuggestions(() => (calls++ === 0 ? answer.promise : null));
  renderAnalysis(sheet(600));
  const criterion = screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" });
  await user.type(criterion, "Les tubes{Enter}");
  const confirm = within(await screen.findByRole("alertdialog", { name: "Analyser tout l’onglet ?" }));
  await user.click(confirm.getByRole("button", { name: "Lancer l’analyse" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /^Analyse IA en cours/ })).toHaveFocus());
  expect(document.body).not.toHaveFocus();

  answer.resolve(new Response(JSON.stringify({ ok: true, data: {
    task: "row_exclusions", provider: "chatgpt_plan", model: "m", status: "available", message: "", analysed: 50, items: [],
  } }), { status: 200, headers: { "content-type": "application/json" } }));
  await waitFor(() => expect(requests).toHaveLength(12));
  await waitFor(() => expect(screen.getByRole("button", { name: "Consulter les résultats de l’analyse IA" })).toHaveFocus());
});
