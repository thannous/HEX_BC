import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Maximize } from "lucide-react";
import * as React from "react";
import { afterEach, describe, expect, it } from "vitest";

import { AssistantDockContext } from "@/components/assistant/dock-context";
import { PageAloneProvider, usePageAloneHost } from "@/components/shell/page-alone";
import {
  Workspace,
  WorkspaceNote,
  WorkspacePanel,
  WorkspaceStrip,
  WorkspaceTabs,
  WorkspaceToolbar,
  WorkspaceToolButton,
} from "@/components/workspace";

// A fictional affaire's plan, in a shell reduced to what steps aside: a header and a status bar.
function Shell({ children }: Readonly<{ children: React.ReactNode }>) {
  const host = usePageAloneHost();
  return (
    <>
      <header aria-label="MergeOne" hidden={host.alone} />
      <main><PageAloneProvider value={host.channel}>{children}</PageAloneProvider></main>
      <footer aria-label="Barre d’état" hidden={host.alone} />
    </>
  );
}

function Screen({ warning = false, planOnly }: Readonly<{ warning?: boolean; planOnly?: boolean }>) {
  const [document, setDocument] = React.useState("rdc");
  return (
    <Workspace
      canvasLabel="Plan"
      planOnly={planOnly}
      canvas={<button type="button">Zone du plan</button>}
      top={<WorkspaceTabs label="Documents ouverts" tabs={[{ value: "rdc", label: "Plan RDC" }, { value: "r1", label: "Plan R+1" }]}
        value={document} onValueChange={setDocument} />}
      topEnd={<WorkspaceStrip label={<h1>Revue ciblée</h1>}><button type="button">Envoyer au devis</button></WorkspaceStrip>}
      notice={<>
        <WorkspaceNote>Aucun emplacement repéré sur cette feuille.</WorkspaceNote>
        <WorkspaceStrip label="Faits de la feuille"><span>1/50</span></WorkspaceStrip>
        {warning ? <WorkspaceNote tone="warning">La lecture a changé depuis l’ouverture.</WorkspaceNote> : null}
      </>}
      start={<>
        <WorkspacePanel title="Postes"><input aria-label="Filtrer les postes" /></WorkspacePanel>
        <WorkspacePanel title="Réseaux" defaultCollapsed><p>Eau froide</p></WorkspacePanel>
      </>}
      end={<WorkspacePanel title="Poste"><button type="button">Voir la preuve</button></WorkspacePanel>}
      bottom={<WorkspaceToolbar label="Outils du plan">
        <WorkspaceToolButton label="Ajuster" icon={<Maximize aria-hidden="true" />} onClick={() => {}} />
      </WorkspaceToolbar>}
    />
  );
}

const toggle = () => screen.getByRole("button", { name: /^(Plan seul|Afficher l’interface)$/ });

afterEach(() => window.localStorage.clear());

