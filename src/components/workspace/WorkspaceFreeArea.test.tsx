import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  measureWorkspaceFreeArea,
  useWorkspacePanels,
  watchWorkspaceFreeArea,
  Workspace,
  WorkspaceFreeArea,
  workspaceFreeArea,
  WorkspaceNote,
  WorkspacePanel,
  WorkspaceRail,
  WorkspaceRailWindow,
  WorkspaceTabs,
  WorkspaceToolButton,
} from "@/components/workspace";

// Fictional sheets of a fictional affaire.
const box = (left: number, top: number, width: number, height: number) =>
  ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

/** Lays the frame out as a browser would: jsdom has no layout, so each part gets the box the stylesheet gives it. */
function layOut(boxes: Record<string, DOMRect>) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const slot = this.getAttribute("data-workspace-slot");
    if (slot && boxes[slot]) return boxes[slot];
    // The frame as wide as its canvas: under 64rem its side slots are bottom sheets.
    if (this.hasAttribute("data-workspace")) return boxes.canvas;
    // A panel or the tabs fill their slot.
    const holder = this.parentElement?.getAttribute("data-workspace-slot");
    if ((holder === "top" || holder === "start" || holder === "end" || holder?.startsWith("rail-")) && boxes[holder]) return boxes[holder];
    // « Plan seul » and the assistant's entry, beside the toolbar's place.
    if (this.hasAttribute("data-workspace-corner")) return boxes.corner ?? box(0, 0, 0, 0);
    // The toolbar fills the bottom slot; its corners (« Plan seul ») are left out of the area anyway.
    if (this.parentElement?.getAttribute("data-workspace-slot") === "bottom" && !this.hasAttribute("data-workspace-corner")) {
      return boxes.bottom ?? box(0, 0, 0, 0);
    }
    if (this.hasAttribute("data-free-area-probe")) return boxes.canvas;
    return box(0, 0, 0, 0);
  });
}

