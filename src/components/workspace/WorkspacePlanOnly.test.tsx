import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Maximize } from "lucide-react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

import { applyWorkspaceRules } from "./workspace-css.test-utils";

// A fictional affaire's plan, in a shell reduced to what steps aside: the rail (a banner) and a status bar.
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

function Screen({ warning = false, planOnly, notice, panel, dialog = false }: Readonly<{
  warning?: boolean; planOnly?: boolean; notice?: React.ReactNode; panel?: React.ReactNode; dialog?: boolean;
}>) {
  const [document, setDocument] = React.useState("rdc");
  return (<>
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
        {warning ? <WorkspaceNote tone="warning">La lecture a changé depuis l&apos;ouverture.</WorkspaceNote> : null}
        {notice}
      </>}
      start={<>
        <WorkspacePanel title="Postes"><input aria-label="Filtrer les postes" />{panel}</WorkspacePanel>
        <WorkspacePanel title="Réseaux" defaultCollapsed><p>Eau froide</p></WorkspacePanel>
      </>}
      end={<WorkspacePanel title="Poste"><button type="button">Voir la preuve</button></WorkspacePanel>}
      bottom={<WorkspaceToolbar label="Outils du plan">
        <WorkspaceToolButton label="Ajuster" icon={<Maximize aria-hidden="true" />} onClick={() => {}} />
      </WorkspaceToolbar>}
    />
    <Dialog open={dialog}>
      <DialogContent><DialogTitle>Confirmer l&apos;envoi</DialogTitle></DialogContent>
    </Dialog>
  </>);
}