describe("Plan seul", () => {
  it("is offered beside the toolbar, off, with its key", () => {
    render(<Shell><Screen /></Shell>);
    expect(toggle()).toHaveAccessibleName("Plan seul");
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(toggle()).toHaveAttribute("aria-keyshortcuts", "M");
    expect(toggle()).toHaveTextContent("M");
  });

  it("hides the panels, the tabs, the neutral notes and the shell, and keeps the plan, the strip and the toolbar", async () => {
    const user = userEvent.setup();
    render(<Shell><Screen /></Shell>);
    await user.click(toggle());

    expect(toggle()).toHaveAccessibleName("Afficher l’interface");
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Postes", "Réseaux", "Poste"]) expect(screen.queryByRole("region", { name })).not.toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "Documents ouverts" })).not.toBeInTheDocument();
    expect(screen.queryByText("Aucun emplacement repéré sur cette feuille.")).not.toBeVisible();
    expect(screen.queryByRole("group", { name: "Faits de la feuille" })).not.toBeInTheDocument();
    expect(screen.queryByRole("banner", { name: "MergeOne" })).not.toBeInTheDocument();
    expect(screen.queryByRole("contentinfo", { name: "Barre d’état" })).not.toBeInTheDocument();
    // Out of the tab order too: Tab from the plan goes to what stays.
    expect(screen.getByRole("region", { name: "Plan" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Revue ciblée" })).toBeVisible();
    expect(screen.getByRole("toolbar", { name: "Outils du plan" })).toBeVisible();
    screen.getByRole("button", { name: "Zone du plan" }).focus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Envoyer au devis" })).toHaveFocus();
  });

  it("brings everything back as it was: the folded panel folded, the tabs, the notes and the shell", async () => {
    const user = userEvent.setup();
    render(<Shell><Screen /></Shell>);
    await user.type(screen.getByRole("textbox", { name: "Filtrer les postes" }), "EF");
    await user.click(screen.getByRole("tab", { name: "Plan R+1" }));
    await user.keyboard("{Enter}");

    await user.click(toggle());
    await user.click(toggle());

    expect(screen.getByRole("button", { name: "Postes" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Réseaux" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("textbox", { name: "Filtrer les postes" })).toHaveValue("EF");
    expect(screen.getByRole("tab", { name: "Plan R+1" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Aucun emplacement repéré sur cette feuille.")).toBeVisible();
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeInTheDocument();
    expect(screen.getByRole("contentinfo", { name: "Barre d’état" })).toBeInTheDocument();
    expect(toggle()).toHaveAccessibleName("Plan seul");
  });

  it("always shows a warning, one that arrives while the interface is hidden included", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Shell><Screen /></Shell>);
    await user.click(toggle());
    rerender(<Shell><Screen warning /></Shell>);
    expect(screen.getByText("La lecture a changé depuis l’ouverture.")).toBeVisible();
  });

  it("toggles with M from the screen, but not while typing nor with a modifier", async () => {
    const user = userEvent.setup();
    render(<Shell><Screen /></Shell>);
    screen.getByRole("button", { name: "Zone du plan" }).focus();
    await user.keyboard("m");
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
    await user.keyboard("M");
    expect(toggle()).toHaveAttribute("aria-pressed", "false");

    await user.type(screen.getByRole("textbox", { name: "Filtrer les postes" }), "m");
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("textbox", { name: "Filtrer les postes" })).toHaveValue("m");

    // With a modifier, M is someone else's.
    screen.getByRole("button", { name: "Zone du plan" }).focus();
    await user.keyboard("{Control>}m{/Control}");
    expect(toggle()).toHaveAttribute("aria-pressed", "false");

    // From the page around the screen: the focus a navigation leaves on the main region.
    act(() => document.body.focus());
    fireEvent.keyDown(document.body, { key: "m" });
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
  });

  it("toggles with M from the strip and from the assistant's entry, ordinary controls of the frame", async () => {
    const user = userEvent.setup();
    // The dashboard's assistant, reduced to its entry: the frame gives it a room beside the toolbar.
    const dock = {
      register: () => () => undefined, workbookControls: null, workbookActive: false, setHeaderTarget: () => undefined,
      setWorkbookStatus: () => undefined, openWorkbook: () => undefined, setWorkspacePlace: () => undefined,
      setWorkspaceEntry: (room: HTMLElement | null) => {
        if (!room || room.firstChild) return;
        const entry = document.createElement("button");
        entry.textContent = "Message à l’assistant";
        room.append(entry);
      },
    };
    render(<AssistantDockContext.Provider value={dock}><Shell><Screen /></Shell></AssistantDockContext.Provider>);

    screen.getByRole("button", { name: "Envoyer au devis" }).focus();
    await user.keyboard("m");
    expect(toggle()).toHaveAttribute("aria-pressed", "true");

    const entry = screen.getByRole("button", { name: "Message à l’assistant" });
    expect(entry).toBeVisible();
    entry.focus();
    await user.keyboard("m");
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(entry).toHaveFocus();
  });

  it("moves the focus to the toggle when the part holding it leaves", async () => {
    const user = userEvent.setup();
    render(<Shell><Screen /></Shell>);
    screen.getByRole("button", { name: "Voir la preuve" }).focus();
    await user.keyboard("m");
    expect(toggle()).toHaveFocus();
    expect(toggle()).toHaveAccessibleName("Afficher l’interface");

    // The focus on what stays stays there.
    await user.keyboard("m");
    screen.getByRole("button", { name: "Envoyer au devis" }).focus();
    await user.keyboard("m");
    expect(screen.getByRole("button", { name: "Envoyer au devis" })).toHaveFocus();
  });

  it("starts off on every new screen, and gives the shell back when the screen leaves while it is on", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Shell><Screen key="a" /></Shell>);
    await user.click(toggle());
    expect(screen.queryByRole("banner", { name: "MergeOne" })).not.toBeInTheDocument();

    rerender(<Shell><Screen key="b" /></Shell>);
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeInTheDocument();

    await user.click(toggle());
    rerender(<Shell><p>Liste des affaires</p></Shell>);
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeInTheDocument();
    expect(screen.getByRole("contentinfo", { name: "Barre d’état" })).toBeInTheDocument();
  });

  it("is not offered on a canvas that holds no plan", async () => {
    const user = userEvent.setup();
    render(<Shell><Screen planOnly={false} /></Shell>);
    expect(screen.queryByRole("button", { name: "Plan seul" })).not.toBeInTheDocument();
    screen.getByRole("button", { name: "Zone du plan" }).focus();
    await user.keyboard("m");
    expect(screen.getByRole("region", { name: "Postes" })).toBeInTheDocument();
    expect(within(screen.getByRole("main")).getByRole("toolbar", { name: "Outils du plan" })).toBeInTheDocument();
  });
});
