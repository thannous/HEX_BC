import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ClipboardList, Hand, ListChecks } from "lucide-react";
import * as React from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  useWorkspacePanels, watchWorkspaceFreeArea, Workspace, WORKSPACE_RESIZING_ATTRIBUTE, WorkspacePanel, WorkspaceRail,
  WorkspaceRailWindow, WorkspaceToolButton,
} from "@/components/workspace";

import { applyWorkspaceRules } from "./workspace-css.test-utils";

// A fictional affaire's poste screen: its windows against the end rail, the member's sizes kept under « essai ».
const WINDOWS = ["postes", "poste"] as const;

function Screen({ sizesKey = "essai", rails = true }: Readonly<{ sizesKey?: string; rails?: boolean }>) {
  const panels = useWorkspacePanels(WINDOWS, { postes: true, poste: true });
  const toggle = (name: (typeof WINDOWS)[number]) => () => panels.set(name, panels.open[name] !== true);
  return (
    <Workspace canvasLabel="Plan" canvas={<p data-probe="">Plan fictif</p>} sizesKey={sizesKey}
      end={[
        <WorkspacePanel key="postes" id="fenetre-postes" title="Postes" control={panels.control("postes")}>
          <label>Filtre<input /></label>
        </WorkspacePanel>,
        <WorkspacePanel key="poste" id="fenetre-poste" title="Poste" control={panels.control("poste")}>
          <p>Lavabo céramique · 12 u</p>
        </WorkspacePanel>,
      ]}
      startRail={!rails ? undefined : <WorkspaceRail label="Outils du plan"><WorkspaceToolButton label="Déplacer le plan" icon={<Hand />} onClick={() => {}} /></WorkspaceRail>}
      endRail={!rails ? undefined : (
        <WorkspaceRail label="Fenêtres">
          <WorkspaceRailWindow label="Postes" icon={<ListChecks />} open={panels.open.postes === true} controls="fenetre-postes"
            onToggle={toggle("postes")} />
          <WorkspaceRailWindow label="Poste" icon={<ClipboardList />} open={panels.open.poste === true} controls="fenetre-poste"
            onToggle={toggle("poste")} />
        </WorkspaceRail>
      )} />
  );
}

const RAIL = 54;
const box = (left: number, top: number, width: number, height: number) => new DOMRect(left, top, width, height);

/** Lays the frame out as a browser would at `width` × 900 px: jsdom has no layout, so each part gets the box the
 *  stylesheet would give it (a window 300 px high, the « Postes » one at the top of the column, each rail 54 px). */
function layOut(width = 1440) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.dataset.workspaceSlot?.startsWith("rail-")) return box(0, 0, RAIL, 900);
    if (this.id === "fenetre-postes") return box(width - 400, 8, 320, 300);
    if (this.id === "fenetre-poste") return box(width - 400, 316, 320, 300);
    return box(0, 0, width, 900);
  });
}