function Frame({ narrow = false }: { narrow?: boolean }) {
  return (
    <Workspace
      canvasLabel="Plan"
      canvas={<div data-free-area-probe="" />}
      top={<WorkspaceTabs label="Feuilles" tabs={[{ value: "a", label: "Plan RDC" }]} value="a" onValueChange={() => {}} />}
      start={<WorkspacePanel title={narrow ? "Postes" : "Calques"}><p>Eau froide</p></WorkspacePanel>}
      end={<WorkspacePanel title="Poste"><p>48,60 ml</p></WorkspacePanel>}
      bottom={<div role="toolbar" aria-label="Outils du plan" />}
    />
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("workspaceFreeArea", () => {
  it("keeps the area between the side columns, under the top row and above the toolbar", () => {
    // A 1440 × 900 canvas; jsdom reads no stylesheet, so the frame's inset is 0 here.
    layOut({
      canvas: box(0, 0, 1440, 900),
      top: box(8, 8, 600, 40),
      start: box(8, 56, 288, 836),
      end: box(1112, 56, 320, 836),
      bottom: box(560, 844, 320, 48),
    });
    render(<Frame />);
    const area = workspaceFreeArea(document.querySelector<HTMLElement>("[data-free-area-probe]")!);
    expect(area).toEqual({ x: 296, y: 48, width: 816, height: 796 });
  });

  // Written with the fix (review of the rails): « a slot whose children are all hidden covers nothing » was asked of
  // every frame, and a screen without rails that hides a tool's panel inside its column (the counting workshop) got
  // another free area than on main. The rule is the rails' alone.
  it("counts a column of a frame without rails as before, even when the screen hides what it holds", () => {
    const boxes = { canvas: box(0, 0, 1440, 900), top: box(8, 8, 600, 40), start: box(8, 56, 288, 836), end: box(1112, 56, 320, 836),
      bottom: box(560, 844, 320, 48) };
    layOut(boxes);
    render(<Frame />);
    const probe = document.querySelector<HTMLElement>("[data-free-area-probe]")!;
    const before = workspaceFreeArea(probe);
    for (const part of document.querySelector("[data-workspace-slot=end]")!.children) (part as HTMLElement).hidden = true;
    expect(document.querySelector("[data-workspace-rails]")).toBeNull();
    expect(workspaceFreeArea(probe)).toEqual(before);
    expect(before).toEqual({ x: 296, y: 48, width: 816, height: 796 });
  });

  it("stops above the bottom sheets of a narrow workspace", () => {
    layOut({
      canvas: box(0, 0, 800, 900),
      top: box(8, 8, 400, 40),
      start: box(8, 700, 388, 136),
      end: box(404, 760, 388, 76),
      bottom: box(240, 844, 320, 48),
    });
    render(<Frame narrow />);
    const area = workspaceFreeArea(document.querySelector<HTMLElement>("[data-free-area-probe]")!);
    expect(area).toEqual({ x: 0, y: 48, width: 800, height: 652 });
  });

  // The second review of the tool frame: a sheet at its cap (45 % of the canvas, above the toolbar) starts above the
  // canvas's middle on a tablet held upright; read as a column, it sent the plan to the right half, under the other sheet.
  it("takes the sheets of a narrow workspace as sheets, even when one at its cap starts above the middle", () => {
    const tablet = {
      canvas: box(0, 0, 820, 1080),
      top: box(8, 8, 600, 40),
      start: box(8, 474, 398, 486),
      end: box(414, 474, 398, 486),
      bottom: box(250, 1024, 320, 48),
    };
    layOut(tablet);
    render(<Frame narrow />);
    const probe = document.querySelector<HTMLElement>("[data-free-area-probe]")!;
    expect(workspaceFreeArea(probe)).toEqual({ x: 0, y: 48, width: 820, height: 426 });
    expect(measureWorkspaceFreeArea(probe)).toEqual({ top: 48, right: 0, bottom: 606, left: 0 });
  });

  it("stops above the stacked sheets of a phone, the free width kept whole", () => {
    layOut({
      canvas: box(0, 0, 375, 700),
      top: box(8, 8, 359, 40),
      start: box(8, 260, 359, 230),
      end: box(8, 498, 359, 140),
      bottom: box(40, 646, 295, 48),
    });
    render(<Frame narrow />);
    const probe = document.querySelector<HTMLElement>("[data-free-area-probe]")!;
    expect(workspaceFreeArea(probe)).toEqual({ x: 0, y: 48, width: 375, height: 212 });
    expect(measureWorkspaceFreeArea(probe)).toEqual({ top: 48, right: 0, bottom: 440, left: 0 });
  });

  it("costs the plan no band for the corners beside the toolbar when the screen has no toolbar", () => {
    layOut({ canvas: box(0, 0, 1440, 900), corner: box(560, 844, 140, 48) });
    render(<Workspace canvasLabel="Plan" canvas={<div data-free-area-probe="" />} />);
    expect(screen.getByRole("button", { name: "Plan seul" })).toBeInTheDocument();
    const probe = document.querySelector<HTMLElement>("[data-free-area-probe]")!;
    expect(workspaceFreeArea(probe)).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
    expect(measureWorkspaceFreeArea(probe)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it("gives the plan the room of the panels « Plan seul » hides", () => {
    const boxes = {
      canvas: box(0, 0, 1440, 900),
      top: box(8, 8, 600, 40),
      start: box(8, 56, 288, 836),
      end: box(1112, 56, 320, 836),
      bottom: box(560, 844, 320, 48),
    };
    layOut(boxes);
    render(<Frame />);
    act(() => screen.getByRole("button", { name: "Plan seul" }).click());
    // Hidden, the columns and the tabs have no box, as in a browser.
    for (const slot of ["top", "start", "end"] as const) boxes[slot] = box(0, 0, 0, 0);
    const area = workspaceFreeArea(document.querySelector<HTMLElement>("[data-free-area-probe]")!);
    expect(area).toEqual({ x: 0, y: 0, width: 1440, height: 844 });
  });

  it("starts under the notes of a narrow workspace, where they span its width", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const slot = this.getAttribute("data-workspace-slot");
      const boxes: Record<string, DOMRect> = { top: box(8, 8, 359, 40), start: box(8, 600, 359, 136), bottom: box(16, 744, 300, 48) };
      if (slot && boxes[slot]) return boxes[slot];
      if (this.hasAttribute("data-free-area-probe") || this.hasAttribute("data-workspace")) return box(0, 0, 375, 800);
      if (this.textContent === "Échelle non vérifiée sur cette page.") return box(8, 56, 359, 54);
      return box(0, 0, 0, 0);
    });
    render(<Workspace canvasLabel="Plan" canvas={<div data-free-area-probe="" />}
      top={<WorkspaceTabs label="Feuilles" tabs={[{ value: "a", label: "Plan RDC" }]} value="a" onValueChange={() => {}} />}
      notice={<WorkspaceNote tone="warning">Échelle non vérifiée sur cette page.</WorkspaceNote>}
      start={<WorkspacePanel title="Postes"><p>Eau froide</p></WorkspacePanel>} bottom={<div role="toolbar" aria-label="Outils du plan" />} />);
    const area = workspaceFreeArea(document.querySelector<HTMLElement>("[data-free-area-probe]")!);
    expect(area).toEqual({ x: 0, y: 110, width: 375, height: 490 });
  });

  it("lays a document with its own frame on the free area", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const slot = this.getAttribute("data-workspace-slot");
      if (slot === "top") return box(0, 0, 300, 40);
      if (slot === "start") return box(0, 50, 200, 550);
      return this.firstElementChild?.hasAttribute("data-workspace-free-area") ? box(0, 0, 1000, 600) : box(0, 0, 0, 0);
    });
    render(
      <Workspace
        canvasLabel="Plan"
        canvas={<WorkspaceFreeArea><p>Page 2 du plan</p></WorkspaceFreeArea>}
        top={<WorkspaceTabs label="Feuilles" tabs={[{ value: "a", label: "Plan RDC" }]} value="a" onValueChange={() => {}} />}
        start={<WorkspacePanel title="Postes"><p>Eau froide</p></WorkspacePanel>}
      />,
    );
    const document = screen.getByText("Page 2 du plan").parentElement!;
    expect(document).toBeVisible();
    expect(document.style.left).toBe("200px");
    expect(document.style.top).toBe("40px");
    expect(document.style.width).toBe("800px");
    expect(document.style.height).toBe("560px");
  });
});

