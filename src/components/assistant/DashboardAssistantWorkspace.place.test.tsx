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

it("floats over the place the frame shows, reserving no height under the page", async () => {
  const user = userEvent.setup();
  const { container } = withAssistant();
  const main = document.createElement("main");
  main.id = "dashboard-main-content";
  document.body.append(main);
  try {
    const place = container.querySelector<HTMLElement>("[data-workspace-assistant]")!;
    expect(place).not.toBeNull();
    await user.click(await screen.findByRole("button", { name: "Message à l’assistant" }));
    const region = screen.getByRole("region", { name: "Assistant MergeOne" });
    const location = region.closest<HTMLElement>("[hidden], div.fixed")!;
    // jsdom lays out nothing: the place has no size, so the dock stays the page's bar.
    expect(location).not.toHaveAttribute("data-docked");

    place.getBoundingClientRect = () => DOMRect.fromRect({ x: 320, y: 80, width: 720, height: 560 });
    act(() => window.dispatchEvent(new Event("resize")));
    await waitFor(() => expect(location).toHaveAttribute("data-docked"));
    expect(location.style.getPropertyValue("--assistant-dock-left")).toBe("320px");
    expect(location.style.getPropertyValue("--assistant-dock-bottom")).toBe("640px");
    expect(location.style.getPropertyValue("--assistant-dock-inline-size")).toBe("720px");
    expect(main.style.getPropertyValue("--assistant-dock-reserve")).toBe("0px");
    expect(await screen.findByRole("textbox", { name: "Votre message à l’assistant" })).toBeVisible();
  } finally {
    main.remove();
  }
});
