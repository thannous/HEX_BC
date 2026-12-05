import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ExternalLink } from "lucide-react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  measureWorkspaceFreeArea,
  useWorkspaceToolSheet,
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

// A tool's own panel (no WorkspacePanel) whose task waits for a gesture on the plan: folded by another sheet, it hid the
// task's instruction while the plan still waited for the gesture.
describe("useWorkspaceToolSheet under 64rem", () => {
  function ToolPanel({ armed }: { armed: boolean }) {
    const [open, setOpen] = React.useState(false);
    useWorkspaceToolSheet(open, () => setOpen(false), armed);
    return <>
      <button type="button" onClick={() => setOpen(true)}>Ouvrir les repères</button>
      <section aria-label="Repères" hidden={!open}>{armed ? "Tracez un rectangle." : "repères"}</section>
    </>;
  }
  const screenWith = (armed: boolean) => <Workspace canvasLabel="Plan" canvas={null} start={<ToolPanel armed={armed} />}
    end={<WorkspacePanel title="Détail">fiche</WorkspacePanel>} />;

  it("is folded by another sheet while nothing of it is armed, and held beside it while a task of it waits", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 375, 800));
    const user = userEvent.setup();
    const { rerender } = render(screenWith(false));
    const detail = () => screen.getByRole("button", { name: "Détail" });
    const marks = () => document.querySelector<HTMLElement>("section[aria-label='Repères']");
    await user.click(screen.getByRole("button", { name: "Ouvrir les repères" }));
    expect(marks()).toBeVisible();
    await user.click(detail());
    expect(detail()).toHaveAttribute("aria-expanded", "true");
    expect(marks()).not.toBeVisible();

    // Armed: it opens beside the sheet shown without folding it, and another sheet opening leaves it.
    rerender(screenWith(true));
    await user.click(screen.getByRole("button", { name: "Ouvrir les repères" }));
    expect(marks()).toBeVisible();
    expect(detail()).toHaveAttribute("aria-expanded", "true");
    await user.click(detail());
    await user.click(detail());
    expect(detail()).toHaveAttribute("aria-expanded", "true");
    expect(marks()).toBeVisible();
  });
});