describe("the free area of a workspace with rails", () => {
  // The plan's tools along the start edge, the windows' buttons along the end one, a window against it.
  function RailFrame({ open = true }: { open?: boolean }) {
    const panels = useWorkspacePanels(["poste"] as const, { poste: open });
    return (
      <Workspace
        canvasLabel="Plan"
        canvas={<div data-free-area-probe="" />}
        end={<WorkspacePanel id="fenetre-poste" title="Poste" control={panels.control("poste")}><p>48,60 ml</p></WorkspacePanel>}
        startRail={<WorkspaceRail label="Outils du plan"><WorkspaceToolButton label="Ajuster" icon={<span />} onClick={() => {}} /></WorkspaceRail>}
        endRail={<WorkspaceRail label="Fenêtres"><WorkspaceRailWindow label="Poste" icon={<span />} open={panels.open.poste === true}
          controls="fenetre-poste" onToggle={() => panels.set("poste", panels.open.poste !== true)} /></WorkspaceRail>}
      />
    );
  }
  const rails = { canvas: box(0, 0, 1440, 900), "rail-start": box(8, 8, 46, 884), "rail-end": box(1386, 8, 46, 884), end: box(1058, 8, 320, 884) };
  const probe = () => document.querySelector<HTMLElement>("[data-free-area-probe]")!;

  it("stops at the rails and at the window open against the end one", () => {
    layOut(rails);
    render(<RailFrame />);
    expect(workspaceFreeArea(probe())).toEqual({ x: 54, y: 0, width: 1004, height: 900 });
    expect(measureWorkspaceFreeArea(probe())).toEqual({ top: 0, right: 382, bottom: 0, left: 54 });
  });

  it("gives back a closed window's room, between the two rails", () => {
    layOut(rails);
    render(<RailFrame />);
    fireEvent.click(screen.getByRole("button", { name: "Poste" }));
    expect(document.getElementById("fenetre-poste")).not.toBeVisible();
    expect(workspaceFreeArea(probe())).toEqual({ x: 54, y: 0, width: 1332, height: 900 });
  });

  it("keeps the start rail and takes the end rail's room in « Plan seul »", () => {
    layOut(rails);
    render(<RailFrame />);
    fireEvent.click(screen.getByRole("button", { name: "Plan seul" }));
    // jsdom lays nothing out: the hidden slots are given no box, as a browser gives them none.
    layOut({ canvas: rails.canvas, "rail-start": rails["rail-start"] });
    expect(workspaceFreeArea(probe())).toEqual({ x: 54, y: 0, width: 1386, height: 900 });
  });
});