const toggle = () => screen.getByRole("button", { name: /^(Plan seul|Afficher l'interface)$/ });

// What leaves the notice slot is the frame's stylesheet's call: its rules are in the page.
let removeRules = () => undefined as void;
beforeEach(() => { removeRules = applyWorkspaceRules(["notice"]); });
afterEach(() => {
  removeRules();
  window.localStorage.clear();
});

describe("Plan seul", () => {
  it("is offered beside the toolbar, off, with its key", () => {
    render(<Shell><Screen /></Shell>);
    expect(toggle()).toHaveAccessibleName("Plan seul");
    // Its name says what a press does: no pressed state beside it.
    expect(toggle()).not.toHaveAttribute("aria-pressed");
    expect(toggle()).toHaveAttribute("aria-keyshortcuts", "M");
    expect(toggle()).toHaveTextContent("M");
  });

  it("hides the panels, the tabs, the neutral notes and the shell, and keeps the plan, the strip and the toolbar", async () => {
    const user = userEvent.setup();
    render(<Shell><Screen /></Shell>);
    await user.click(toggle());

    expect(toggle()).toHaveAccessibleName("Afficher l'interface");
    expect(toggle()).not.toHaveAttribute("aria-pressed");
    for (const name of ["Postes", "Réseaux", "Poste"]) expect(screen.queryByRole("region", { name })).not.toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "Documents ouverts" })).not.toBeInTheDocument();
    expect(screen.queryByText("Aucun emplacement repéré sur cette feuille.")).not.toBeVisible();
    expect(screen.queryByRole("group", { name: "Faits de la feuille" })).not.toBeInTheDocument();
    expect(screen.queryByRole("banner", { name: "MergeOne" })).not.toBeInTheDocument();
    expect(screen.queryByRole("contentinfo", { name: "Barre d'état" })).not.toBeInTheDocument();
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
    expect(screen.getByText("La lecture a changé depuis l'ouverture.")).toBeVisible();
  });

  // The second review: the vectors lab's strip carried « Échelle non vérifiée » and « Géométrie coupée », and M took them
  // away; a bare alert a screen puts there left too. Whatever warns in the notice slot stays, read from one fact.
  it("keeps whatever warns in the notice slot: a toned note, a strip that warns, an alert, or what holds one", async () => {
    const user = userEvent.setup();
    render(<Shell><Screen notice={<>
      <WorkspaceStrip label="Lecture vectorielle" warns><span>Échelle non vérifiée</span></WorkspaceStrip>
      <WorkspaceStrip label="Calques lus"><span>3 / 3 éléments affichés</span></WorkspaceStrip>
      <p role="alert">La lecture a échoué.</p>
      <WorkspaceNote><span role="alert">La ligne n&apos;a pas été enregistrée.</span></WorkspaceNote>
      <div>
        <WorkspaceNote tone="danger">Le plan a été remplacé.</WorkspaceNote>
        <WorkspaceNote>Deux feuilles lues.</WorkspaceNote>
      </div>
      <p>Lecture du 3 décembre.</p>
    </>} /></Shell>);
    await user.click(toggle());

    expect(screen.getByRole("group", { name: "Lecture vectorielle" })).toBeVisible();
    expect(screen.getByText("La lecture a échoué.")).toBeVisible();
    expect(screen.getByText("La ligne n'a pas été enregistrée.")).toBeVisible();
    expect(screen.getByText("Le plan a été remplacé.")).toBeVisible();
    expect(screen.queryByRole("group", { name: "Calques lus" })).not.toBeInTheDocument();
    expect(screen.getByText("Deux feuilles lues.")).not.toBeVisible();
    expect(screen.getByText("Lecture du 3 décembre.")).not.toBeVisible();
    expect(screen.getByText("Aucun emplacement repéré sur cette feuille.")).not.toBeVisible();

    await user.click(toggle());
    for (const text of ["3 / 3 éléments affichés", "Deux feuilles lues.", "Lecture du 3 décembre."]) {
      expect(screen.getByText(text)).toBeVisible();
    }
  });

  it("is a view key: from the top row too, never from a widget that takes letters nor while a modal holds the page", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Shell><Screen panel={<>
      <input type="checkbox" aria-label="Afficher le réseau EF" />
      <ul role="listbox" aria-label="Réseaux lus" tabIndex={0}><li role="option" aria-selected="true">Eau froide</li></ul>
      <button type="button" role="combobox" aria-expanded="false" aria-controls="niveaux" aria-label="Niveau">R+1</button>
      <div role="dialog" aria-label="Choix en ligne"><button type="button">Choisir</button></div>
    </>} /></Shell>);
    screen.getByRole("tab", { name: "Plan RDC" }).focus();
    await user.keyboard("m");
    expect(toggle()).toHaveAccessibleName("Afficher l'interface");
    await user.keyboard("m");
    expect(toggle()).toHaveAccessibleName("Plan seul");

    for (const control of [screen.getByRole("listbox", { name: "Réseaux lus" }), screen.getByRole("combobox", { name: "Niveau" }),
      screen.getByRole("button", { name: "Choisir" })]) {
      control.focus();
      await user.keyboard("m");
      expect(toggle()).toHaveAccessibleName("Plan seul");
    }

    // A checkbox uses Space and the arrows, not M.
    screen.getByRole("checkbox", { name: "Afficher le réseau EF" }).focus();
    await user.keyboard("m");
    expect(toggle()).toHaveAccessibleName("Afficher l'interface");
    await user.keyboard("m");

    rerender(<Shell><Screen dialog /></Shell>);
    expect(screen.getByRole("dialog", { name: "Confirmer l'envoi" })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "m" });
    expect(toggle()).toHaveAccessibleName("Plan seul");
  });

  it("toggles with M from the screen, but not while typing nor with a modifier", async () => {
    const user = userEvent.setup();
    render(<Shell><Screen /></Shell>);
    screen.getByRole("button", { name: "Zone du plan" }).focus();
    await user.keyboard("m");
    expect(toggle()).toHaveAccessibleName("Afficher l'interface");
    await user.keyboard("M");
    expect(toggle()).toHaveAccessibleName("Plan seul");

    await user.type(screen.getByRole("textbox", { name: "Filtrer les postes" }), "m");
    expect(toggle()).toHaveAccessibleName("Plan seul");
    expect(screen.getByRole("textbox", { name: "Filtrer les postes" })).toHaveValue("m");

    // With a modifier, M is someone else's.
    screen.getByRole("button", { name: "Zone du plan" }).focus();
    await user.keyboard("{Control>}m{/Control}");
    expect(toggle()).toHaveAccessibleName("Plan seul");

    // From the page around the screen: the focus a navigation leaves on the main region.
    act(() => document.body.focus());
    fireEvent.keyDown(document.body, { key: "m" });
    expect(toggle()).toHaveAccessibleName("Afficher l'interface");
  });

  it("toggles with M from the strip and from the assistant's entry, ordinary controls of the frame", async () => {
    const user = userEvent.setup();
    // The dashboard's assistant, reduced to its entry: the frame gives it a room beside the toolbar in « Plan seul »
    // only (the shell's status bar holds it otherwise).
    let offered: HTMLElement | null = null;
    const dock = {
      register: () => () => undefined, workbookControls: null, workbookActive: false, setShellTarget: () => undefined,
      setStatusTarget: () => undefined, setWorkbookStatus: () => undefined, openWorkbook: () => undefined, setWorkspacePlace: () => undefined,
      setWorkspaceEntry: (room: HTMLElement | null) => {
        offered = room;
        if (!room || room.firstChild) return;
        const entry = document.createElement("button");
        entry.textContent = "Message à l'assistant";
        room.append(entry);
      },
    };
    render(<AssistantDockContext.Provider value={dock}><Shell><Screen /></Shell></AssistantDockContext.Provider>);
    expect(offered).toBeNull();

    screen.getByRole("button", { name: "Envoyer au devis" }).focus();
    await user.keyboard("m");
    expect(toggle()).toHaveAccessibleName("Afficher l'interface");

    const entry = screen.getByRole("button", { name: "Message à l'assistant" });
    expect(entry).toBeVisible();
    entry.focus();
    await user.keyboard("m");
    expect(toggle()).toHaveAccessibleName("Plan seul");
    // The room leaves with « Plan seul » (the dashboard's assistant moves the focus to the status bar's entry).
    expect(offered).toBeNull();
    expect(entry).not.toBeInTheDocument();
  });

  it("moves the focus to the toggle when the part holding it leaves", async () => {
    const user = userEvent.setup();
    render(<Shell><Screen /></Shell>);
    screen.getByRole("button", { name: "Voir la preuve" }).focus();
    await user.keyboard("m");
    expect(toggle()).toHaveFocus();
    expect(toggle()).toHaveAccessibleName("Afficher l'interface");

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
    expect(toggle()).toHaveAccessibleName("Plan seul");
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeInTheDocument();

    await user.click(toggle());
    rerender(<Shell><p>Liste des affaires</p></Shell>);
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeInTheDocument();
    expect(screen.getByRole("contentinfo", { name: "Barre d’état" })).toBeInTheDocument();
  });

  // The second review of the frame: the choice outlived the plan, and « Plan seul » came back by itself with the next one.
  it("drops the choice when the screen stops offering it, so it never comes back by itself", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Shell><Screen planOnly /></Shell>);
    await user.click(toggle());
    expect(toggle()).toHaveAccessibleName("Afficher l'interface");
    rerender(<Shell><Screen planOnly={false} /></Shell>);
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeInTheDocument();
    rerender(<Shell><Screen planOnly /></Shell>);
    expect(toggle()).toHaveAccessibleName("Plan seul");
    expect(screen.getByRole("region", { name: "Postes" })).toBeInTheDocument();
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
