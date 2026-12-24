import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AffaireHubFirstVersionActionBar } from "@/components/affaires/AffaireHubActionBar";
import { useCockpitActions } from "@/components/cockpit/useCockpitActions";
import type { CockpitSuggestion } from "@/lib/cockpit/suggestions";

const advise = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/cockpit-decisions", () => ({ suggestCockpitNextActionAction: advise }));
vi.mock("@/components/navigation/NavigationFeedback", async () => ({
  NavigationLink: (await import("@/components/navigation/ClientLink.test-utils")).ClientLink,
}));

function makeSuggestion(actionId: string, label: string, over: Partial<CockpitSuggestion> = {}): CockpitSuggestion {
  return {
    actionId,
    label,
    intent: "analyze_plans",
    preview: `${label} preview`,
    target: { kind: "open_surface", surfaceId: "launch-metre" },
    requiresConfirmation: false,
    confirmTone: "info",
    priority: 100,
    isPinned: false,
    isHidden: false,
    ...over,
  };
}

const onExecute = vi.fn(), onToggle = vi.fn();

/** The estimate's section: its head's menu, and the suggested steps over its figures. */
function Section({ offered }: { offered: CockpitSuggestion[] }) {
  const cockpit = useCockpitActions({ projectId: "affaire", suggestions: offered.filter((item) => !item.isHidden), offered, onExecute, onToggle });
  return <><AffaireHubFirstVersionActionBar projectId="affaire" menuItems={cockpit.menuItems} />{cockpit.strip}</>;
}

const openMenu = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Autres actions du chiffrage" }));

describe("the estimate's suggested actions", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows two of them, the others one gesture away", async () => {
    const user = userEvent.setup();
    render(<Section offered={["Action 1", "Action 2", "Action 3"].map((label) => makeSuggestion(label, label))} />);
    const bar = screen.getByRole("toolbar", { name: "Actions contextuelles" });
    expect(within(bar).getAllByRole("button").map((button) => button.textContent)).toEqual(["Action 1", "Action 2", "+1 autre"]);
    await user.click(within(bar).getByRole("button", { name: "+1 autre" }));
    await user.click(await screen.findByRole("menuitem", { name: "Action 3" }));
    expect(onExecute).toHaveBeenCalledWith(expect.objectContaining({ actionId: "Action 3" }));
  });

  it("lets them be shown and pinned from the menu, even when every one is hidden", async () => {
    const user = userEvent.setup();
    render(<Section offered={[makeSuggestion("action-1", "Action 1", { isHidden: true })]} />);
    expect(screen.queryByRole("toolbar")).toBeNull();
    await openMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Gérer les actions proposées" }));
    const dialog = await screen.findByRole("dialog", { name: "Actions proposées" });
    const visible = within(dialog).getByRole("checkbox", { name: "Visible : Action 1" });
    expect(visible).not.toBeChecked();
    await user.click(visible);
    expect(onToggle).toHaveBeenCalledWith({ actionId: "action-1", isHidden: false });
    await user.click(within(dialog).getByRole("checkbox", { name: "Épinglée : Action 1" }));
    expect(onToggle).toHaveBeenLastCalledWith({ actionId: "action-1", isPinned: true });
  });

  it("asks for advice from the menu, which says the separate API access, and answers in the page", async () => {
    const user = userEvent.setup();
    advise.mockResolvedValue({ status: "proposed", action_id: "action-1", message: "Proposition à confirmer.", request_fingerprint: "f" });
    render(<Section offered={[makeSuggestion("action-1", "Action 1")]} />);
    await openMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: /^Conseiller la prochaine action.*accès API distinct/ }));
    expect(advise).toHaveBeenCalledWith({ projectId: "affaire", candidateIds: ["action-1"] });
    expect(await screen.findByText("Proposition : Action 1.")).toBeVisible();
    expect(onExecute).not.toHaveBeenCalled();
  });
});
