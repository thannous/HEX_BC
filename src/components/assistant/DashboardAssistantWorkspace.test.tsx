import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { loadAssistantAiOptions } from "@/app/dashboard/_actions/assistant";
import { RowExclusions } from "@/components/products/costing-workbook/RowExclusions";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { getAssistantOpener } from "@/lib/assistant/assistant-opener";
import { inspectCostingWorkbookColumns } from "@/lib/catalogue/costing-workbook";

import DashboardAssistantWorkspace from "./DashboardAssistantWorkspace";
import { useDashboardAssistant } from "./dock-context";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/products/import-workbook",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/app/dashboard/_actions/assistant", () => ({
  loadAssistantAiOptions: vi.fn(async () => ({ ok: false, message: "Aucune source IA configurée." })),
}));

const rows = [
  ["ID", "Type_ligne", "Caractéristique", "Matériau", "Unité", "PR. FO"],
  ["TUBE-20", "Art", "Tube", "Inox", "m", 10],
];
const inspection = inspectCostingWorkbookColumns(rows);

function WorkbookPage({ loaded }: { loaded: boolean }) {
  const dock = useDashboardAssistant();
  return <>
    <div ref={dock?.setShellTarget} />
    {/* The shell's status bar, where the folded assistant's entry stands. */}
    <footer ref={dock?.setStatusTarget} />
    {/* The page's own way into the analysis (lot 4b). */}
    <button type="button" onClick={() => dock?.openWorkbook()}>Écarter des lignes avec l&apos;IA</button>
    {loaded ? <RowExclusions rows={rows} originalRows={rows} inspection={inspection} disabled={false} onApply={vi.fn()} /> : null}
  </>;
}

