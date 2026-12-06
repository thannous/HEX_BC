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
});

// jsdom lays nothing out: the room a page keeps for the assistant is measured in the browser (TesterArmy), not here.
it("offers no pill on a tool route without a frame: the header's button opens the assistant", async () => {
  const user = userEvent.setup();
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><p>Statistiques fictives</p></DashboardAssistantWorkspace>);
  expect(screen.queryByRole("button", { name: "Demander à l’assistant" })).not.toBeInTheDocument();

  await user.click(screen.getByTestId("assistant-toggle"));
  expect(screen.getByRole("region", { name: "Assistant MergeOne" })).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.getByTestId("assistant-toggle")).toHaveFocus());
});

it("offers the pill on a page, and the pill opens the assistant", async () => {
  const user = userEvent.setup();
  pathname = "/dashboard/products";
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /></DashboardAssistantWorkspace>);
  await user.click(screen.getByRole("button", { name: "Demander à l’assistant" }));
  expect(screen.getByRole("region", { name: "Assistant MergeOne" })).toBeVisible();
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
