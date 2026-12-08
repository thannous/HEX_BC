import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceCanvasBar, WorkspaceCanvasBarButton } from "@/components/workspace";

// The kit's floating bar over a drawing: named, its state announced politely, its presses kept from the drawing.
describe("WorkspaceCanvasBar", () => {
  const area = { x: 100, y: 40, width: 600, height: 400 };

  it("is a named group whose status is a polite live region, with its actions after it", () => {
    const close = vi.fn();
    render(<WorkspaceCanvasBar label="Symboles identiques" status="3 symboles identiques sur cette feuille" area={area}>
      <WorkspaceCanvasBarButton label="Fermer" onClick={close}>×</WorkspaceCanvasBarButton>
    </WorkspaceCanvasBar>);
    const bar = screen.getByRole("group", { name: "Symboles identiques" });
    const status = within(bar).getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent("3 symboles identiques sur cette feuille");
    fireEvent.click(within(bar).getByRole("button", { name: "Fermer" }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("keeps its presses: the drawing under it neither starts a pan nor hears a tap", () => {
    const drawing = { down: vi.fn(), click: vi.fn() };
    render(<div onPointerDown={drawing.down} onClick={drawing.click}>
      <WorkspaceCanvasBar label="Aide" status="Prête" area={area}>
        <WorkspaceCanvasBarButton onClick={() => undefined}>Encadrer</WorkspaceCanvasBarButton>
      </WorkspaceCanvasBar>
    </div>);
    const action = screen.getByRole("button", { name: "Encadrer" });
    fireEvent.pointerDown(action);
    fireEvent.click(action);
    fireEvent.click(screen.getByRole("status"));
    expect(drawing.down).not.toHaveBeenCalled();
    expect(drawing.click).not.toHaveBeenCalled();
  });
});
