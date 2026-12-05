import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ExternalLink } from "lucide-react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  measureWorkspaceFreeArea,
  Workspace,
  WorkspaceNav,
  WorkspacePanel,
  WorkspaceToolAction,
  WorkspaceToolbar,
  WorkspaceToolbarText,
  WorkspaceToolLink,
} from "@/components/workspace";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Lays the workspace out as a browser would: 1440 px wide, its start column 320 px, its parts where given. */
function layOut(parts: Record<string, DOMRect> = {}) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.dataset.workspaceSlot === "start") return new DOMRect(0, 0, 320, 900);
    const named = this.getAttribute("aria-label") ?? this.dataset.part;
    return (named && parts[named]) || new DOMRect(0, 0, 1440, 900);
  });
}

function ResizableScreen() {
  const [width, setWidth] = React.useState(420);
  return (
    <Workspace
      canvasLabel="Plan"
      canvas={null}
      start={<WorkspacePanel title="Calques">liste</WorkspacePanel>}
      end={<WorkspacePanel title="Résultats">colonnes</WorkspacePanel>}
      endResize={{ label: "Largeur des résultats", value: width, min: 320, onChange: setWidth }}
    />
  );
}

describe("WorkspaceNav", () => {
  it("names the screens' navigation and marks the current one", () => {
    render(
      <WorkspaceNav label="Écrans de l'outil" items={[
        { href: "/outil", label: "Essai", current: true },
        { href: "/outil/stats", label: "Stats" },
      ]} />,
    );
    const nav = screen.getByRole("navigation", { name: "Écrans de l'outil" });
    expect(nav).toContainElement(screen.getByRole("link", { name: "Essai" }));
    expect(screen.getByRole("link", { name: "Essai" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Stats" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "Stats" })).toHaveAttribute("href", "/outil/stats");
  });
});

describe("Workspace endResize", () => {
  it("widens the end column with the left arrow, narrows it with the right one, and keeps the canvas a third", async () => {
    layOut();
    const user = userEvent.setup();
    render(<ResizableScreen />);
    const separator = screen.getByRole("separator", { name: "Largeur des résultats" });
    expect(separator).toHaveAttribute("aria-valuenow", "420");
    expect(separator).toHaveAttribute("aria-valuemin", "320");
    // Two thirds of 1440 px less the 320 px start column: the canvas between them keeps 480 px.
    expect(separator).toHaveAttribute("aria-valuemax", "640");

    separator.focus();
    await user.keyboard("{ArrowLeft}");
    expect(separator).toHaveAttribute("aria-valuenow", "460");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(separator).toHaveAttribute("aria-valuenow", "380");
    await user.keyboard("{End}");
    expect(separator).toHaveAttribute("aria-valuenow", "640");
    await user.keyboard("{ArrowLeft}");
    expect(separator).toHaveAttribute("aria-valuenow", "640");
    await user.keyboard("{Home}");
    expect(separator).toHaveAttribute("aria-valuenow", "320");
  });

  it("follows a drag of the separator, within its bounds", () => {
    layOut();
    render(<ResizableScreen />);
    const separator = screen.getByRole("separator", { name: "Largeur des résultats" });
    separator.setPointerCapture = () => {};
    fireEvent.pointerDown(separator, { button: 0, clientX: 1000, pointerId: 1 });
    fireEvent.pointerMove(separator, { clientX: 900, pointerId: 1 });
    expect(separator).toHaveAttribute("aria-valuenow", "520");
    fireEvent.pointerMove(separator, { clientX: 100, pointerId: 1 });
    expect(separator).toHaveAttribute("aria-valuenow", "640");
    fireEvent.pointerUp(separator, { pointerId: 1 });
    fireEvent.pointerMove(separator, { clientX: 1400, pointerId: 1 });
    expect(separator).toHaveAttribute("aria-valuenow", "640");
  });

  it("draws no separator in a narrow workspace, where the columns are sheets", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 800));
    render(<ResizableScreen />);
    expect(screen.queryByRole("separator", { name: "Largeur des résultats" })).toBeNull();
  });

  it("holds the column under the screen's own maximum when the width would allow more", async () => {
    layOut();
    const user = userEvent.setup();
    function Bounded() {
      const [width, setWidth] = React.useState(420);
      return <Workspace canvasLabel="Plan" canvas={null} end={<WorkspacePanel title="Détail">fiche</WorkspacePanel>}
        endResize={{ label: "Largeur du détail", value: width, min: 340, max: 560, onChange: setWidth }} />;
    }
    render(<Bounded />);
    const separator = screen.getByRole("separator", { name: "Largeur du détail" });
    expect(separator).toHaveAttribute("aria-valuemax", "560");
    separator.focus();
    await user.keyboard("{End}");
    expect(separator).toHaveAttribute("aria-valuenow", "560");
  });
});