const columnGrip = () => screen.getByRole("separator", { name: "Largeur des fenêtres" });
const heightGrip = (title: string) => screen.getByRole("separator", { name: `Hauteur de la fenêtre « ${title} »` });
const now = (grip: HTMLElement) => Number(grip.getAttribute("aria-valuenow"));
const automatic = (grip: HTMLElement) => grip.getAttribute("aria-valuetext")?.includes("automatique") === true;
const root = () => document.querySelector<HTMLElement>("[data-workspace]")!;
const resizing = () => root().hasAttribute(WORKSPACE_RESIZING_ATTRIBUTE);

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("the width of a column of windows, from 64rem", () => {
  it("follows the arrows, Home and End, never under the token's width nor past the canvas's third", async () => {
    layOut();
    const user = userEvent.setup();
    render(<Screen />);
    const grip = columnGrip();
    expect(grip).toHaveAttribute("aria-orientation", "vertical");
    const min = Number(grip.getAttribute("aria-valuemin"));
    const max = Number(grip.getAttribute("aria-valuemax"));
    expect(max).toBeGreaterThan(min);
    // The canvas keeps a third of the workspace between the rails, not under them.
    expect(max).toBeLessThanOrEqual((1440 * 2) / 3 - 2 * RAIL);
    // At first the column has its token's width, the narrowest it may be.
    expect(now(grip)).toBe(min);
    expect(automatic(grip)).toBe(true);
    expect(grip).toHaveAttribute("aria-valuetext", `${min} pixels, automatique`);

    grip.focus();
    await user.keyboard("{ArrowLeft}");
    expect(now(grip)).toBeGreaterThan(min);
    expect(automatic(grip)).toBe(false);
    expect(grip).toHaveAttribute("aria-valuetext", `${now(grip)} pixels`);
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(now(grip)).toBe(min);
    await user.keyboard("{End}");
    expect(now(grip)).toBe(max);
    await user.keyboard("{ArrowLeft}");
    expect(now(grip)).toBe(max);
    await user.keyboard("{Home}");
    expect(now(grip)).toBe(min);
    await user.keyboard("{ArrowLeft}");
    // Entrée gives the token's width back, as it says.
    expect(grip).toHaveAccessibleDescription(/Entrée/);
    await user.keyboard("{Enter}");
    expect(automatic(grip)).toBe(true);
  });

  it("follows one pointer at a time, is focused by its press, and marks the root while it is dragged", () => {
    layOut();
    render(<Screen />);
    const grip = columnGrip();
    const min = now(grip);
    grip.setPointerCapture = () => {};
    fireEvent.pointerDown(grip, { button: 0, clientX: 1000, pointerId: 1, pointerType: "mouse" });
    expect(grip).toHaveFocus();
    expect(resizing()).toBe(false);
    fireEvent.pointerMove(grip, { clientX: 900, pointerId: 1, pointerType: "mouse" });
    expect(resizing()).toBe(true);
    // A second finger neither starts a drag nor moves this one.
    fireEvent.pointerDown(grip, { button: 0, clientX: 600, pointerId: 2, pointerType: "touch" });
    fireEvent.pointerMove(grip, { clientX: 500, pointerId: 2, pointerType: "touch" });
    fireEvent.pointerUp(grip, { pointerId: 2, pointerType: "touch" });
    expect(now(grip)).toBe(min + 100);
    expect(resizing()).toBe(true);
    fireEvent.pointerUp(grip, { pointerId: 1, pointerType: "mouse" });
    expect(resizing()).toBe(false);
    expect(now(grip)).toBe(min + 100);
  });

  it("puts the width back when the browser cancels the drag, and keeps nothing", () => {
    layOut();
    const first = render(<Screen />);
    const grip = columnGrip();
    const min = now(grip);
    grip.setPointerCapture = () => {};
    fireEvent.pointerDown(grip, { button: 0, clientX: 1000, pointerId: 3, pointerType: "pen" });
    fireEvent.pointerMove(grip, { clientX: 880, pointerId: 3, pointerType: "pen" });
    expect(now(grip)).toBe(min + 120);
    expect(root().style.getPropertyValue("--workspace-end-size")).not.toBe("");
    fireEvent.pointerCancel(grip, { pointerId: 3, pointerType: "pen" });
    expect(now(grip)).toBe(min);
    expect(automatic(grip)).toBe(true);
    expect(root().style.getPropertyValue("--workspace-end-size")).toBe("");
    expect(resizing()).toBe(false);
    first.unmount();
    render(<Screen />);
    expect(automatic(columnGrip())).toBe(true);
  });

  it("leaves no width shown by a drag cut short when the column goes", () => {
    layOut();
    const { rerender } = render(<Screen />);
    const grip = columnGrip();
    grip.setPointerCapture = () => {};
    fireEvent.pointerDown(grip, { button: 0, clientX: 1000, pointerId: 4 });
    fireEvent.pointerMove(grip, { clientX: 900, pointerId: 4 });
    expect(root().style.getPropertyValue("--workspace-end-size")).not.toBe("");
    rerender(<Screen rails={false} />);
    expect(screen.queryByRole("separator", { name: "Largeur des fenêtres" })).toBeNull();
    expect(root().style.getPropertyValue("--workspace-end-size")).toBe("");
    expect(resizing()).toBe(false);
  });

  it("lets the free area wait for the end of a drag, then measure once", async () => {
    layOut();
    render(<Screen />);
    const changed = vi.fn();
    const stop = watchWorkspaceFreeArea(document.querySelector<HTMLElement>("[data-probe]")!, changed);
    const grip = columnGrip();
    grip.setPointerCapture = () => {};
    fireEvent.pointerDown(grip, { button: 0, clientX: 1000, pointerId: 5 });
    for (const x of [980, 960, 940, 920]) fireEvent.pointerMove(grip, { clientX: x, pointerId: 5 });
    await act(async () => {});
    expect(changed).not.toHaveBeenCalled();
    fireEvent.pointerUp(grip, { pointerId: 5 });
    await act(async () => {});
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
  });

  it("follows a drag with a mouse, a pen or a finger, and a double click gives the token's width back", () => {
    layOut();
    render(<Screen />);
    const grip = columnGrip();
    const min = now(grip);
    grip.setPointerCapture = () => {};
    fireEvent.pointerDown(grip, { button: 0, clientX: 1000, pointerId: 1, pointerType: "pen" });
    fireEvent.pointerMove(grip, { clientX: 900, pointerId: 1, pointerType: "pen" });
    expect(now(grip)).toBe(min + 100);
    fireEvent.pointerMove(grip, { clientX: -2000, pointerId: 1, pointerType: "pen" });
    expect(now(grip)).toBe(Number(grip.getAttribute("aria-valuemax")));
    fireEvent.pointerMove(grip, { clientX: 950, pointerId: 1, pointerType: "pen" });
    fireEvent.pointerUp(grip, { pointerId: 1, pointerType: "pen" });
    expect(now(grip)).toBe(min + 50);
    // Released, the pointer moves the column no more.
    fireEvent.pointerMove(grip, { clientX: 100, pointerId: 1 });
    expect(now(grip)).toBe(min + 50);

    fireEvent.doubleClick(grip);
    expect(now(grip)).toBe(min);
    expect(automatic(grip)).toBe(true);
  });

  it("is found again by the member on this screen, and only on it", async () => {
    layOut();
    const user = userEvent.setup();
    const first = render(<Screen />);
    const min = now(columnGrip());
    columnGrip().focus();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    const chosen = now(columnGrip());
    expect(chosen).toBeGreaterThan(min);
    first.unmount();

    render(<Screen />);
    expect(now(columnGrip())).toBe(chosen);
    const other = render(<Screen sizesKey="autre-ecran" />);
    expect(now(within(other.container).getByRole("separator", { name: "Largeur des fenêtres" }))).toBe(min);
  });

  it("reads a width it cannot use as none", () => {
    layOut();
    for (const kept of ["abc", "-40", "", "1e9"]) {
      window.localStorage.setItem("workspace-size:colonne:essai", kept);
      const { unmount } = render(<Screen />);
      expect(automatic(columnGrip())).toBe(true);
      unmount();
    }
  });

  it("draws the server's page on the first render, and the kept width once hydrated", async () => {
    layOut();
    window.localStorage.setItem("workspace-size:colonne:essai", "480");
    const html = renderToString(<Screen />);
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable = vi.fn();
    let root: ReturnType<typeof hydrateRoot> | null = null;
    await act(async () => {
      root = hydrateRoot(container, <Screen />, { onRecoverableError: recoverable });
    });
    expect(recoverable).not.toHaveBeenCalled();
    expect(errors.mock.calls.filter((call) => /hydrat/i.test(String(call[0])))).toEqual([]);
    expect(now(within(container).getByRole("separator", { name: "Largeur des fenêtres" }))).toBe(480);
    act(() => root?.unmount());
    container.remove();
  });

  it("leaves no separator under 64rem, where the windows are sheets", () => {
    layOut(800);
    render(<Screen />);
    expect(screen.queryByRole("separator", { name: "Largeur des fenêtres" })).toBeNull();
    expect(screen.queryByRole("separator", { name: /^Hauteur de la fenêtre/ })).toBeNull();
  });

  it("leaves with the windows: the column holds nothing once they are closed", () => {
    layOut();
    const removeRules = applyWorkspaceRules(["end", "overlay"]);
    try {
      render(<Screen />);
      const column = document.querySelector<HTMLElement>("[data-workspace-slot=end]")!;
      expect(column).toBeVisible();
      const rail = screen.getByRole("toolbar", { name: "Fenêtres" });
      fireEvent.click(within(rail).getByRole("button", { name: "Postes" }));
      fireEvent.click(within(rail).getByRole("button", { name: "Poste" }));
      expect(column).not.toBeVisible();
    } finally {
      removeRules();
    }
  });
});