it("shows one conversation without tabs, the page as its label, and the workbook's controls when the page asks for them", async () => {
  const user = userEvent.setup();
  const workspace = (loaded: boolean) => <DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant">
    <WorkbookPage loaded={loaded} />
  </DashboardAssistantWorkspace>;
  const { rerender } = render(workspace(false));
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  const chatbox = screen.getByRole("region", { name: "Assistant MergeOne" });
  expect(within(chatbox).queryByRole("tablist")).not.toBeInTheDocument();
  // The header: the conversation's title, a new conversation and the fold; no affaire, so no list of its conversations.
  expect(await within(chatbox).findByRole("heading", { name: "Nouvelle conversation" })).toBeVisible();
  expect(within(chatbox).queryByRole("button", { name: "Conversations de l'affaire" })).not.toBeInTheDocument();
  expect(within(chatbox).getByTestId("assistant-context-chip")).toHaveTextContent("Import du classeur");
  await user.click(await screen.findByRole("button", { name: "Réglages IA" }));
  expect(within(screen.getByRole("dialog", { name: "Réglages IA" })).queryByRole("button", { name: /classeur|Aide générale/i })).not.toBeInTheDocument();
  // Escape closes « Réglages IA » only: the assistant stays open.
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Réglages IA" })).not.toBeInTheDocument());
  expect(chatbox).toBeVisible();

  rerender(workspace(true));
  await user.click(screen.getByRole("button", { name: "Écarter des lignes avec l'IA" }));
  expect(screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l'import ?" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Votre message à l'assistant", hidden: true })).not.toBeVisible();
  await user.click(screen.getByRole("button", { name: "Conversation" }));
  expect(screen.getByRole("textbox", { name: "Votre message à l'assistant" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l'import ?", hidden: true })).not.toBeVisible();
});

it("opens with Ctrl+J into the composer, folds back to its button, and leaves a modal dialog alone", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><WorkbookPage loaded={false} /></DashboardAssistantWorkspace>);
  const chatbox = screen.getByRole("region", { name: "Assistant MergeOne", hidden: true });
  expect(chatbox).not.toBeVisible();

  await user.keyboard("{Control>}j{/Control}");
  const composer = await screen.findByRole("textbox", { name: "Votre message à l'assistant" });
  expect(chatbox).toBeVisible();
  await waitFor(() => expect(composer).toHaveFocus());

  await user.keyboard("{Control>}j{/Control}");
  expect(chatbox).not.toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Assistant MergeOne" })).toHaveFocus());

  // The quick search opens it through the same function.
  act(() => getAssistantOpener()?.());
  expect(chatbox).toBeVisible();
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Votre message à l'assistant" })).toHaveFocus());
  await user.keyboard("{Meta>}j{/Meta}");
  expect(chatbox).not.toBeVisible();

  rerender(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant">
    <WorkbookPage loaded={false} />
    <Dialog open><DialogContent><DialogTitle>Fenêtre de test</DialogTitle></DialogContent></Dialog>
  </DashboardAssistantWorkspace>);
  await screen.findByRole("dialog", { name: "Fenêtre de test" });
  await user.keyboard("{Control>}j{/Control}");
  expect(chatbox).not.toBeVisible();
});

it("answers Ctrl+J beside a dialog kept mounted while it is closed, and leaves it alone once it opens", async () => {
  const user = userEvent.setup();
  const page = (open: boolean) => (
    <DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant">
      <WorkbookPage loaded={false} />
      <Dialog open={open}><DialogContent keepMounted><DialogTitle>Original de la demande</DialogTitle></DialogContent></Dialog>
    </DashboardAssistantWorkspace>
  );
  const { rerender } = render(page(false));
  const chatbox = screen.getByRole("region", { name: "Assistant MergeOne", hidden: true });
  // The closed popup stays in the page, hidden.
  expect(document.querySelector("[data-slot='dialog-content']")).toHaveAttribute("hidden");

  await user.keyboard("{Control>}j{/Control}");
  expect(chatbox).toBeVisible();
  await user.keyboard("{Control>}j{/Control}");
  expect(chatbox).not.toBeVisible();

  rerender(page(true));
  await screen.findByRole("dialog", { name: "Original de la demande" });
  await user.keyboard("{Control>}j{/Control}");
  expect(chatbox).not.toBeVisible();
});

it("answers Ctrl+J beside an open sheet that leaves the page usable, and leaves a modal sheet alone", async () => {
  const user = userEvent.setup();
  const page = (modal: boolean) => (
    <DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant">
      <WorkbookPage loaded={false} />
      <Sheet open modal={modal}><SheetContent><SheetTitle>Revue du CCTP</SheetTitle></SheetContent></Sheet>
    </DashboardAssistantWorkspace>
  );
  const { rerender, unmount } = render(page(false));
  await screen.findByRole("dialog", { name: "Revue du CCTP" });
  const chatbox = () => screen.getByRole("region", { name: "Assistant MergeOne", hidden: true });

  await user.keyboard("{Control>}j{/Control}");
  expect(chatbox()).toBeVisible();
  await user.keyboard("{Control>}j{/Control}");
  expect(chatbox()).not.toBeVisible();

  rerender(page(true));
  await user.keyboard("{Control>}j{/Control}");
  expect(chatbox()).not.toBeVisible();
  unmount();
});

it("stands folded as the status bar's entry on a page without a tool frame, and says on it, in words, that an answer waits", async () => {
  const user = userEvent.setup();
  const preferences = { model: "fixture-model", reasoningEffort: null };
  vi.mocked(loadAssistantAiOptions).mockResolvedValue({ ok: true, data: { defaultSource: "personal_api_key", keyConnectionId: "fixture-key",
    sources: { personal_api_key: { available: true, message: "", preferences,
      models: [{ id: preferences.model, name: "Fixture", reasoningEfforts: [], defaultReasoningEffort: null }] } } } });
  let answer: (response: Response) => void = () => {};
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => { answer = done; })));
  // A member of its own: the AI options the other tests read stay theirs.
  render(<DashboardAssistantWorkspace userId="fixture-member" tenantId="fixture-tenant"><WorkbookPage loaded={false} /></DashboardAssistantWorkspace>);
  const entry = screen.getByRole("button", { name: "Message à l'assistant" });
  expect(entry).toHaveAttribute("aria-expanded", "false");

  await user.click(entry);
  const chatbox = screen.getByRole("region", { name: "Assistant MergeOne" });
  expect(chatbox).toBeVisible();
  // Unlike the pill it replaces, the entry stays, and says the assistant is open.
  expect(entry).toHaveAttribute("aria-expanded", "true");
  const field = within(chatbox).getByRole("textbox", { name: "Votre message à l'assistant" });
  await user.type(field, "Quels articles sont en double ?");
  await waitFor(() => expect(within(chatbox).getByRole("button", { name: "Envoyer" })).toBeEnabled());
  await user.type(field, "{Enter}");
  expect(await within(chatbox).findByText("L'assistant répond…")).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(entry).toHaveFocus());

  // The answer ends while the assistant is folded: its entry and the header's button say so, until it opens.
  await act(async () => answer(new Response(`data: ${JSON.stringify({ type: "done", error: null, message: {
    id: "r1", role: "assistant", status: "complete", content: "Deux articles.", activity: [], errorCode: null, createdAt: "2026-12-01T10:00:00.000Z",
  } })}\n\n`)));
  await waitFor(() => expect(entry).toHaveAccessibleDescription("Une réponse attend"));
  expect(screen.getByTestId("assistant-toggle")).toHaveAccessibleDescription("Une réponse attend");
  await user.click(entry);
  expect(within(within(chatbox).getByRole("log", { name: "Conversation" })).getByText("Deux articles.")).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(entry).toHaveFocus());
  expect(entry).not.toHaveAccessibleDescription();
  vi.unstubAllGlobals();
});

it("opens the analysis of the workbook from the page's own button, the assistant closed (lot 4b)", async () => {
  const user = userEvent.setup();
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><WorkbookPage loaded /></DashboardAssistantWorkspace>);
  expect(screen.queryByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l'import ?" })).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Écarter des lignes avec l'IA" }));

  expect(await screen.findByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l'import ?" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Conversation" })).toBeVisible();
});
