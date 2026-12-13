import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ClipboardList, Hand, ListChecks, Maximize, PenLine } from "lucide-react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  useWorkspacePanels, Workspace, WorkspacePanel, WorkspaceRail, WorkspaceRailGroup, WorkspaceRailWindow, WorkspaceToolbar,
  WorkspaceToolButton,
} from "@/components/workspace";

// A fictional affaire's screen with rails: the plan's tools along the start edge, its two windows' buttons along the end.
const WINDOWS = ["postes", "poste"] as const;
// Each window's icon, one source for its rail button and its heading.
const ICONS = { postes: <ListChecks />, poste: <ClipboardList /> };

function Screen({ onNarrow }: Readonly<{ onNarrow?: (narrow: boolean) => void }>) {
  const [narrow, setNarrow] = React.useState(false);
  const panels = useWorkspacePanels(WINDOWS, narrow ? { postes: true } : { postes: false, poste: true });
  const [tool, setTool] = React.useState<"trace" | null>(null);
  const postes = (
    <WorkspacePanel key="postes" id="fenetre-postes" title="Postes" icon={ICONS.postes} control={panels.control("postes")}>
      <button type="button">Lavabo céramique</button>
    </WorkspacePanel>
  );
  const poste = (
    <WorkspacePanel key="poste" id="fenetre-poste" title="Poste" icon={ICONS.poste} control={panels.control("poste")}>
      <button type="button">Voir la preuve</button>
    </WorkspacePanel>
  );
  const toggle = (name: (typeof WINDOWS)[number]) => () => panels.set(name, panels.open[name] !== true);
  return (
    <Workspace canvasLabel="Plan" canvas={<button type="button">Zone du plan</button>}
      start={narrow ? postes : null} end={narrow ? [poste] : [postes, poste]}
      startRail={(
        <WorkspaceRail label="Outils du plan" foot={(
          <WorkspaceRailGroup label="Zoom du plan">
            <WorkspaceToolButton label="Ajuster" icon={<Maximize />} onClick={() => {}} />
          </WorkspaceRailGroup>
        )}>
          <WorkspaceRailGroup label="Outils">
            <WorkspaceToolButton label="Déplacer le plan" icon={<Hand />} pressed={tool === null} onClick={() => setTool(null)} />
            <WorkspaceToolButton label="Tracer une longueur" shortcut="l" icon={<PenLine />} pressed={tool === "trace"}
              onClick={() => setTool(tool === "trace" ? null : "trace")} />
          </WorkspaceRailGroup>
        </WorkspaceRail>
      )}
      endRail={(
        <WorkspaceRail label="Fenêtres">
          <WorkspaceRailGroup>
            <WorkspaceRailWindow label="Postes" icon={ICONS.postes} open={panels.open.postes === true} controls="fenetre-postes"
              onToggle={toggle("postes")} badge={2} attention detail="2 à décider" />
            <WorkspaceRailWindow label="Poste" icon={ICONS.poste} open={panels.open.poste === true} controls="fenetre-poste"
              onToggle={toggle("poste")} dot detail="À décider" />
          </WorkspaceRailGroup>
        </WorkspaceRail>
      )}
      onNarrowChange={(next) => { setNarrow(next); onNarrow?.(next); }}
      bottom={narrow ? (
        <WorkspaceToolbar label="Outils du plan">
          <WorkspaceToolButton label="Ajuster" icon={<Maximize />} onClick={() => {}} />
        </WorkspaceToolbar>
      ) : null} />
  );
}

const rail = (name: string) => screen.getByRole("toolbar", { name });
const windowButton = (name: string) => within(rail("Fenêtres")).getByRole("button", { name });
const slot = (name: string) => document.querySelector<HTMLElement>(`[data-workspace-slot="${name}"]`);
const paneOfFocus = () => document.activeElement?.closest<HTMLElement>("[data-workspace-pane]") ?? null;

