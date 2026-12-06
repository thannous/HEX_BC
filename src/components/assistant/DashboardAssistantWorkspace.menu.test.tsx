import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import DashboardAssistantWorkspace from "./DashboardAssistantWorkspace";
import { useDashboardAssistant } from "./dock-context";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/affaires/5e394786-f391-4cc7-9052-c48f8f104203",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/app/dashboard/_actions/assistant", () => ({
  loadAssistantAiOptions: vi.fn(async () => ({ ok: false, message: "Aucune source IA configurée." })),
  loadAssistantConversations: vi.fn(async () => ({ ok: true, data: { projectId: "5e394786-f391-4cc7-9052-c48f8f104203", threads: [
    { id: "5e394786-f391-4cc7-9052-c48f8f104210", projectId: "5e394786-f391-4cc7-9052-c48f8f104203", title: "Quel est le total ?", updatedAt: "2026-12-01T10:00:00Z" },
  ] } })),
  loadAssistantThread: vi.fn(),
  removeAssistantThread: vi.fn(),
}));

// The shell's header, where the assistant puts its own toggle.
function Header() {
  return <div ref={useDashboardAssistant()?.setHeaderTarget} />;
}

it("closes only the affaire's conversations menu on Escape, then folds the assistant on a second Escape", async () => {
  const user = userEvent.setup();
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Header /></DashboardAssistantWorkspace>);
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  const chatbox = screen.getByRole("region", { name: "Assistant MergeOne" });
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Votre message à l’assistant" })).toHaveFocus());
  // Opening the panel also focuses the composer on the next animation frame.
  await new Promise((done) => requestAnimationFrame(done));
  const conversations = screen.getByRole("button", { name: "Conversations de l’affaire" });
  // UI SDK restores the previously focused element for jsdom's synthetic pointer events.
  act(() => conversations.focus());
  await user.click(conversations);
  expect(await screen.findByRole("menuitem", { name: "Quel est le total ?" })).toBeVisible();
  await waitFor(() => expect(screen.getByRole("menu")).toHaveFocus());
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  expect(chatbox).toBeVisible();
  await waitFor(() => expect(conversations).toHaveFocus());
  await user.keyboard("{Escape}");
  expect(screen.getByRole("region", { name: "Assistant MergeOne", hidden: true })).not.toBeVisible();
});