describe("watchWorkspaceFreeArea", () => {
  // The way it failed: a tablet turned to landscape gives the end column its kept width after the window resized, and
  // the canvas itself does not change size: a plan that only watched its own frame stayed fitted under the column.
  it("tells a drawing that a column changed size though its canvas did not", () => {
    const watched: Array<{ targets: Set<Element>; notify: () => void }> = [];
    vi.stubGlobal("ResizeObserver", class {
      private readonly entry: { targets: Set<Element>; notify: () => void };
      constructor(callback: () => void) { this.entry = { targets: new Set(), notify: callback }; watched.push(this.entry); }
      observe(target: Element) { this.entry.targets.add(target); }
      disconnect() { this.entry.targets.clear(); }
    });
    render(<Frame />);
    const resized = (element: Element) => watched.filter((entry) => entry.targets.has(element)).forEach((entry) => entry.notify());
    const probe = document.querySelector<HTMLElement>("[data-free-area-probe]")!;
    const changed = vi.fn();
    const stop = watchWorkspaceFreeArea(probe, changed);
    resized(document.querySelector("[data-workspace-slot=end]")!);
    expect(changed).toHaveBeenCalledTimes(1);
    resized(probe);
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    resized(document.querySelector("[data-workspace-slot=end]")!);
    expect(changed).toHaveBeenCalledTimes(2);
  });
});

describe("WorkspacePanel landmark", () => {
  it("is a named region by default and an aside when it details the selection", () => {
    render(
      <Workspace
        canvasLabel="Plan"
        canvas={null}
        start={<WorkspacePanel title="Postes"><p>Eau froide</p></WorkspacePanel>}
        end={<WorkspacePanel title="Élément sélectionné" landmark="complementary"><p>Réseau EF</p></WorkspacePanel>}
      />,
    );
    expect(screen.getByRole("region", { name: "Postes" })).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Élément sélectionné" })).toHaveTextContent("Réseau EF");
  });
});

describe("WorkspaceTabs without closing", () => {
  it("names each tab by its own name and offers no close when the screen closes none", () => {
    render(
      <WorkspaceTabs
        label="Feuilles du poste"
        value="2"
        onValueChange={() => {}}
        tabs={[
          { value: "2", label: "Plan RDC", name: "Plan RDC · page 2", icon: <span>p. 2</span> },
          { value: "7", label: "Plan RDC", name: "Plan RDC · page 7", icon: <span>p. 7</span> },
        ]}
      />,
    );
    expect(screen.getByRole("tab", { name: "Plan RDC · page 2" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Plan RDC · page 7" })).not.toHaveAttribute("aria-keyshortcuts");
    expect(document.querySelector('[title^="Fermer"]')).toBeNull();
  });
});