describe("the height of a window, from 64rem", () => {
  it("is given from its foot by the arrows, kept, and given back to automatic by a double click", async () => {
    layOut();
    const user = userEvent.setup();
    const first = render(<Screen />);
    const grip = heightGrip("Poste");
    expect(grip).toHaveAttribute("aria-orientation", "horizontal");
    expect(within(document.getElementById("fenetre-poste")!).getByRole("separator")).toBe(grip);
    // Automatic at first: the window as tall as it is.
    expect(automatic(grip)).toBe(true);
    const start = now(grip);
    grip.focus();
    await user.keyboard("{ArrowDown}");
    expect(automatic(grip)).toBe(false);
    expect(now(grip)).toBeGreaterThan(start);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(now(grip)).toBeLessThan(start);
    await user.keyboard("{Home}");
    expect(now(grip)).toBe(Number(grip.getAttribute("aria-valuemin")));
    await user.keyboard("{End}");
    // Never taller than the room from its top to the column's foot.
    const max = Number(grip.getAttribute("aria-valuemax"));
    expect(now(grip)).toBe(max);
    expect(max).toBeLessThan(900);
    await user.keyboard("{ArrowUp}");
    const chosen = now(grip);
    first.unmount();

    // Found again, under the window's id; the other window keeps its automatic height.
    render(<Screen />);
    expect(now(heightGrip("Poste"))).toBe(chosen);
    expect(automatic(heightGrip("Postes"))).toBe(true);
    fireEvent.doubleClick(heightGrip("Poste"));
    expect(automatic(heightGrip("Poste"))).toBe(true);
  });

  it("goes back to automatic by a double tap of a finger or a pen, or by Entrée; a single tap changes nothing", async () => {
    layOut();
    const user = userEvent.setup();
    render(<Screen />);
    const grip = heightGrip("Poste");
    grip.focus();
    await user.keyboard("{ArrowDown}");
    expect(automatic(grip)).toBe(false);
    const tap = (pointerId: number, y = 620) => {
      fireEvent.pointerDown(grip, { button: 0, clientX: 1200, clientY: y, pointerId, pointerType: "pen" });
      fireEvent.pointerUp(grip, { clientX: 1200, clientY: y, pointerId, pointerType: "pen" });
    };
    grip.setPointerCapture = () => {};
    tap(6);
    expect(automatic(grip)).toBe(false);
    // Far from the first: a tap of its own.
    tap(7, 700);
    expect(automatic(grip)).toBe(false);
    tap(8, 700);
    expect(automatic(grip)).toBe(true);

    await user.keyboard("{ArrowDown}");
    expect(automatic(grip)).toBe(false);
    expect(grip).toHaveAccessibleDescription(/Entrée/);
    await user.keyboard("{Enter}");
    expect(automatic(grip)).toBe(true);
  });

  it("puts the window's height back when the browser cancels the drag", () => {
    layOut();
    render(<Screen />);
    const grip = heightGrip("Postes");
    const start = now(grip);
    grip.setPointerCapture = () => {};
    fireEvent.pointerDown(grip, { button: 0, clientY: 308, pointerId: 9, pointerType: "touch" });
    fireEvent.pointerMove(grip, { clientY: 400, pointerId: 9, pointerType: "touch" });
    const window = document.getElementById("fenetre-postes")!;
    expect(window).toHaveAttribute("data-workspace-sized");
    fireEvent.pointerCancel(grip, { pointerId: 9, pointerType: "touch" });
    expect(window).not.toHaveAttribute("data-workspace-sized");
    expect(now(grip)).toBe(start);
    expect(automatic(grip)).toBe(true);
  });

  // Written with the fix (Codex review of PR 1098): a kept height taller than the room was cut to it when it applied, and
  // stayed cut once the room grew (a window above closed, a taller screen).
  it("keeps a height chosen taller than its room whole, said within the room, for the column to give back", () => {
    layOut();
    window.localStorage.setItem("workspace-size:fenetre:fenetre-poste", "2000");
    render(<Screen />);
    const grip = heightGrip("Poste");
    expect(automatic(grip)).toBe(false);
    expect(now(grip)).toBe(Number(grip.getAttribute("aria-valuemax")));
    expect(now(grip)).toBeLessThan(2000);
    const sized = document.getElementById("fenetre-poste")!;
    expect(sized).toHaveAttribute("data-workspace-sized");
    expect(sized.style.getPropertyValue("--workspace-window-block-size")).toBe("2000px");
  });

  it("follows a drag of its foot, and keeps what the window holds", async () => {
    layOut();
    const user = userEvent.setup();
    render(<Screen />);
    const field = screen.getByRole("textbox", { name: "Filtre" });
    await user.type(field, "lavabo");
    const grip = heightGrip("Postes");
    const start = now(grip);
    grip.setPointerCapture = () => {};
    fireEvent.pointerDown(grip, { button: 0, clientY: 308, pointerId: 2, pointerType: "touch" });
    fireEvent.pointerMove(grip, { clientY: 368, pointerId: 2, pointerType: "touch" });
    expect(now(grip)).toBe(start + 60);
    fireEvent.pointerUp(grip, { pointerId: 2, pointerType: "touch" });
    expect(now(grip)).toBe(start + 60);
    // The same field, with what was typed: sizing never mounts the window's content again.
    expect(screen.getByRole("textbox", { name: "Filtre" })).toBe(field);
    expect(field).toHaveValue("lavabo");
  });

  it("is reached from the keyboard in the window it sizes", () => {
    layOut();
    render(<Screen />);
    for (const title of ["Postes", "Poste"]) {
      const grip = heightGrip(title);
      expect(grip.tabIndex).toBe(0);
      grip.focus();
      expect(grip).toHaveFocus();
    }
    expect(columnGrip().tabIndex).toBe(0);
  });
});
