import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ExternalLink } from "lucide-react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  measureWorkspaceFreeArea,
  useWorkspacePanel,
  useWorkspacePanels,
  useWorkspacePanelState,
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
    function Frame() {
      const panels = useWorkspacePanels(["suivi"], { suivi: true });
      return <Workspace canvasLabel="Plan" canvas={null}
        start={<><WorkspacePanel title="Lignes">liste</WorkspacePanel>
          <WorkspacePanel title="Suivi" control={panels.control("suivi")} locked="Suivi en cours.">étapes</WorkspacePanel></>}
        end={<WorkspacePanel title="Détail">fiche</WorkspacePanel>} />;
    }
    render(<Frame />);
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

describe("the tools' cards (aboveSheets)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keep what is typed in them when the frame crosses 64rem, both ways", async () => {
    const turn = tablet({ current: 1280 });
    const user = userEvent.setup();
    render(<Workspace canvasLabel="Plan" canvas={null} aboveSheets={<input aria-label="Longueur réelle" />} bottom={<p>Outils</p>} />);
    const length = () => screen.getByRole("textbox", { name: "Longueur réelle" });
    await user.type(length(), "12,40");
    for (const [width, narrow] of [[820, true], [1280, false]] as const) {
      turn(width);
      expect(document.querySelector("[data-workspace]")!.hasAttribute("data-workspace-narrow")).toBe(narrow);
      expect(length()).toHaveValue("12,40");
    }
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
  const marks = () => document.querySelector<HTMLElement>("section[aria-label='Repères']");
  afterEach(() => vi.unstubAllGlobals());

  it("is folded by another sheet while nothing of it is armed, and held beside it while a task of it waits", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 375, 800));
    const user = userEvent.setup();
    const { rerender } = render(screenWith(false));
    const detail = () => screen.getByRole("button", { name: "Détail" });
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

  // The frame's third review, D: the member touched « Poste » while the marks waited for a rectangle; when the rectangle
  // was drawn, « Poste » counted as used later and the frame shut the marks just as they showed the result.
  it("stays the sheet shown when its task ends, though the member touched another sheet meanwhile", async () => {
    tablet({ current: 375 });
    const user = userEvent.setup();
    const { rerender } = render(screenWith(true));
    await user.click(screen.getByRole("button", { name: "Ouvrir les repères" }));
    const detail = screen.getByRole("button", { name: "Détail" });
    await user.click(detail);
    expect(detail).toHaveAttribute("aria-expanded", "true");
    fireEvent.focus(screen.getByText("fiche"));
    // The rectangle is drawn: the task ends, its result shows in the marks' panel.
    rerender(screenWith(false));
    expect(marks()).toBeVisible();
    expect(detail).toHaveAttribute("aria-expanded", "false");
  });
});

