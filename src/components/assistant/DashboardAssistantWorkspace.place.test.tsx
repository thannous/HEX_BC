import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as React from "react";
import { expect, it, vi } from "vitest";

import { PageAloneProvider, usePageAloneHost } from "@/components/shell/page-alone";
import { useWorkspacePanels, Workspace, WorkspacePanel, WorkspaceToolbar } from "@/components/workspace";

import DashboardAssistantWorkspace from "./DashboardAssistantWorkspace";
import { useDashboardAssistant } from "./dock-context";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/affaires/fictive/takeoff",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/app/dashboard/_actions/assistant", () => ({
  loadAssistantAiOptions: vi.fn(async () => ({ ok: false, message: "Aucune source IA configurée." })),
}));

// A fictional tool screen: a plan canvas and its bottom toolbar.
function ToolScreen() {
  return <Workspace canvasLabel="Plan" canvas={<p>Plan fictif</p>}
    bottom={<WorkspaceToolbar label="Outils du plan"><button type="button">Ajuster</button></WorkspaceToolbar>} />;
}

// The shell's header, where the assistant puts its own toggle, and its status bar, where it puts its entry.
function Header() {
  return <div ref={useDashboardAssistant()?.setShellTarget} />;
}
function StatusBar() {
  return <footer ref={useDashboardAssistant()?.setStatusTarget} />;
}

function withAssistant() {
  return render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant">
    <Header /><ToolScreen /><StatusBar />
  </DashboardAssistantWorkspace>);
}

it("offers no assistant place nor entry when the screen has no assistant", () => {
  const { container } = render(<ToolScreen />);
  expect(container.querySelector("[data-workspace-assistant]")).toBeNull();
  expect(container.querySelector("[data-workspace-assistant-entry]")).toBeNull();
  expect(screen.queryByRole("button", { name: "Message à l’assistant" })).not.toBeInTheDocument();
});

it("opens the assistant from the status bar's entry, says it is open, and brings the focus back on folding", async () => {
  const user = userEvent.setup();
  const { container } = withAssistant();
  const entry = await screen.findByRole("button", { name: "Message à l’assistant" });
  expect(entry).toHaveAttribute("aria-expanded", "false");
  // One entry, in the status bar: none beside the toolbar out of « Plan seul ».
  expect(entry.closest("footer")).not.toBeNull();
  expect(container.querySelector("[data-workspace-assistant-entry]")).toBeNull();
  // The header's toggle stays beside it.
  expect(await screen.findByTestId("assistant-toggle")).toBeInTheDocument();

  await user.click(entry);
  expect(screen.getByRole("region", { name: "Assistant MergeOne" })).toBeVisible();
  expect(entry).toHaveAttribute("aria-expanded", "true");
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Votre message à l’assistant" })).toHaveFocus());

  await user.click(screen.getByRole("button", { name: "Réduire l’assistant" }));
  expect(screen.getByRole("region", { name: "Assistant MergeOne", hidden: true })).not.toBeVisible();
  expect(entry).toHaveAttribute("aria-expanded", "false");
  await waitFor(() => expect(entry).toHaveFocus());

  // Ctrl+J still opens it, and folding then goes back to the header's toggle.
  await user.keyboard("{Control>}j{/Control}");
  expect(entry).toHaveAttribute("aria-expanded", "true");
  await user.click(screen.getByRole("button", { name: "Réduire l’assistant" }));
  await waitFor(() => expect(screen.getByTestId("assistant-toggle")).toHaveFocus());
});