/** A workspace narrower than 64rem: jsdom lays nothing out, so the frame is given the width it would measure. */
function narrowFrame() {
  const measure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-workspace") ? new DOMRect(0, 0, 800, 900) : measure.call(this);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Workspace without rails", () => {
  it("keeps its frame as it was: no frame around the overlay, folding headings, « Plan seul » beside the toolbar", () => {
    render(
      <Workspace canvasLabel="Plan" canvas={<div />}
        end={<WorkspacePanel title="Poste"><p>48,60 ml</p></WorkspacePanel>}
        bottom={<WorkspaceToolbar label="Outils du plan"><WorkspaceToolButton label="Ajuster" icon={<Maximize />} onClick={() => {}} /></WorkspaceToolbar>} />,
    );
    expect(document.querySelector("[data-workspace-frame]")).toBeNull();
    expect(document.querySelector("[data-workspace-overlay]")?.parentElement).toBe(document.querySelector("[data-workspace]"));
    expect(document.querySelector("[data-workspace-overlay]")).not.toHaveAttribute("data-workspace-rails");
    expect(slot("rail-start")).toBeNull();
    expect(slot("rail-end")).toBeNull();
    // The panel folds by its heading, and « Plan seul » stands in the corner beside the toolbar.
    expect(screen.getByRole("button", { name: "Poste" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("button", { name: "Fermer Poste" })).toBeNull();
    expect(screen.getByRole("button", { name: "Plan seul" }).closest("[data-workspace-corner]")).not.toBeNull();
    expect(screen.getByRole("toolbar", { name: "Outils du plan" })).not.toHaveAttribute("aria-orientation", "vertical");
    expect(document.querySelector('[data-workspace-slot="bottom"]')).toHaveAttribute("data-workspace-corners");
  });
});

describe("Workspace with rails, from 64rem", () => {
  it("lays two named vertical toolbars, each one tab stop moved by the arrows, with « Plan seul » at the foot of the start one", async () => {
    const user = userEvent.setup();
    render(<Screen />);
    for (const name of ["Outils du plan", "Fenêtres"]) {
      expect(rail(name)).toHaveAttribute("aria-orientation", "vertical");
      expect(rail(name)).toHaveAttribute("data-workspace-pane");
      expect(within(rail(name)).getAllByRole("button").filter((button) => button.tabIndex === 0)).toHaveLength(1);
    }
    expect(slot("rail-start")).toContainElement(rail("Outils du plan"));
    expect(slot("rail-end")).toContainElement(rail("Fenêtres"));
    // The armed tool is pressed; its key is in its tooltip and named for assistive technology.
    const move = within(rail("Outils du plan")).getByRole("button", { name: "Déplacer le plan" });
    const trace = within(rail("Outils du plan")).getByRole("button", { name: "Tracer une longueur" });
    expect(move).toHaveAttribute("aria-pressed", "true");
    expect(trace).toHaveAttribute("aria-pressed", "false");
    expect(trace).toHaveAttribute("aria-keyshortcuts", "L");
    move.focus();
    await user.keyboard("{ArrowDown}");
    expect(trace).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(trace).toHaveAttribute("aria-pressed", "true");
    expect(move).toHaveAttribute("aria-pressed", "false");
    // « Plan seul » is the last tool of the start rail, and no longer a corner of the bottom.
    const tools = within(rail("Outils du plan")).getAllByRole("button");
    expect(tools.at(-1)).toHaveAccessibleName("Plan seul");
    expect(document.querySelector("[data-workspace-corner]")).toBeNull();
    await user.keyboard("{End}");
    expect(tools.at(-1)).toHaveFocus();
  });

  it("opens only what the screen opens at first, each window disclosed by its rail button, closed without a trace", () => {
    render(<Screen />);
    expect(windowButton("Poste")).toHaveAttribute("aria-expanded", "true");
    expect(windowButton("Poste")).toHaveAttribute("aria-controls", "fenetre-poste");
    expect(windowButton("Postes")).toHaveAttribute("aria-expanded", "false");
    expect(windowButton("Postes")).toHaveAttribute("aria-controls", "fenetre-postes");
    // What a badge or a dot shows is said to assistive technology without renaming the button.
    expect(windowButton("Postes")).toHaveAccessibleDescription("2 à décider");
    expect(windowButton("Poste")).toHaveAccessibleDescription("À décider");
    expect(screen.getByRole("region", { name: "Poste" })).toBeVisible();
    // Closed, a window leaves the screen whole: no heading kept, and its only button is the rail's.
    expect(document.getElementById("fenetre-postes")).not.toBeVisible();
    expect(screen.queryByRole("region", { name: "Postes" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Postes" })).toEqual([windowButton("Postes")]);
    // A window's heading is a title with a cross, not a fold.
    expect(within(screen.getByRole("region", { name: "Poste" })).getByRole("heading", { name: "Poste" })).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Poste" })).queryByRole("button", { name: "Poste" })).toBeNull();
  });

  it("stacks the open windows in the rail's order, and closes one by its cross, the focus going back to its button", () => {
    render(<Screen />);
    fireEvent.click(windowButton("Postes"));
    expect(windowButton("Postes")).toHaveAttribute("aria-expanded", "true");
    const postes = screen.getByRole("region", { name: "Postes" });
    const poste = screen.getByRole("region", { name: "Poste" });
    expect(postes).toBeVisible();
    expect(poste).toBeVisible();
    expect(postes.parentElement).toBe(slot("end"));
    expect(postes.compareDocumentPosition(poste) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const close = within(postes).getByRole("button", { name: "Fermer Postes" });
    close.focus();
    fireEvent.click(close);
    expect(postes).not.toBeVisible();
    expect(windowButton("Postes")).toHaveAttribute("aria-expanded", "false");
    expect(windowButton("Postes")).toHaveFocus();
    // Closed from the rail while the focus is inside: the focus goes to the button too, never to a hidden part.
    const proof = within(poste).getByRole("button", { name: "Voir la preuve" });
    proof.focus();
    fireEvent.click(windowButton("Poste"));
    expect(poste).not.toBeVisible();
    expect(windowButton("Poste")).toHaveFocus();
  });

  it("keeps the start rail in « Plan seul », where the end rail and its windows leave and the focus leaves them", async () => {
    const user = userEvent.setup();
    render(<Screen />);
    within(screen.getByRole("region", { name: "Poste" })).getByRole("button", { name: "Voir la preuve" }).focus();
    await user.keyboard("m");
    expect(document.querySelector("[data-workspace]")).toHaveAttribute("data-plan-only");
    expect(slot("rail-end")).toHaveAttribute("hidden");
    expect(slot("end")).toHaveAttribute("hidden");
    expect(slot("rail-start")).not.toHaveAttribute("hidden");
    const back = within(rail("Outils du plan")).getByRole("button", { name: "Afficher l’interface" });
    expect(back).toHaveFocus();
    await user.click(back);
    expect(slot("rail-end")).not.toHaveAttribute("hidden");
    expect(screen.getByRole("region", { name: "Poste" })).toBeVisible();
  });

  it("cycles F6 through the plan, the tools' rail, the open windows and the windows' rail", async () => {
    const user = userEvent.setup();
    render(<Screen />);
    fireEvent.click(windowButton("Postes"));
    const order: Array<HTMLElement | null> = [];
    for (let step = 0; step < 5; step += 1) {
      await user.keyboard("{F6}");
      order.push(paneOfFocus());
    }
    expect(order).toEqual([
      screen.getByRole("region", { name: "Plan" }), rail("Outils du plan"), screen.getByRole("region", { name: "Postes" }),
      screen.getByRole("region", { name: "Poste" }), rail("Fenêtres"),
    ]);
    await user.keyboard("{F6}");
    expect(paneOfFocus()).toBe(screen.getByRole("region", { name: "Plan" }));
  });
});

describe("Workspace with rails, under 64rem", () => {
  it("shows no rail and changes nothing: the panels fold by their headings, the tools and « Plan seul » stay at the bottom", () => {
    narrowFrame();
    const onNarrow = vi.fn();
    render(<Screen onNarrow={onNarrow} />);
    expect(onNarrow).toHaveBeenLastCalledWith(true);
    expect(document.querySelector("[data-workspace]")).toHaveAttribute("data-workspace-narrow");
    expect(slot("rail-start")).toBeNull();
    expect(slot("rail-end")).toBeNull();
    expect(screen.queryByRole("toolbar", { name: "Fenêtres" })).toBeNull();
    expect(document.querySelector("[data-workspace-overlay]")).not.toHaveAttribute("data-workspace-rails");
    expect(rail("Outils du plan")).not.toHaveAttribute("aria-orientation", "vertical");
    expect(rail("Outils du plan").closest("[data-workspace-slot]")).toBe(slot("bottom"));
    // The panels are the columns' sheets again: a heading that folds, no cross.
    expect(screen.getByRole("button", { name: "Postes" })).toHaveAttribute("aria-expanded");
    expect(screen.getByRole("button", { name: "Poste" })).toHaveAttribute("aria-expanded");
    expect(screen.queryByRole("button", { name: /^Fermer / })).toBeNull();
    expect(screen.getByRole("region", { name: "Postes" }).parentElement).toBe(slot("start"));
    expect(screen.getByRole("button", { name: "Plan seul" }).closest("[data-workspace-corner]")).not.toBeNull();
    // The headings keep their titles alone, and a hover links nothing (there is no rail).
    // (Its fold's chevron stays: the window's icon, ClipboardList, does not.)
    expect(screen.getByRole("region", { name: "Poste" }).querySelector(".lucide-clipboard-list")).toBeNull();
    hoverablePointer();
    fireEvent.pointerEnter(screen.getByRole("region", { name: "Poste" }), { pointerType: "mouse" });
    expect(document.querySelector("[data-workspace-linked]")).toBeNull();
  });
});

/** A pointer that hovers, as a mouse reports it: jsdom answers no media query. */
function hoverablePointer() {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(hover: hover)", media: query, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }));
}

describe("Workspace with rails, a window and its button", () => {
  it("shows, before the window's title, the icon of its rail button, hidden from assistive technology", () => {
    render(<Screen />);
    const heading = screen.getByRole("heading", { name: "Poste" });
    const chip = heading.previousElementSibling as HTMLElement;
    expect(chip).toHaveAttribute("aria-hidden", "true");
    expect(chip.querySelector("svg")?.getAttribute("class")).toBe(windowButton("Poste").querySelector("svg")?.getAttribute("class"));
    expect(screen.getByRole("region", { name: "Poste" })).toHaveAccessibleName("Poste");
  });

  it("links an open window and its button while the pointer rests on one of them, and only then", () => {
    hoverablePointer();
    render(<Screen />);
    const poste = screen.getByRole("region", { name: "Poste" });
    const button = windowButton("Poste");
    const focused = document.activeElement;
    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    expect(poste).toHaveAttribute("data-workspace-linked");
    expect(button).toHaveAttribute("data-workspace-linked");
    expect(document.querySelectorAll("[data-workspace-linked]")).toHaveLength(2);
    fireEvent.pointerLeave(button, { pointerType: "mouse" });
    expect(document.querySelector("[data-workspace-linked]")).toBeNull();
    // From the window to its button.
    fireEvent.pointerEnter(poste, { pointerType: "mouse" });
    expect(button).toHaveAttribute("data-workspace-linked");
    expect(poste).toHaveAttribute("data-workspace-linked");
    fireEvent.pointerLeave(poste, { pointerType: "mouse" });
    expect(document.querySelector("[data-workspace-linked]")).toBeNull();
    // A closed window is not linked; nothing moves the focus.
    fireEvent.pointerEnter(windowButton("Postes"), { pointerType: "mouse" });
    expect(document.querySelector("[data-workspace-linked]")).toBeNull();
    expect(document.activeElement).toBe(focused);
  });

  it("ends the link when its window closes under a pointer that rests on its button", async () => {
    hoverablePointer();
    render(<Screen />);
    const button = windowButton("Poste");
    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    expect(button).toHaveAttribute("data-workspace-linked");
    // Pressed where it rests: the window closes, no pointer leaves.
    fireEvent.click(button);
    await waitFor(() => expect(document.querySelector("[data-workspace-linked]")).toBeNull());
  });

  it("links nothing for a pointer that does not hover", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, onchange: null,
      addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }));
    render(<Screen />);
    fireEvent.pointerEnter(windowButton("Poste"), { pointerType: "mouse" });
    fireEvent.pointerEnter(screen.getByRole("region", { name: "Poste" }), { pointerType: "mouse" });
    expect(document.querySelector("[data-workspace-linked]")).toBeNull();
  });

  it("finds the window of a button that names an element inside it", () => {
    hoverablePointer();
    render(
      <Workspace canvasLabel="Plan" canvas={<div />}
        end={<WorkspacePanel title="Mesures"><div id="contenu-mesures">2 tracés</div></WorkspacePanel>}
        endRail={<WorkspaceRail label="Fenêtres"><WorkspaceRailWindow label="Mesures" icon={<PenLine />} open controls="contenu-mesures"
          onToggle={() => {}} /></WorkspaceRail>} />,
    );
    const mesures = screen.getByRole("region", { name: "Mesures" });
    fireEvent.pointerEnter(windowButton("Mesures"), { pointerType: "mouse" });
    expect(mesures).toHaveAttribute("data-workspace-linked");
    fireEvent.pointerLeave(windowButton("Mesures"), { pointerType: "mouse" });
    fireEvent.pointerEnter(mesures, { pointerType: "mouse" });
    expect(windowButton("Mesures")).toHaveAttribute("data-workspace-linked");
  });
});

// Written with the fix (review of the rails): a frame hidden for a while measures a width of 0, and told the screen
// « wide » each time, so a screen under 64rem drew its rails and windows while nobody looked, then came back changed.
describe("Workspace, the width it tells the screen", () => {
  function resizes() {
    const observers: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { observers.push(callback); }
      observe() {}
      disconnect() {}
    });
    return () => act(() => observers.forEach((notify) => notify()));
  }
  const frameWidth = (width: number) => {
    const measure = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-workspace") ? new DOMRect(0, 0, width, 900) : measure.call(this);
    });
  };

  it("says nothing of a frame hidden after a first measure: the screen keeps the layout it had", () => {
    const resized = resizes();
    frameWidth(800);
    const onNarrow = vi.fn();
    render(<Screen onNarrow={onNarrow} />);
    expect(onNarrow.mock.calls).toEqual([[true]]);
    // Hidden (a tab of the page, a parent folded): no width to read.
    vi.restoreAllMocks();
    frameWidth(0);
    resized();
    expect(onNarrow.mock.calls).toEqual([[true]]);
    expect(document.querySelector("[data-workspace]")).toHaveAttribute("data-workspace-narrow");
    expect(screen.queryByRole("toolbar", { name: "Fenêtres" })).toBeNull();
    // Shown again, wider: told then.
    vi.restoreAllMocks();
    frameWidth(1440);
    resized();
    expect(onNarrow.mock.calls).toEqual([[true], [false]]);
    expect(rail("Fenêtres")).toBeVisible();
    // And hidden again from the wide layout: nothing said either.
    vi.restoreAllMocks();
    frameWidth(0);
    resized();
    expect(onNarrow.mock.calls).toEqual([[true], [false]]);
  });

  it("tells a frame never measured the wide default, once", () => {
    const resized = resizes();
    const onNarrow = vi.fn();
    render(<Screen onNarrow={onNarrow} />);
    resized();
    expect(onNarrow.mock.calls).toEqual([[false]]);
  });
});

describe("WorkspaceRailWindow held as it is", () => {
  it("stays reachable, announced disabled and described by the reason, and does not toggle", () => {
    const onToggle = vi.fn();
    render(
      <Workspace canvasLabel="Plan" canvas={<div />} end={<WorkspacePanel id="fenetre-reperes" title="Repères"><p>3 repères</p></WorkspacePanel>}
        endRail={<WorkspaceRail label="Fenêtres"><WorkspaceRailWindow label="Repères" icon={<ListChecks />} open controls="fenetre-reperes"
          onToggle={onToggle} detail="3 repères" locked="Indisponible pendant le pointage." /></WorkspaceRail>} />,
    );
    const button = windowButton("Repères");
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription("3 repères Indisponible pendant le pointage.");
    fireEvent.click(button);
    expect(onToggle).not.toHaveBeenCalled();
  });
});