// The second and third reviews of the tool frame: a fold the frame made to keep one sheet open is the frame's, never the
// member's choice, and it never outlives the frame that made it.
describe("Workspace sheets as the workspace turns", () => {
  /** A screen that controls its panels through the kit, as the targeted review does. */
  function Screen() {
    const panels = useWorkspacePanels(["lignes", "decision"], { lignes: true, decision: true });
    return (
      <>
        <Workspace canvasLabel="Plan" canvas={null}
          start={<WorkspacePanel title="Lignes" control={panels.control("lignes")}><button type="button">Ligne 1</button></WorkspacePanel>}
          end={<WorkspacePanel title="Décision" control={panels.control("decision")}><button type="button">Retenir</button></WorkspacePanel>} />
        <output aria-label="Ouverts">{`${panels.open.lignes} ${panels.open.decision}`}</output>
      </>
    );
  }
  /** What the screen knows of its panels' open state. */
  const known = () => screen.getByRole("status", { name: "Ouverts" }).textContent;

  afterEach(() => vi.unstubAllGlobals());

  it("keeps open the sheet used last as it turns narrow, and opens again what it folded once it turns wide", () => {
    const turn = tablet({ current: 1180 });
    render(<Screen />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    // The member works in « Lignes » last, though « Décision » comes after it in the frame.
    fireEvent.focus(screen.getByRole("button", { name: "Ligne 1" }));

    turn(820);
    expect(toggle("Lignes")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Décision")).toHaveAttribute("aria-expanded", "false");
    // The screen knows the one open state the panel shows.
    expect(known()).toBe("true false");

    turn(1180);
    expect(toggle("Lignes")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Décision")).toHaveAttribute("aria-expanded", "true");
    expect(known()).toBe("true true");
  });

  it("keeps the member's own fold when the workspace turns wide, and opening a sheet folds the other", async () => {
    const turn = tablet({ current: 820 });
    const user = userEvent.setup();
    render(<Screen />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Lignes"));
    await user.click(toggle("Lignes"));
    await user.click(toggle("Lignes"));
    expect(toggle("Lignes")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Décision")).toHaveAttribute("aria-expanded", "false");
    // The member folds « Lignes » themself.
    await user.click(toggle("Lignes"));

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

  it("opens again a panel the frame folded when its screen opens it, the screen's state being the truth", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    function Review() {
      const panels = useWorkspacePanels(["lignes", "decision"], { lignes: false, decision: false });
      return <Workspace canvasLabel="Plan" canvas={null}
        start={<WorkspacePanel title="Lignes à revoir" control={panels.control("lignes")}>
          <button type="button" onClick={() => panels.set("decision", true)}>Ligne A</button>
          <button type="button" onClick={() => panels.set("decision", true)}>Ligne B</button>
        </WorkspacePanel>}
        end={<WorkspacePanel title="Décision" control={panels.control("decision")}><input aria-label="Quantité retenue" /></WorkspacePanel>} />;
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

  /** The workshop's trace: it holds « Réglages et preuves » open while it goes. */
  function Atelier({ tracing }: Readonly<{ tracing: boolean }>) {
    const panels = useWorkspacePanels(["reglages", "poste"], { reglages: false, poste: false });
    return <Workspace canvasLabel="Plan" canvas={null}
      start={<WorkspacePanel title="Réglages et preuves" control={panels.control("reglages", tracing ? true : undefined)}
        locked={tracing ? "Indisponible pendant le suivi de conduite." : undefined}>suivi</WorkspacePanel>}
      end={<WorkspacePanel title="Poste" control={panels.control("poste")}>poste</WorkspacePanel>} />;
  }

  it("opens a panel that becomes held open, whatever folded it, and applies the rule again once the hold ends", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    const { rerender } = render(<Atelier tracing={false} />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Réglages et preuves"));
    await user.click(toggle("Poste"));
    expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "false");
    rerender(<Atelier tracing />);
    expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("suivi")).toBeVisible();
    // The hold ends; one sheet again, the one used last (the trace's).
    rerender(<Atelier tracing={false} />);
    expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Poste")).toHaveAttribute("aria-expanded", "false");
  });

  // C: under StrictMode (every dev session) the frame believed its sheets gone from the page after the second mount, and
  // a hold that started or ended gave back the sheet folded for it. Dev and production must behave alike.
  it("behaves the same under StrictMode: a trace starting over a folded « Poste » leaves it folded", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    for (const strict of [false, true]) {
      const frame = (tracing: boolean) => strict ? <React.StrictMode><Atelier tracing={tracing} /></React.StrictMode>
        : <Atelier tracing={tracing} />;
      const { rerender, unmount } = render(frame(false));
      const toggle = (name: string) => screen.getByRole("button", { name });
      await user.click(toggle("Poste"));
      await user.click(toggle("Réglages et preuves"));
      expect(toggle("Poste")).toHaveAttribute("aria-expanded", "false");
      rerender(frame(true));
      expect(toggle("Poste"), strict ? "StrictMode" : "plain").toHaveAttribute("aria-expanded", "false");
      expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "true");
      rerender(frame(false));
      expect(toggle("Réglages et preuves"), strict ? "StrictMode" : "plain").toHaveAttribute("aria-expanded", "true");
      expect(toggle("Poste")).toHaveAttribute("aria-expanded", "false");
      unmount();
    }
  });

  // A: the viewer mounted again (another sheet of the plan) left the screen with the old frame's fold: « Postes » stayed
  // folded when « Poste » closed, and when the tablet turned to landscape.
  it("ends its folds with it when the frame leaves: the screen is told, and a new frame starts from the choices", async () => {
    const turn = tablet({ current: 820 });
    const user = userEvent.setup();
    function Workshop({ sheet }: Readonly<{ sheet: string }>) {
      const panels = useWorkspacePanels(["postes", "poste"], { postes: false, poste: false });
      return <>
        <Workspace key={sheet} canvasLabel={sheet} canvas={null}
          start={<WorkspacePanel title="Postes" control={panels.control("postes")}>postes</WorkspacePanel>}
          end={<WorkspacePanel title="Poste" control={panels.control("poste")}>poste</WorkspacePanel>} />
        <output aria-label="Ouverts">{`${panels.open.postes} ${panels.open.poste}`}</output>
      </>;
    }
    const { rerender } = render(<Workshop sheet="Feuille 1" />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Postes"));
    await user.click(toggle("Poste"));
    expect(known()).toBe("false true");
    // Another sheet of the post: the viewer and its frame are mounted again.
    rerender(<Workshop sheet="Feuille 2" />);
    await user.click(toggle("Poste"));
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "true");
    turn(1180);
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "true");
  });

  // Fifth review: mounted again (another post, another sheet of the plan), the frame kept open the sheet last in tree order,
  // not the one the member was working in: a post picked from « Postes » left « Poste » open in its place.
  it("keeps open the sheet used last when its frame is mounted again, whichever comes first in the tree", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    function Workshop({ sheet }: Readonly<{ sheet: string }>) {
      const panels = useWorkspacePanels(["postes", "poste"], { postes: false, poste: false });
      return <Workspace key={sheet} canvasLabel={sheet} canvas={null}
        start={<WorkspacePanel title="Postes" control={panels.control("postes")}>postes</WorkspacePanel>}
        end={<WorkspacePanel title="Poste" control={panels.control("poste")}>poste</WorkspacePanel>} />;
    }
    const toggle = (name: string) => screen.getByRole("button", { name });
    for (const strict of [false, true]) {
      const frame = (sheet: string) => strict ? <React.StrictMode><Workshop sheet={sheet} /></React.StrictMode>
        : <Workshop sheet={sheet} />;
      for (const [first, last] of [["Poste", "Postes"], ["Postes", "Poste"]] as const) {
        const why = `${last} used last${strict ? ", StrictMode" : ""}`;
        const { rerender, unmount } = render(frame("Feuille 1"));
        await user.click(toggle(first));
        await user.click(toggle(last));
        expect(toggle(first), why).toHaveAttribute("aria-expanded", "false");
        rerender(frame("Feuille 2"));
        expect(toggle(last), why).toHaveAttribute("aria-expanded", "true");
        expect(toggle(first), why).toHaveAttribute("aria-expanded", "false");
        // A press inside the folded one's place makes it the sheet used last: it is the one a third frame keeps.
        await user.click(toggle(first));
        rerender(frame("Feuille 3"));
        expect(toggle(first), why).toHaveAttribute("aria-expanded", "true");
        expect(toggle(last), why).toHaveAttribute("aria-expanded", "false");
        unmount();
      }
    }
  });

  // Sixth review: the workshop's « Réseaux » and « Réglages et preuves » mount only once the plan's reading has answered,
  // into a frame already on the page; taken for a use as they arrived, the settings a trace had opened folded « Postes »
  // under the member's focus after every post picked there.
  it("keeps the sheet in use open, and the focus in it, when a panel opened before mounts late in a new frame", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    function Workshop({ sheet, read }: Readonly<{ sheet: string; read: boolean }>) {
      const panels = useWorkspacePanels(["postes", "reglages", "reseaux"], { postes: false, reglages: false, reseaux: true });
      return <Workspace key={sheet} canvasLabel={sheet} canvas={null}
        start={<>
          <WorkspacePanel title="Postes" control={panels.control("postes")}><button type="button">Poste fictif</button></WorkspacePanel>
          {read && <WorkspacePanel title="Réglages" control={panels.control("reglages")}>
            <button type="button" onClick={() => panels.set("reglages", true)}>Suivre une conduite</button>
          </WorkspacePanel>}
          {read && <WorkspacePanel title="Réseaux" control={panels.control("reseaux")}>réseaux</WorkspacePanel>}
        </>} />;
    }
    const toggle = (name: string) => screen.getByRole("button", { name });
    for (const strict of [false, true]) {
      const frame = (sheet: string, read: boolean) => strict
        ? <React.StrictMode><Workshop sheet={sheet} read={read} /></React.StrictMode> : <Workshop sheet={sheet} read={read} />;
      const why = strict ? "StrictMode" : "plain";
      const { rerender, unmount } = render(frame("Feuille 1", true));
      // A trace opens the settings (the screen's ask), then the member opens « Postes »: the settings fold.
      await user.click(toggle("Réglages"));
      await user.click(screen.getByRole("button", { name: "Suivre une conduite" }));
      await user.click(toggle("Postes"));
      expect(toggle("Réglages"), why).toHaveAttribute("aria-expanded", "false");
      // A post picked: the frame is mounted again before the reading answers, the member's focus in « Postes ».
      rerender(frame("Feuille 2", false));
      screen.getByRole("button", { name: "Poste fictif" }).focus();
      rerender(frame("Feuille 2", true));
      expect(toggle("Postes"), why).toHaveAttribute("aria-expanded", "true");
      // The settings, chosen open and used before, and « Réseaux », open by default and never used, both fold.
      expect(toggle("Réglages"), why).toHaveAttribute("aria-expanded", "false");
      expect(toggle("Réseaux"), why).toHaveAttribute("aria-expanded", "false");
      expect(screen.getByRole("button", { name: "Poste fictif" }), why).toHaveFocus();
      unmount();
    }
  });

  // Sixth review: folded under the member's focus, a panel got the focus on its heading's button, which counted as a use:
  // it out-ranked the sheet it was folded for in the next frame.
  it("does not count the focus the frame moves to a folded panel's heading as a use", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    function Workshop({ sheet }: Readonly<{ sheet: string }>) {
      const panels = useWorkspacePanels(["postes", "poste"], { postes: false, poste: false });
      return <Workspace key={sheet} canvasLabel={sheet} canvas={null}
        start={<WorkspacePanel title="Postes" control={panels.control("postes")}><button type="button">Dans la liste</button></WorkspacePanel>}
        end={<>
          <WorkspacePanel title="Poste" control={panels.control("poste")}>poste</WorkspacePanel>
          <button type="button" onClick={() => panels.set("poste", true)}>Ouvrir le poste</button>
        </>} />;
    }
    const toggle = (name: string) => screen.getByRole("button", { name });
    const { rerender } = render(<Workshop sheet="Feuille 1" />);
    await user.click(toggle("Postes"));
    screen.getByRole("button", { name: "Dans la liste" }).focus();
    // The screen opens « Poste »: « Postes » folds under the focus, which goes to its heading.
    act(() => screen.getByRole("button", { name: "Ouvrir le poste" }).click());
    expect(toggle("Postes")).toHaveFocus();
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "false");
    rerender(<Workshop sheet="Feuille 2" />);
    expect(toggle("Poste")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps the order of use of saved panels without a screen across a frame mounted again", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    window.localStorage.clear();
    const Frame = ({ sheet }: Readonly<{ sheet: string }>) => <Workspace key={sheet} canvasLabel={sheet} canvas={null}
      start={<WorkspacePanel title="Calques" persistKey="essai-ordre-calques">calques</WorkspacePanel>}
      end={<WorkspacePanel title="Propriétés" persistKey="essai-ordre-proprietes">propriétés</WorkspacePanel>} />;
    const toggle = (name: string) => screen.getByRole("button", { name });
    const { rerender } = render(<Frame sheet="Feuille 1" />);
    await user.click(toggle("Propriétés"));
    await user.click(toggle("Calques"));
    expect(toggle("Propriétés")).toHaveAttribute("aria-expanded", "false");
    rerender(<Frame sheet="Feuille 2" />);
    expect(toggle("Calques")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Propriétés")).toHaveAttribute("aria-expanded", "false");
    window.localStorage.clear();
  });

  // A again: a folded panel that leaves the page (« Réseaux » while the source PDF shows) takes its fold with it.
  it("tells the screen when a panel it folded leaves the page", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    function Viewer({ planShown }: Readonly<{ planShown: boolean }>) {
      const panels = useWorkspacePanels(["reseaux", "poste"], { reseaux: false, poste: false });
      return <>
        <Workspace canvasLabel="Plan" canvas={null}
          start={planShown ? <WorkspacePanel title="Réseaux" control={panels.control("reseaux")}>réseaux</WorkspacePanel> : null}
          end={<WorkspacePanel title="Poste" control={panels.control("poste")}>poste</WorkspacePanel>} />
        <output aria-label="Ouverts">{`${panels.open.reseaux} ${panels.open.poste}`}</output>
      </>;
    }
    const { rerender } = render(<Viewer planShown />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Réseaux"));
    await user.click(toggle("Poste"));
    expect(known()).toBe("false true");
    rerender(<Viewer planShown={false} />);
    expect(known()).toBe("true true");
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
    // The inspector of a selection, asked open as it is created (as AtelierInspector).
    function Inspector() {
      const inspector = useWorkspacePanels(["inspecteur"], {}, { inspecteur: true });
      return <WorkspacePanel title="Élément sélectionné" control={inspector.control("inspecteur")}>inspecteur</WorkspacePanel>;
    }
    function ScreenWithTool({ inspector }: Readonly<{ inspector: boolean }>) {
      const [counting, setCounting] = React.useState(false);
      const panels = useWorkspacePanels(["postes"], { postes: false });
      const postes = panels.control("postes");
      if (postes.choice && !postes.frameFolded && !opened.includes("shown")) opened.push("shown");
      return <Workspace canvasLabel="Plan" canvas={null}
        start={<>
          <WorkspacePanel title="Postes" control={postes}>postes</WorkspacePanel>
          <Tool open={counting} close={() => setCounting(false)} />
          <button type="button" onClick={() => setCounting(true)}>Compter</button>
        </>}
        end={inspector ? <Inspector /> : null} />;
    }
    const { rerender } = render(<ScreenWithTool inspector={false} />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Postes"));
    rerender(<ScreenWithTool inspector />);
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "false");
    // The inspector leaves the page (Escape, the selection cleared): « Postes » is back.
    rerender(<ScreenWithTool inspector={false} />);
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "true");

    // The tool sheet opens (« Postes » folds), then a panel opens and the frame closes the tool sheet: « Postes » stays
    // folded behind the panel the member opened, with no commit where it shows.
    await user.click(screen.getByRole("button", { name: "Compter" }));
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "false");
    opened.length = 0;
    rerender(<ScreenWithTool inspector />);
    expect(screen.queryByRole("region", { name: "Comptage" })).not.toBeInTheDocument();
    expect(toggle("Postes")).toHaveAttribute("aria-expanded", "false");
    expect(opened).toEqual([]);
  });

  // The frame's fourth review: a panel whose choice lives in a shared state, asked open from elsewhere on the screen
  // while the frame had folded it, stayed folded.
  it("hears every ask to open a panel whose choice a shared state keeps, from wherever on the screen", async () => {
    tablet({ current: 820 });
    const user = userEvent.setup();
    function Shared() {
      const marks = useWorkspacePanelState(true);
      const control = useWorkspacePanel(marks);
      return <>
        <Workspace canvasLabel="Plan" canvas={null}
          start={<WorkspacePanel title="Comptage" control={control}>marques</WorkspacePanel>}
          end={<WorkspacePanel title="Poste">poste</WorkspacePanel>} />
        <button type="button" onClick={() => marks.set(true)}>Chercher le symbole</button>
      </>;
    }
    render(<Shared />);
    const toggle = (name: string) => screen.getByRole("button", { name });
    await user.click(toggle("Poste"));
    expect(toggle("Comptage")).toHaveAttribute("aria-expanded", "false");
    await user.click(screen.getByRole("button", { name: "Chercher le symbole" }));
    expect(toggle("Comptage")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Poste")).toHaveAttribute("aria-expanded", "false");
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
  it("only keeps an icon in place of words for an action with a compact label", () => {
    render(
      <WorkspaceToolbar label="Verdict">
        <WorkspaceToolAction icon={<ExternalLink />} compactLabel onClick={() => {}}>Ouvrir</WorkspaceToolAction>
        <WorkspaceToolAction onClick={() => {}}>Annuler</WorkspaceToolAction>
      </WorkspaceToolbar>,
    );
    const compact = screen.getByRole("button", { name: "Ouvrir" });
    expect(compact).toHaveAttribute("data-compact-label");
    expect(compact.querySelector("[data-tool-text]")).toHaveTextContent("Ouvrir");
    expect(screen.getByRole("button", { name: "Annuler" })).not.toHaveAttribute("data-compact-label");
  });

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