// The second review: folded in « Plan seul », the chatbox sent the focus to the header's toggle, which the shell had
// taken off the screen, so it fell to the page.
it("moves the entry beside the toolbar in « Plan seul », brings the focus back to it there, and back to the bar after", async () => {
  // The shell, reduced to what steps aside in « Plan seul »: its header, which holds the assistant's toggle, and its
  // status bar, which holds the entry.
  function Shell({ children }: Readonly<{ children: React.ReactNode }>) {
    const host = usePageAloneHost();
    return <>
      <header hidden={host.alone}><Header /></header>
      <main><PageAloneProvider value={host.channel}>{children}</PageAloneProvider></main>
      <div hidden={host.alone}><StatusBar /></div>
    </>;
  }
  const user = userEvent.setup();
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Shell><ToolScreen /></Shell></DashboardAssistantWorkspace>);
  expect((await screen.findByRole("button", { name: "Message à l’assistant" })).closest("footer")).not.toBeNull();
  await user.click(screen.getByRole("button", { name: "Plan seul" }));
  expect(screen.getByTestId("assistant-toggle")).not.toBeVisible();
  // One entry still, now beside the toolbar.
  const entry = screen.getByRole("button", { name: "Message à l’assistant" });
  expect(entry.closest("[data-workspace-assistant-entry]")).not.toBeNull();

  await user.keyboard("{Control>}j{/Control}");
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Votre message à l’assistant" })).toHaveFocus());
  await user.click(screen.getByRole("button", { name: "Réduire l’assistant" }));
  await waitFor(() => expect(entry).toHaveFocus());

  // « Plan seul » ends from the entry (M): the entry goes back to the status bar, the focus with it.
  await user.keyboard("m");
  await waitFor(() => expect(screen.getByRole("button", { name: "Message à l’assistant" })).toHaveFocus());
  expect(screen.getByRole("button", { name: "Message à l’assistant" }).closest("footer")).not.toBeNull();
});

it("floats over the place the frame shows, and becomes the page's bar again once the screen leaves", async () => {
  const user = userEvent.setup();
  const view = render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><ToolScreen /><StatusBar /></DashboardAssistantWorkspace>);
  await user.click(await screen.findByRole("button", { name: "Message à l’assistant" }));
  const chatbox = screen.getByRole("region", { name: "Assistant MergeOne" });
  const docked = () => chatbox.closest("[data-docked]") !== null;
  // jsdom lays out nothing: the place has no size, so the chatbox stays the page's bar.
  expect(docked()).toBe(false);

  // The frame lays its place out over the canvas: the chatbox floats there, its message field at hand.
  const place = screen.getByRole("region", { name: "Plan" }).parentElement!.querySelector<HTMLElement>("[data-workspace-assistant]")!;
  place.getBoundingClientRect = () => DOMRect.fromRect({ x: 320, y: 80, width: 720, height: 560 });
  act(() => window.dispatchEvent(new Event("resize")));
  await waitFor(() => expect(docked()).toBe(true));
  expect(await screen.findByRole("textbox", { name: "Votre message à l’assistant" })).toBeVisible();

  // A client navigation to a page without a frame: the place goes, and the chatbox with it.
  view.rerender(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><p>Liste des affaires</p><StatusBar /></DashboardAssistantWorkspace>);
  await waitFor(() => expect(docked()).toBe(false));
  expect(screen.getByRole("region", { name: "Assistant MergeOne" })).toBeVisible();
});

it("under 64rem, takes the place of the frame's folded sheets while open, and gives it back once folded", async () => {
  const user = userEvent.setup();
  // A phone: the window and the frame narrower than 64rem.
  vi.stubGlobal("matchMedia", (media: string) => ({ matches: media.includes("< 64rem"), media, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 390, 744));
  function Screen() {
    const panels = useWorkspacePanels(["poste"], { poste: false });
    return <Workspace canvasLabel="Plan" canvas={<p>Plan fictif</p>}
      start={<WorkspacePanel title="Postes">liste</WorkspacePanel>}
      end={<WorkspacePanel title="Poste" control={panels.control("poste")}>détail</WorkspacePanel>}
      bottom={<WorkspaceToolbar label="Outils du plan">
        <button type="button" onClick={() => panels.set("poste", true)}>Voir le poste</button>
      </WorkspaceToolbar>} />;
  }
  try {
    render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><Screen /></DashboardAssistantWorkspace>);
    expect(screen.getByRole("button", { name: "Postes" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Poste" })).toBeVisible();

    const toggle = screen.getByTestId("assistant-toggle");
    await user.click(toggle);
    await screen.findByRole("textbox", { name: "Votre message à l’assistant" });
    // Open, the assistant is the sheet in use: the folded sheets' headings are not offered.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Postes" })).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Poste" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Réduire l’assistant" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Postes" })).toBeVisible());
    expect(screen.getByRole("button", { name: "Poste" })).toBeVisible();
    await waitFor(() => expect(toggle).toHaveFocus());

    // A sheet opened from another control folds the assistant, and the headings come back.
    await user.click(toggle);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Postes" })).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Voir le poste" }));
    await waitFor(() => expect(screen.getByRole("region", { name: "Assistant MergeOne", hidden: true })).not.toBeVisible());
    expect(screen.getByRole("button", { name: "Poste" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Postes" })).toBeVisible();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
