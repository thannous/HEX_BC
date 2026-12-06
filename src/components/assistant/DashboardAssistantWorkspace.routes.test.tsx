import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { Workspace, WorkspaceToolbar } from "@/components/workspace";

import DashboardAssistantWorkspace from "./DashboardAssistantWorkspace";
import { useDashboardAssistant } from "./dock-context";

let pathname = "/dashboard/admin/takeoff/lab/stats";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/app/dashboard/_actions/assistant", () => ({
  loadAssistantAiOptions: vi.fn(async () => ({ ok: false, message: "Aucune source IA configurée." })),
}));

// The shell's header, where the assistant puts its own button.
function Header() {
  return <div ref={useDashboardAssistant()?.setHeaderTarget} />;
}

/** How a tool frame folds the assistant when one of its sheets opens (Workspace, under 64rem). */
const frame: { fold?: () => void } = {};
function FrameFold() {
  const fold = useDashboardAssistant()?.fold;
  useEffect(() => { frame.fold = fold; }, [fold]);
  return null;
}

function ToolScreen() {
  return <Workspace canvasLabel="Plan" canvas={<p>Plan fictif</p>}
    bottom={<WorkspaceToolbar label="Outils du plan"><button type="button">Ajuster</button></WorkspaceToolbar>} />;
}

afterEach(() => {
  pathname = "/dashboard/admin/takeoff/lab/stats";
  frame.fold = undefined;
  document.documentElement.style.removeProperty("--assistant-room");
});

it("offers no pill and keeps no room on a tool route without a frame: the header's button opens the assistant", async () => {
  const user = userEvent.setup();
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><p>Statistiques fictives</p></DashboardAssistantWorkspace>);
  expect(screen.queryByRole("button", { name: "Demander à l’assistant" })).not.toBeInTheDocument();
  expect(document.querySelector("[data-assistant-floating]")).toBeNull();
  expect(document.documentElement.style.getPropertyValue("--assistant-room")).toBe("");

  await user.click(screen.getByTestId("assistant-toggle"));
  expect(screen.getByRole("region", { name: "Assistant MergeOne" })).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.getByTestId("assistant-toggle")).toHaveFocus());
});

it("keeps room for the pill on a page, and none once the window is narrower than 64rem with the assistant folded", () => {
  pathname = "/dashboard/products";
  const { unmount } = render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /></DashboardAssistantWorkspace>);
  expect(screen.getByRole("button", { name: "Demander à l’assistant" })).toBeInTheDocument();
  // jsdom lays out nothing: folded, nothing is covered, so no room is kept beyond what the pill measures.
  expect(document.documentElement.style.getPropertyValue("--assistant-room")).toBe("0px");
  unmount();
  expect(document.documentElement.style.getPropertyValue("--assistant-room")).toBe("");
});

it("sends the focus where an ordinary fold sends it when the tool frame folds the assistant from its field", async () => {
  const user = userEvent.setup();
  pathname = "/dashboard/affaires/fictive/takeoff";
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><FrameFold /><ToolScreen /></DashboardAssistantWorkspace>);
  await user.click(screen.getByRole("button", { name: "Message à l’assistant" }));
  const field = await screen.findByRole("textbox", { name: "Votre message à l’assistant" });
  await waitFor(() => expect(field).toHaveFocus());

  act(() => frame.fold?.());
  expect(screen.getByRole("region", { name: "Assistant MergeOne", hidden: true })).not.toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Message à l’assistant" })).toHaveFocus());
});

it("leaves the focus the member gave elsewhere when the frame folds the assistant", async () => {
  const user = userEvent.setup();
  pathname = "/dashboard/affaires/fictive/takeoff";
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><FrameFold /><ToolScreen /></DashboardAssistantWorkspace>);
  await user.click(screen.getByRole("button", { name: "Message à l’assistant" }));
  const adjust = screen.getByRole("button", { name: "Ajuster" });
  act(() => adjust.focus());
  act(() => frame.fold?.());
  await new Promise((done) => requestAnimationFrame(done));
  expect(adjust).toHaveFocus();
});
