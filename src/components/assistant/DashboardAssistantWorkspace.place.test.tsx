import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { Workspace, WorkspaceToolbar } from "@/components/workspace";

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

// The shell's header, where the assistant puts its own toggle.
function Header() {
  return <div ref={useDashboardAssistant()?.setHeaderTarget} />;
}

function withAssistant() {
  return render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><ToolScreen /></DashboardAssistantWorkspace>);
}

it("offers no assistant place nor entry when the screen has no assistant", () => {
  const { container } = render(<ToolScreen />);
  expect(container.querySelector("[data-workspace-assistant]")).toBeNull();
  expect(container.querySelector("[data-workspace-assistant-entry]")).toBeNull();
  expect(screen.queryByRole("button", { name: "Message à l’assistant" })).not.toBeInTheDocument();
});

it("opens the assistant from the entry beside the toolbar, says it is open, and brings the focus back on folding", async () => {
  const user = userEvent.setup();
  withAssistant();
  const entry = await screen.findByRole("button", { name: "Message à l’assistant" });
  expect(entry).toHaveAttribute("aria-expanded", "false");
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

it("floats over the place the frame shows, and becomes the page's bar again once the screen leaves", async () => {
  const user = userEvent.setup();
  const view = render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><ToolScreen /></DashboardAssistantWorkspace>);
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
  view.rerender(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><p>Liste des affaires</p></DashboardAssistantWorkspace>);
  await waitFor(() => expect(docked()).toBe(false));
  expect(screen.getByRole("region", { name: "Assistant MergeOne" })).toBeVisible();
});
