import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  bareKeyMayDecide,
  Workspace,
  WorkspaceNav,
  WorkspaceNote,
  WorkspacePanel,
  WorkspaceStrip,
  WorkspaceToolAction,
  WorkspaceToolbar,
} from "@/components/workspace";

afterEach(cleanup);

// A fictional review screen that binds « g » the way a screen does: its listener asks the kit first.
function ReviewScreen({ dialog = false }: { dialog?: boolean }) {
  const root = React.useRef<HTMLDivElement>(null);
  const [decided, setDecided] = React.useState(0);
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "g" && bareKeyMayDecide(event, root.current)) setDecided((count) => count + 1);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
  return (
    <>
      <div ref={root}>
        <Workspace
          canvasLabel="Plan"
          canvas={<button type="button">Zone du plan</button>}
          top={<WorkspaceNav label="Écrans" items={[{ href: "/essai", label: "Essai" }, { href: "/stats", label: "Stats" }]} />}
          topEnd={<WorkspaceStrip label="Revue"><button type="button">Actualiser l&apos;état</button></WorkspaceStrip>}
          notice={<WorkspaceNote><button type="button">Voir la note</button></WorkspaceNote>}
          start={(
            <WorkspacePanel title="Lignes">
              <button type="button">Ligne 1</button>
              <input aria-label="Quantité" />
              <input type="checkbox" aria-label="Afficher le réseau EF" />
              <div contentEditable suppressContentEditableWarning aria-label="Commentaire">Texte</div>
              <div role="dialog" aria-label="Choix en ligne"><button type="button">Choisir</button></div>
            </WorkspacePanel>
          )}
          bottom={(
            <>
              <WorkspaceToolbar label="Verdict">
                <WorkspaceToolAction shortcut="G" onClick={() => {}}>Bon</WorkspaceToolAction>
              </WorkspaceToolbar>
              {/* Where the assistant puts its entry, beside the toolbar. */}
              <div data-workspace-assistant-entry=""><button type="button">Assistant</button></div>
            </>
          )}
        />
      </div>
      <button type="button">Hors de l’écran</button>
      <Dialog open={dialog}>
        <DialogContent>
          <DialogTitle>Confirmer</DialogTitle>
        </DialogContent>
      </Dialog>
      <output aria-label="Décisions">{decided}</output>
    </>
  );
}

function pressG(target: Element, init: KeyboardEventInit = {}) {
  fireEvent.keyDown(target, { key: "g", ...init });
}

const decisions = () => Number(screen.getByRole("status", { name: "Décisions" }).textContent);

describe("bareKeyMayDecide", () => {
  it("lets a bare key decide from the work: the canvas, a panel, a note, the toolbar, or no focus at all", () => {
    render(<ReviewScreen />);
    pressG(document.body);
    pressG(screen.getByRole("button", { name: "Zone du plan" }));
    pressG(screen.getByRole("region", { name: "Plan" }));
    pressG(screen.getByRole("button", { name: "Ligne 1" }));
    pressG(screen.getByRole("button", { name: "Voir la note" }));
    pressG(screen.getByRole("button", { name: /^Bon/ }));
    expect(decisions()).toBe(6);
  });

  it("never from what leads elsewhere: the navigation, the screen's strip, the assistant's entry", () => {
    render(<ReviewScreen />);
    pressG(screen.getByRole("link", { name: "Stats" }));
    pressG(screen.getByRole("button", { name: "Actualiser l'état" }));
    pressG(screen.getByRole("group", { name: "Revue" }));
    pressG(screen.getByRole("button", { name: "Assistant" }));
    expect(decisions()).toBe(0);
  });

  it("never from a field, a dialog or outside the screen", () => {
    render(<ReviewScreen />);
    pressG(screen.getByRole("textbox", { name: "Quantité" }));
    pressG(screen.getByText("Texte"));
    pressG(screen.getByRole("button", { name: "Choisir" }));
    pressG(screen.getByRole("button", { name: "Hors de l’écran" }));
    expect(decisions()).toBe(0);
  });

  // The second review of the frame: every key was withheld from every input, a checkbox's letters included.
  it("lets a letter decide from a checkbox, which uses only its own keys, and leaves it those keys", () => {
    render(<ReviewScreen />);
    const checkbox = screen.getByRole("checkbox", { name: "Afficher le réseau EF" });
    pressG(checkbox);
    expect(decisions()).toBe(1);
    const root = checkbox.closest("[data-workspace]");
    for (const key of [" ", "ArrowDown", "Enter"]) {
      const event = new KeyboardEvent("keydown", { key });
      Object.defineProperty(event, "target", { value: checkbox });
      expect(bareKeyMayDecide(event, root)).toBe(false);
    }
    // A text field keeps every key, its letters included.
    pressG(screen.getByRole("textbox", { name: "Quantité" }));
    expect(decisions()).toBe(1);
  });

  it("never with a modifier, for a key already handled, or while a modal dialog holds the page", () => {
    const { rerender } = render(<ReviewScreen />);
    pressG(document.body, { ctrlKey: true });
    pressG(document.body, { metaKey: true });
    pressG(document.body, { altKey: true });
    const handled = new KeyboardEvent("keydown", { key: "g", bubbles: true, cancelable: true });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    expect(decisions()).toBe(0);

    rerender(<ReviewScreen dialog />);
    expect(screen.getByRole("dialog", { name: "Confirmer" })).toBeInTheDocument();
    pressG(document.body);
    expect(decisions()).toBe(0);
  });

  it("never while the menu drawer makes the dashboard inert, nor Escape while a tooltip is open", () => {
    const main = document.createElement("main");
    main.id = "dashboard-main-content";
    document.body.append(main);
    try {
      const root = document.createElement("div");
      main.append(root);
      const escape = new KeyboardEvent("keydown", { key: "Escape" });
      Object.defineProperty(escape, "target", { value: root });
      expect(bareKeyMayDecide(escape, root)).toBe(true);

      const tooltip = document.createElement("div");
      tooltip.dataset.slot = "tooltip-content";
      tooltip.dataset.open = "";
      document.body.append(tooltip);
      expect(bareKeyMayDecide(escape, root)).toBe(false);
      tooltip.remove();

      main.setAttribute("inert", "");
      expect(bareKeyMayDecide(escape, root)).toBe(false);
    } finally {
      main.remove();
    }
  });
});
