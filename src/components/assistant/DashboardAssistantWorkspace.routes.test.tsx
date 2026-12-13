import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { Workspace, WorkspaceToolbar } from "@/components/workspace";

import DashboardAssistantWorkspace from "./DashboardAssistantWorkspace";
import { useDashboardAssistant, usePageRegistration, type RegisteredPipePage } from "./dock-context";

let pathname = "/dashboard/admin/takeoff/lab/stats";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/app/dashboard/_actions/assistant", () => ({
  loadAssistantAiOptions: vi.fn(async () => ({ ok: false, message: "Aucune source IA configurée." })),
}));

// The shell's header, where the assistant puts its own button, and its status bar, where it puts its entry.
function Header() {
  const assistant = useDashboardAssistant();
  return <><div ref={assistant?.setShellTarget} /><footer ref={assistant?.setStatusTarget} /></>;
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

it("hides the old plan and keeps the new plan's tools when the old page unmounts late", () => {
  const first = { pathname: "/dashboard/affaires/a/takeoff", sheet: "Plan A", reading: null, run: vi.fn() };
  const second = { ...first, pathname: "/dashboard/affaires/b/takeoff", sheet: "Plan B" };
  const { result, rerender } = renderHook(path => usePageRegistration<RegisteredPipePage>(path), { initialProps: first.pathname });
  const register = result.current[1];
  let releaseFirst: () => void;
  let releaseSecond: () => void;
  act(() => { releaseFirst = register(first); });
  expect(result.current[0]).toBe(first);
  rerender(second.pathname);
  expect(result.current[0]).toBeNull();
  expect(result.current[1]).toBe(register);
  act(() => { releaseSecond = register(second); });
  act(() => releaseFirst());
  expect(result.current[0]).toBe(second);
  act(() => releaseSecond());
  expect(result.current[0]).toBeNull();
});

const toggleShortcut = () => fireEvent.keyDown(document, { key: "j", ctrlKey: true });

async function nextFrame() {
  await act(async () => { await new Promise((done) => requestAnimationFrame(done)); });
}

// The panel can open before its conversation has loaded and focused the composer.
async function expectComposerFocus() {
  const field = await screen.findByRole("textbox", { name: "Votre message à l’assistant" });
  await waitFor(() => expect(field).toHaveFocus());
}

// jsdom lays nothing out: the room a page keeps for the assistant is measured in the browser (TesterArmy), not here.
it("offers the status bar's entry on a tool route without a frame, and the header's button opens the assistant too", async () => {
  const user = userEvent.setup();
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><p>Statistiques fictives</p></DashboardAssistantWorkspace>);
  expect(screen.getByRole("button", { name: "Message à l’assistant" }).closest("footer")).not.toBeNull();

  const toggle = screen.getByTestId("assistant-toggle");
  await user.click(toggle);
  expect(screen.getByRole("region", { name: "Assistant MergeOne" })).toBeVisible();
  await expectComposerFocus();
  await user.keyboard("{Escape}");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await waitFor(() => expect(toggle).toHaveFocus());
});

it("offers the status bar's entry on a page, and no pill: the entry opens the assistant", async () => {
  const user = userEvent.setup();
  pathname = "/dashboard/products";
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /></DashboardAssistantWorkspace>);
  expect(screen.queryByTestId("assistant-pill")).not.toBeInTheDocument();
  const entry = screen.getByRole("button", { name: "Message à l’assistant" });
  await user.click(entry);
  const panel = screen.getByRole("region", { name: "Assistant MergeOne" });
  expect(panel).toBeVisible();

  // The key can reach the opener before the conversation takes focus.
  act(() => entry.focus());
  fireEvent.keyDown(entry, { key: "Escape" });
  expect(panel).not.toBeVisible();
  // A second Escape outside the closed panel must not reopen it.
  fireEvent.keyDown(entry, { key: "Escape" });
  expect(entry).toHaveAttribute("aria-expanded", "false");
});

it("keeps the quantity being typed on the page when the conversation finishes opening", async () => {
  const user = userEvent.setup();
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header />
    <input aria-label="Quantité" /></DashboardAssistantWorkspace>);
  const quantity = screen.getByRole("textbox", { name: "Quantité" });
  fireEvent.click(screen.getByTestId("assistant-toggle"));
  act(() => quantity.focus());
  await screen.findByRole("textbox", { name: "Votre message à l’assistant" });
  await nextFrame();

  expect(quantity).toHaveFocus();
  await user.keyboard("420");
  expect(quantity).toHaveValue("420");
  expect(screen.getByTestId("assistant-input")).toHaveValue("");
});

it.each(["Ctrl+J", "the workspace"])("keeps the cursor in a message reopened before the next frame after %s closed it", async (via) => {
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><FrameFold /></DashboardAssistantWorkspace>);
  toggleShortcut();
  await expectComposerFocus();
  if (via === "Ctrl+J") toggleShortcut();
  else act(() => frame.fold?.());
  expect(screen.getByTestId("assistant-toggle")).toHaveAttribute("aria-expanded", "false");
  toggleShortcut();
  await nextFrame();
  expect(screen.getByTestId("assistant-input")).toHaveFocus();
});

it("leaves the keyboard in a quantity selected while the assistant closes", async () => {
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header />
    <input aria-label="Quantité" /></DashboardAssistantWorkspace>);
  const quantity = screen.getByRole("textbox", { name: "Quantité" });
  toggleShortcut();
  await expectComposerFocus();
  toggleShortcut();
  act(() => quantity.focus());
  await nextFrame();
  expect(quantity).toHaveFocus();
});

it("sends the focus where an ordinary fold sends it when the tool frame folds the assistant from its field", async () => {
  const user = userEvent.setup();
  pathname = "/dashboard/affaires/fictive/takeoff";
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /><FrameFold /><ToolScreen /></DashboardAssistantWorkspace>);
  await user.click(screen.getByRole("button", { name: "Message à l’assistant" }));
  await expectComposerFocus();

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
  fireEvent.keyDown(adjust, { key: "Escape" });
  expect(screen.getByRole("region", { name: "Assistant MergeOne" })).toBeVisible();
  act(() => frame.fold?.());
  await nextFrame();
  expect(adjust).toHaveFocus();
});
