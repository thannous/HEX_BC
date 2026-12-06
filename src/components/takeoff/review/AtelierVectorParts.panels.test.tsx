import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAtelierPanels } from "@/components/takeoff/atelier/atelier-layout";
import { atelierPanelProps } from "@/components/takeoff/review/AtelierVectorParts";
import { Workspace, WorkspacePanel } from "@/components/workspace";

// The workshop's panels as the vector viewer gives them to the frame, on a tablet held upright (a fictional plan).
// The way it failed (the frame's review, round 2): « Réglages et preuves » open, then « Poste » opened (the frame folds
// the settings), then a pipe trace starts: the trace holds the settings open, but the frame's fold stayed, so the
// trace's own panel could not be seen.

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Workshop({ tracing }: Readonly<{ tracing: boolean }>) {
  const { panels } = useAtelierPanels("overlay");
  return (
    <Workspace canvasLabel="Plan" canvas={null}
      start={<WorkspacePanel title="Réglages et preuves" {...atelierPanelProps("settings", panels, tracing)}>
        <p>Suivi de conduite</p>
      </WorkspacePanel>}
      end={<WorkspacePanel title="Poste" {...atelierPanelProps("poste", panels, tracing)}><p>Poste fictif</p></WorkspacePanel>} />
  );
}

describe("the workshop's panels under 64rem", () => {
  it("shows the trace's own panel when a trace starts over the panel the frame folded, and one sheet again after it", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 820, 1080));
    const user = userEvent.setup();
    const { rerender } = render(<Workshop tracing={false} />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Réglages et preuves"));
    await user.click(toggle("Poste"));
    expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "false");

    rerender(<Workshop tracing />);
    expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Suivi de conduite")).toBeVisible();

    // The trace ends: one sheet again, the trace's, used last.
    act(() => rerender(<Workshop tracing={false} />));
    expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Poste")).toHaveAttribute("aria-expanded", "false");
  });
});
