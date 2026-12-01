import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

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
    <div ref={dock?.setHeaderTarget} />
    {/* The page's own way into the analysis (lot 4b). */}
    <button type="button" onClick={() => dock?.openWorkbook()}>Écarter des lignes avec l’IA</button>
    {loaded ? <RowExclusions rows={rows} originalRows={rows} inspection={inspection} disabled={false} onApply={vi.fn()} /> : null}
  </>;
}

it("offers the analysis of a freshly loaded workbook as a tab, and no longer in the settings menu", async () => {
  const user = userEvent.setup();
  const workspace = (loaded: boolean) => <DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant">
    <WorkbookPage loaded={loaded} />
  </DashboardAssistantWorkspace>;
  const { rerender } = render(workspace(false));
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  const tabs = screen.getByRole("tablist", { name: "Contexte de l’assistant" });
  expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Import du classeur", "Aide"]);
  await user.click(await screen.findByRole("button", { name: "Réglages IA" }));
  expect(within(screen.getByRole("dialog", { name: "Réglages IA" })).queryByRole("button", { name: /classeur|Aide générale/i })).not.toBeInTheDocument();
  await user.keyboard("{Escape}");

  rerender(workspace(true));
  await user.click(await screen.findByRole("tab", { name: "Classeur", selected: false }));

  expect(screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "Classeur" })).toHaveAttribute("aria-selected", "true");
  await user.click(screen.getByRole("button", { name: "Conversation" }));
  expect(screen.getByRole("textbox", { name: "Votre message à l’assistant" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "Import du classeur" })).toHaveAttribute("aria-selected", "true");
});

it("opens with Ctrl+J into the composer, folds back to its button, and leaves a modal dialog alone", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><WorkbookPage loaded={false} /></DashboardAssistantWorkspace>);
  const chatbox = screen.getByRole("region", { name: "Assistant MergeOne", hidden: true });
  expect(chatbox).not.toBeVisible();

  await user.keyboard("{Control>}j{/Control}");
  const composer = await screen.findByRole("textbox", { name: "Votre message à l’assistant" });
  expect(chatbox).toBeVisible();
  await waitFor(() => expect(composer).toHaveFocus());

  await user.keyboard("{Control>}j{/Control}");
  expect(chatbox).not.toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Assistant MergeOne" })).toHaveFocus());

  // The quick search opens it through the same function.
  act(() => getAssistantOpener()?.());
  expect(chatbox).toBeVisible();
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Votre message à l’assistant" })).toHaveFocus());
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
  // Base UI keeps the closed popup in the page, hidden.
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

it("opens the analysis of the workbook from the page's own button, the assistant closed (lot 4b)", async () => {
  const user = userEvent.setup();
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><WorkbookPage loaded /></DashboardAssistantWorkspace>);
  expect(screen.queryByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" })).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Écarter des lignes avec l’IA" }));

  expect(await screen.findByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Conversation" })).toBeVisible();
});