// The second review of the tool frame: a fold the frame made to keep one sheet open was told to the screen as the
// member's own choice, so the panel stayed folded once the tablet turned back to landscape.
describe("Workspace sheets as the workspace turns", () => {
  /** A tablet: the workspace as wide as `width.current`, and its resize observers told when it turns. */
  function tablet(width: { current: number }) {
    const observers: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { observers.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, width.current, 800));
    return (next: number) => {
      width.current = next;
      act(() => observers.forEach((notify) => notify()));
    };
  }

  /** A screen that keeps its panels' state itself, as the targeted review does. */
  function Screen({ choices }: Readonly<{ choices: Array<[string, boolean, boolean]> }>) {
    const [open, setOpen] = React.useState<Record<string, boolean>>({ Lignes: true, Décision: true });
    return (
      <Workspace canvasLabel="Plan" canvas={null}
        start={<WorkspacePanel title="Lignes" collapsed={!open.Lignes}
          onCollapsedChange={(folded, change) => { choices.push(["Lignes", folded, change?.byFrame ?? false]); setOpen((current) => ({ ...current, Lignes: !folded })); }}>
          <button type="button">Ligne 1</button>
        </WorkspacePanel>}
        end={<WorkspacePanel title="Décision" collapsed={!open.Décision}
          onCollapsedChange={(folded, change) => { choices.push(["Décision", folded, change?.byFrame ?? false]); setOpen((current) => ({ ...current, Décision: !folded })); }}>
          <button type="button">Retenir</button>
        </WorkspacePanel>} />
    );
  }

  afterEach(() => vi.unstubAllGlobals());

  it("keeps open the sheet used last as it turns narrow, and opens again what it folded once it turns wide", () => {
    const turn = tablet({ current: 1180 });
    const choices: Array<[string, boolean, boolean]> = [];
    render(<Screen choices={choices} />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    // The member works in « Lignes » last, though « Décision » comes after it in the frame.
    fireEvent.focus(screen.getByRole("button", { name: "Ligne 1" }));

    turn(820);
    expect(toggle("Lignes")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Décision")).toHaveAttribute("aria-expanded", "false");
    // The screen is told, as the frame's fold, not the member's choice: its state stays the one truth.
    expect(choices).toEqual([["Décision", true, true]]);

    turn(1180);
    expect(toggle("Lignes")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Décision")).toHaveAttribute("aria-expanded", "true");
  });

  it("keeps the member's own fold when the workspace turns wide, and opening a sheet folds the other", async () => {
    const turn = tablet({ current: 820 });
    const user = userEvent.setup();
    const choices: Array<[string, boolean, boolean]> = [];
    render(<Screen choices={choices} />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Lignes"));
    expect(toggle("Lignes")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Décision")).toHaveAttribute("aria-expanded", "false");
    // The member folds « Lignes » themself.
    await user.click(toggle("Lignes"));
    expect(choices).toContainEqual(["Lignes", true, false]);

    turn(1180);
    expect(toggle("Lignes")).toHaveAttribute("aria-expanded", "false");
    expect(toggle("Décision")).toHaveAttribute("aria-expanded", "true");
  });

  it("brings back the sheet it folded once the member folds the one opened over it, so the plan stays where it was", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    render(<Workspace canvasLabel="Plan" canvas={null}
      start={<><WorkspacePanel title="Postes">postes</WorkspacePanel><WorkspacePanel title="Réglages">réglages</WorkspacePanel></>}
      end={<WorkspacePanel title="Poste">poste</WorkspacePanel>} />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Postes"));
    await user.click(toggle("Réglages"));
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle("Réglages"));
    expect(toggle("Réglages")).toHaveAttribute("aria-expanded", "false");
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Poste")).toHaveAttribute("aria-expanded", "false");
  });

  // The second review of the merged frame, 1: the screen « opened » a panel the frame had folded and nothing changed.
  it("opens again a panel the frame folded when its screen opens it, the screen's state being the truth", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    function Review() {
      // As the targeted review keeps its panels: the frame's folds apart from the member's choices.
      const [open, setOpen] = React.useState({ lignes: false, decision: false });
      const [frameFolds, setFrameFolds] = React.useState<string[]>([]);
      const set = (panel: "lignes" | "decision", value: boolean, change?: { byFrame: boolean }) => {
        if (change?.byFrame) { setFrameFolds((current) => value ? current.filter((name) => name !== panel) : [...current, panel]); return; }
        setFrameFolds((current) => current.filter((name) => name !== panel));
        setOpen((current) => ({ ...current, [panel]: value }));
      };
      const shown = (panel: "lignes" | "decision") => open[panel] && !frameFolds.includes(panel);
      return <>
        <Workspace canvasLabel="Plan" canvas={null}
          start={<WorkspacePanel title="Lignes à revoir" collapsed={!shown("lignes")} onCollapsedChange={(c, change) => set("lignes", !c, change)}>
            <button type="button" onClick={() => set("decision", true)}>Ligne A</button>
            <button type="button" onClick={() => set("decision", true)}>Ligne B</button>
          </WorkspacePanel>}
          end={<WorkspacePanel title="Décision" collapsed={!shown("decision")} onCollapsedChange={(c, change) => set("decision", !c, change)}>
            <input aria-label="Quantité retenue" />
          </WorkspacePanel>} />
      </>;
    }
    render(<Review />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Lignes à revoir"));
    await user.click(screen.getByRole("button", { name: "Ligne A" }));
    expect(toggle("Décision")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Lignes à revoir")).toHaveAttribute("aria-expanded", "false");
    // Folded under the member's focus (the line pressed): the focus is on the panel's heading, not on the page.
    expect(toggle("Lignes à revoir")).toHaveFocus();
    await user.click(toggle("Lignes à revoir"));
    expect(toggle("Décision")).toHaveAttribute("aria-expanded", "false");
    await user.click(screen.getByRole("button", { name: "Ligne B" }));
    expect(toggle("Décision")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("textbox", { name: "Quantité retenue" })).toBeVisible();
  });

  // 2: a trace holds its panel open while the frame had folded it.
  it("opens a panel that becomes held open, whatever folded it, and applies the rule again once the hold ends", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    function Atelier({ tracing }: Readonly<{ tracing: boolean }>) {
      const [open, setOpen] = React.useState({ reglages: false, poste: false });
      const set = (panel: "reglages" | "poste", value: boolean) => setOpen((current) => ({ ...current, [panel]: value }));
      return <Workspace canvasLabel="Plan" canvas={null}
        start={<WorkspacePanel title="Réglages et preuves" collapsed={tracing ? false : !open.reglages}
          locked={tracing ? "Indisponible pendant le suivi de conduite." : undefined}
          onCollapsedChange={(c, change) => { if (!tracing || change?.byFrame) set("reglages", !c); }}>suivi</WorkspacePanel>}
        end={<WorkspacePanel title="Poste" collapsed={!open.poste} onCollapsedChange={(c) => set("poste", !c)}>poste</WorkspacePanel>} />;
    }
    const { rerender } = render(<Atelier tracing={false} />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Réglages et preuves"));
    await user.click(toggle("Poste"));
    expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "false");
    rerender(<Atelier tracing />);
    expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("suivi")).toBeVisible();
    // 5: the hold ends; one sheet again, the one used last (the trace's).
    rerender(<Atelier tracing={false} />);
    expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Poste")).toHaveAttribute("aria-expanded", "false");
  });

  // 3 and 4: what the frame closed brings nothing back; what leaves the page brings back what it folded.
  it("brings back what a sheet folded when it leaves the page, and nothing when the frame closed it", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    const opened: string[] = [];
    function Tool({ open, close }: Readonly<{ open: boolean; close: () => void }>) {
      useWorkspaceToolSheet(open, close);
      return open ? <section aria-label="Comptage">marques</section> : null;
    }
    function Screen({ inspector }: Readonly<{ inspector: boolean }>) {
      const [counting, setCounting] = React.useState(false);
      const [postes, setPostes] = React.useState(false);
      return <Workspace canvasLabel="Plan" canvas={null}
        start={<>
          <WorkspacePanel title="Postes" collapsed={!postes}
            onCollapsedChange={(c) => { if (!c) opened.push("Postes"); setPostes(!c); }}>postes</WorkspacePanel>
          <Tool open={counting} close={() => setCounting(false)} />
          <button type="button" onClick={() => setCounting(true)}>Compter</button>
        </>}
        end={inspector ? <WorkspacePanel title="Élément sélectionné" collapsed={false}>inspecteur</WorkspacePanel> : null} />;
    }
    const { rerender } = render(<Screen inspector={false} />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Postes"));
    rerender(<Screen inspector />);
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "false");
    // The inspector leaves the page (Escape, the selection cleared): « Postes » is back.
    rerender(<Screen inspector={false} />);
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "true");

    // The tool sheet opens (« Postes » folds), then a panel opens and the frame closes the tool sheet: « Postes » stays
    // folded behind the panel the member opened, with no commit where it shows.
    await user.click(screen.getByRole("button", { name: "Compter" }));
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "false");
    opened.length = 0;
    rerender(<Screen inspector />);
    expect(screen.queryByRole("region", { name: "Comptage" })).not.toBeInTheDocument();
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "false");
    expect(opened).toEqual([]);
  });

  it("never saves a fold of the frame as the member's choice in the browser", async () => {
    const turn = tablet({ current: 820 });
    const user = userEvent.setup();
    render(<Workspace canvasLabel="Plan" canvas={null}
      start={<WorkspacePanel title="Calques" persistKey="essai.calques">calques</WorkspacePanel>}
      end={<WorkspacePanel title="Résultats" persistKey="essai.resultats">résultats</WorkspacePanel>} />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Calques"));
    await user.click(toggle("Résultats"));
    expect(toggle("Calques")).toHaveAttribute("aria-expanded", "false");
    expect(window.localStorage.getItem("workspace-panel-collapsed:essai.calques")).toBe("false");

    turn(1180);
    expect(toggle("Calques")).toHaveAttribute("aria-expanded", "true");
    window.localStorage.clear();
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