describe("Workspace sheets under 64rem", () => {
  it("opens one sheet at a time: opening a panel folds the one open, and a locked panel stays as it is", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 800));
    const user = userEvent.setup();
    render(<Workspace canvasLabel="Plan" canvas={null}
      start={<><WorkspacePanel title="Lignes">liste</WorkspacePanel><WorkspacePanel title="Suivi" collapsed={false} locked="Suivi en cours.">étapes</WorkspacePanel></>}
      end={<WorkspacePanel title="Détail">fiche</WorkspacePanel>} />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    // Narrow: each panel without a choice starts folded.
    for (const name of ["Lignes", "Détail"]) expect(toggle(name)).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle("Lignes"));
    expect(toggle("Lignes")).toHaveAttribute("aria-expanded", "true");
    await user.click(toggle("Détail"));
    expect(toggle("Détail")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Lignes")).toHaveAttribute("aria-expanded", "false");
    expect(toggle("Suivi")).toHaveAttribute("aria-expanded", "true");
  });
});

describe("Workspace toolbar actions", () => {
  it("words an action with its key, announces the key and keeps a disabled action reachable", async () => {
    const user = userEvent.setup();
    const onGood = vi.fn();
    const onBad = vi.fn();
    render(
      <WorkspaceToolbar label="Verdict">
        <WorkspaceToolAction shortcut="Échap" disabled onClick={() => {}}>Annuler</WorkspaceToolAction>
        <WorkspaceToolAction shortcut="B" onClick={onBad}>Pas bon</WorkspaceToolAction>
        <WorkspaceToolAction shortcut="G" primary onClick={onGood}>Bon</WorkspaceToolAction>
        <WorkspaceToolbarText>Page 1 / 3</WorkspaceToolbarText>
        <WorkspaceToolLink label="Ouvrir le PDF" icon={<ExternalLink aria-hidden="true" />} href="/plan.pdf" newTab />
      </WorkspaceToolbar>,
    );
    const undo = screen.getByRole("button", { name: /^Annuler/ });
    expect(undo).toHaveAttribute("aria-keyshortcuts", "Escape");
    expect(undo).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: /^Bon/ })).toHaveAttribute("aria-keyshortcuts", "G");
    expect(screen.getByText("Page 1 / 3")).toBeVisible();

    await user.click(screen.getByRole("button", { name: /^Pas bon/ }));
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("button", { name: /^Bon/ })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onGood).toHaveBeenCalledOnce();
    expect(onBad).toHaveBeenCalledOnce();

    const link = screen.getByRole("link", { name: "Ouvrir le PDF" });
    expect(link).toHaveAttribute("href", "/plan.pdf");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
  });
});

describe("measureWorkspaceFreeArea", () => {
  it("gives the part of the canvas no floating part covers", () => {
    layOut({
      // A column of 320 px on the start side, one of 420 px on the end side, a 48 px toolbar at the bottom.
      Calques: new DOMRect(8, 8, 320, 600),
      Résultats: new DOMRect(1012, 8, 420, 880),
      "Outils du plan": new DOMRect(500, 844, 400, 48),
      plan: new DOMRect(0, 0, 1440, 900),
    });
    render(
      <Workspace
        canvasLabel="Plan"
        canvas={<div data-part="plan" />}
        start={<section aria-label="Calques">liste</section>}
        end={<section aria-label="Résultats">colonnes</section>}
        bottom={<div aria-label="Outils du plan">outils</div>}
      />,
    );
    const plan = document.querySelector<HTMLElement>("[data-part=plan]")!;
    expect(measureWorkspaceFreeArea(plan)).toEqual({ top: 0, right: 428, bottom: 56, left: 328 });
  });

  it("is null outside a Workspace or before layout", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 0, 0));
    const { container } = render(<div />);
    expect(measureWorkspaceFreeArea(container)).toBeNull();
  });
});
