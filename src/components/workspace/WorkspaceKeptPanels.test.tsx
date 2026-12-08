import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ClipboardList, ListChecks } from "lucide-react";
import postcss from "postcss";
import * as React from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  useWorkspaceNarrow, useWorkspacePanels, useWorkspaceToolSheet, Workspace, WorkspacePanel, WorkspaceRail, WorkspaceRailWindow,
} from "@/components/workspace";

import { applyWorkspaceRules } from "./workspace-css.test-utils";

// A screen that lays its panels out by the workspace's width, as « Détail du poste » does: under 64rem the list and the
// marks in the start column and the post in the end one; from 64rem every one in the end column, in another order.

const mounts: string[] = [];
afterEach(() => {
  mounts.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** A panel with what a member leaves in it: a count (React state), a note typed in an uncontrolled field, a list
 *  scrolled. */
function Tool({ name }: { name: string }) {
  const [count, setCount] = React.useState(0);
  React.useEffect(() => {
    mounts.push(name);
  }, [name]);
  return (
    <section aria-label={name}>
      <button type="button" onClick={() => setCount((value) => value + 1)}>{`${name} : ${count}`}</button>
      <input aria-label={`Note ${name}`} />
      <div data-testid={`liste-${name}`} style={{ overflow: "auto" }}>lignes</div>
    </section>
  );
}

function Screen({ extra = false, without = null, keep = true, reversed = false }: {
  extra?: boolean; without?: string | null; keep?: boolean; reversed?: boolean;
}) {
  const [narrow, setNarrow] = React.useState(false);
  const panel = (name: string) => (name === without ? null : <Tool key={name} name={name} />);
  const list = panel("Liste");
  const marks = panel("Repères");
  const post = panel("Poste");
  const layers = extra ? panel("Calques") : null;
  return (
    <Workspace canvasLabel="Plan" canvas={null} keepPanels={keep} onNarrowChange={setNarrow}
      start={narrow ? <>{list}{marks}{layers}</> : null}
      end={narrow ? [post] : reversed ? [marks, layers, post, list] : [list, post, layers, marks]} />
  );
}

/** The workspace as wide as `width.current`, and its resize observers told when it turns (jsdom lays nothing out). */
function resizable(width: { current: number }) {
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

const slot = (name: "start" | "end") => document.querySelector<HTMLElement>(`[data-workspace-slot="${name}"]`);
/** The panels a slot shows, in their order. */
const shown = (name: "start" | "end") => [...slot(name)?.querySelectorAll("section") ?? []].map((part) => part.getAttribute("aria-label"));
const panel = (name: string) => screen.getByRole("region", { name });

describe("Workspace keepPanels", () => {
  it("keeps each panel, its state, its typed text and its scroll as the workspace crosses 64rem, both ways", () => {
    const resize = resizable({ current: 1440 });
    render(<Screen />);
    expect(slot("start")).toBeNull();
    expect(shown("end")).toEqual(["Liste", "Poste", "Repères"]);
    const elements = Object.fromEntries(["Liste", "Poste", "Repères"].map((name) => [name, panel(name)]));
    fireEvent.click(screen.getByRole("button", { name: "Repères : 0" }));
    fireEvent.click(screen.getByRole("button", { name: "Liste : 0" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Note Repères" }), { target: { value: "porte à revoir" } });
    screen.getByTestId("liste-Liste").scrollTop = 120;

    for (const width of [600, 1440, 600]) {
      resize(width);
      if (width < 1024) {
        expect(shown("start")).toEqual(["Liste", "Repères"]);
        expect(shown("end")).toEqual(["Poste"]);
      } else {
        expect(slot("start")).toBeNull();
        expect(shown("end")).toEqual(["Liste", "Poste", "Repères"]);
      }
      for (const [name, element] of Object.entries(elements)) expect(panel(name)).toBe(element);
      expect(screen.getByRole("button", { name: "Repères : 1" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Liste : 1" })).toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: "Note Repères" })).toHaveValue("porte à revoir");
      expect(screen.getByTestId("liste-Liste").scrollTop).toBe(120);
    }
    // Each panel mounted once, whatever the crossings.
    expect([...mounts].sort()).toEqual(["Liste", "Poste", "Repères"]);
  });

  it("lays a panel that appears where it is given and lets one go, the others kept in their order", () => {
    const resize = resizable({ current: 600 });
    const { rerender } = render(<Screen />);
    expect(shown("start")).toEqual(["Liste", "Repères"]);
    const list = panel("Liste");
    const post = panel("Poste");
    fireEvent.click(screen.getByRole("button", { name: "Liste : 0" }));

    rerender(<Screen extra />);
    expect(shown("start")).toEqual(["Liste", "Repères", "Calques"]);
    expect(shown("end")).toEqual(["Poste"]);
    resize(1440);
    expect(shown("end")).toEqual(["Liste", "Poste", "Calques", "Repères"]);

    rerender(<Screen extra without="Repères" />);
    expect(shown("end")).toEqual(["Liste", "Poste", "Calques"]);
    expect(screen.queryByRole("region", { name: "Repères" })).toBeNull();
    resize(600);
    expect(shown("start")).toEqual(["Liste", "Calques"]);
    expect(panel("Liste")).toBe(list);
    expect(panel("Poste")).toBe(post);
    expect(screen.getByRole("button", { name: "Liste : 1" })).toBeInTheDocument();
  });

  it("gives back the scroll offsets and the focus a browser without Element.moveBefore drops on a move", () => {
    const resize = resizable({ current: 1440 });
    // As a browser does: an element taken out of the page and put back is scrolled to its start.
    const insert = Node.prototype.insertBefore;
    vi.spyOn(Node.prototype, "insertBefore").mockImplementation(function <T extends Node>(this: Node, node: T, child: Node | null): T {
      const moved = node.isConnected;
      const result = insert.call(this, node, child) as T;
      if (moved && node instanceof Element) for (const element of [node, ...node.querySelectorAll("*")]) element.scrollTop = 0;
      return result;
    });
    render(<Screen />);
    screen.getByTestId("liste-Liste").scrollTop = 80;
    screen.getByRole("textbox", { name: "Note Liste" }).focus();
    resize(600);
    expect(screen.getByTestId("liste-Liste").scrollTop).toBe(80);
    expect(screen.getByRole("textbox", { name: "Note Liste" })).toHaveFocus();
    resize(1440);
    expect(screen.getByTestId("liste-Liste").scrollTop).toBe(80);
    expect(screen.getByRole("textbox", { name: "Note Liste" })).toHaveFocus();
  });

  it("moves a panel whole with Element.moveBefore where the browser has it", () => {
    const resize = resizable({ current: 1440 });
    const insert = Node.prototype.insertBefore;
    const moveBefore = vi.fn(function (this: Element, node: Node, child: Node | null) { insert.call(this, node, child); });
    Object.defineProperty(Element.prototype, "moveBefore", { value: moveBefore, configurable: true, writable: true });
    try {
      render(<Screen />);
      const list = panel("Liste");
      resize(600);
      expect(moveBefore.mock.calls.some(([node]) => node instanceof Element && node.contains(list))).toBe(true);
      expect(panel("Liste")).toBe(list);
      expect(shown("start")).toEqual(["Liste", "Repères"]);
    } finally {
      delete (Element.prototype as { moveBefore?: unknown }).moveBefore;
    }
  });

  it("leaves a screen that does not keep its panels as it renders: each panel a direct child of its slot", () => {
    resizable({ current: 1440 });
    render(<Workspace canvasLabel="Plan" canvas={null} start={<WorkspacePanel title="Calques">liste</WorkspacePanel>}
      end={[<WorkspacePanel key="r" title="Résultats">colonnes</WorkspacePanel>]} />);
    expect(document.querySelector("[data-workspace-kept]")).toBeNull();
    expect(panel("Calques").parentElement).toBe(slot("start"));
    expect(panel("Résultats").parentElement).toBe(slot("end"));
  });
});

/** As a browser does without Element.moveBefore: an element taken out of the page and put back is scrolled to its start
 *  and has lost the focus. */
function plainMoves() {
  const insert = Node.prototype.insertBefore;
  vi.spyOn(Node.prototype, "insertBefore").mockImplementation(function <T extends Node>(this: Node, node: T, child: Node | null): T {
    const moved = node.isConnected;
    const focused = moved && node.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const result = insert.call(this, node, child) as T;
    if (moved && node instanceof Element) for (const element of [node, ...node.querySelectorAll("*")]) element.scrollTop = 0;
    focused?.blur();
    return result;
  });
}

// The review of keepPanels, 1: the kept panels' portals stood after the frame's root, so their effects ran after the
// bottom slot's tools and the assistant's sheet. Among sheets never used the last to register stays open: a panel then
// folded the tool (or the assistant) that stayed open without keepPanels.
describe("Workspace keepPanels, in the frame's order", () => {
  function CountTool({ onClose }: Readonly<{ onClose: () => void }>) {
    const [open, setOpen] = React.useState(true);
    useWorkspaceToolSheet(open, () => {
      onClose();
      setOpen(false);
    });
    return open ? <section aria-label="Comptage">marques</section> : null;
  }
  function Sheets({ keep, onClose }: Readonly<{ keep: boolean; onClose: () => void }>) {
    const panels = useWorkspacePanels(["liste"], { liste: true });
    return <Workspace canvasLabel="Plan" canvas={null} keepPanels={keep}
      start={[<WorkspacePanel key="liste" title="Liste" control={panels.control("liste")}>lignes</WorkspacePanel>]}
      bottom={<CountTool onClose={onClose} />} />;
  }

  it.each([false, true])("leaves open the tool sheet of the bottom slot and folds the list, as without it (keepPanels: %s)", (keep) => {
    resizable({ current: 600 });
    const close = vi.fn();
    render(<Sheets keep={keep} onClose={close} />);
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Comptage" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Liste" })).toHaveAttribute("aria-expanded", "false");
  });

  const effects: string[] = [];
  function Probe({ name }: Readonly<{ name: string }>) {
    const narrow = useWorkspaceNarrow();
    React.useLayoutEffect(() => {
      effects.push(`layout ${name}`);
    }, [name, narrow]);
    React.useEffect(() => {
      effects.push(`effect ${name}`);
    }, [name, narrow]);
    return <section aria-label={name}>{name}</section>;
  }
  function Ordered({ keep }: Readonly<{ keep: boolean }>) {
    const [narrow, setNarrow] = React.useState(false);
    const probe = (name: string) => <Probe key={name} name={name} />;
    return <Workspace canvasLabel="Plan" canvas={null} keepPanels={keep} onNarrowChange={setNarrow}
      start={narrow ? <>{probe("Liste")}{probe("Repères")}</> : null}
      end={narrow ? [probe("Poste")] : [probe("Liste"), probe("Poste"), probe("Repères")]}
      bottom={<Probe name="Outils" />} />;
  }
  /** The effects each step runs: the mount at `from`, then each crossing of 64rem. */
  const run = (keep: boolean, from: number) => {
    const resize = resizable({ current: from });
    effects.length = 0;
    const { unmount } = render(<Ordered keep={keep} />);
    const steps = [[...effects]];
    for (const width of from < 1024 ? [1440, 600] : [600, 1440]) {
      effects.length = 0;
      resize(width);
      steps.push([...effects]);
    }
    unmount();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    return steps;
  };

  it("runs the side panels' effects in the order they ran without it, at mount and at each crossing", () => {
    for (const from of [600, 1440]) expect(run(true, from)).toEqual(run(false, from));
    // Under 64rem: the start column's panels, the end column's, then the bottom slot.
    expect(run(true, 1440)[1]).toEqual(["layout Liste", "layout Repères", "layout Poste", "layout Outils",
      "effect Liste", "effect Repères", "effect Poste", "effect Outils"]);
  });

  it("inserts nothing into a panel's box when only the order of the panels changes", () => {
    const resize = resizable({ current: 1440 });
    plainMoves();
    const { rerender } = render(<Screen extra />);
    const elements = Object.fromEntries(["Liste", "Poste", "Repères", "Calques"].map((name) => [name, panel(name)]));
    screen.getByTestId("liste-Liste").scrollTop = 60;
    const boxes = [...document.querySelectorAll("[data-workspace-kept]")];
    expect(boxes).toHaveLength(4);
    const observer = new MutationObserver(() => {});
    for (const box of boxes) observer.observe(box, { childList: true, subtree: true });
    try {
      rerender(<Screen extra reversed />);
      expect(shown("end")).toEqual(["Repères", "Calques", "Poste", "Liste"]);
      resize(600);
      expect(shown("start")).toEqual(["Liste", "Repères", "Calques"]);
      rerender(<Screen extra />);
      resize(1440);
      expect(shown("end")).toEqual(["Liste", "Poste", "Calques", "Repères"]);
      // React placed the portals anew each time and inserted nothing: each panel stayed in its box.
      expect(observer.takeRecords()).toEqual([]);
    } finally {
      observer.disconnect();
    }
    for (const [name, element] of Object.entries(elements)) expect(panel(name)).toBe(element);
    expect(screen.getByTestId("liste-Liste").scrollTop).toBe(60);
    expect([...mounts].sort()).toEqual(["Calques", "Liste", "Poste", "Repères"]);
  });
});

// The review of keepPanels, 3: where Element.moveBefore is missing, the focus given back after a move fired the panel's
// focus events, which count as a use: the panel the member had left became the sheet used last.
describe("Workspace keepPanels, the focus given back", () => {
  function Used() {
    const [narrow, setNarrow] = React.useState(false);
    const panels = useWorkspacePanels(["lignes", "decision"], { lignes: true, decision: true });
    const lines = <WorkspacePanel key="lignes" title="Lignes" control={panels.control("lignes")}><input aria-label="Note" /></WorkspacePanel>;
    const decision = <WorkspacePanel key="decision" title="Décision" control={panels.control("decision")}>
      <button type="button">Retenir</button>
    </WorkspacePanel>;
    return <Workspace canvasLabel="Plan" canvas={null} keepPanels onNarrowChange={setNarrow}
      start={narrow ? [lines] : null} end={narrow ? [decision] : [lines, decision]} />;
  }

  it.each(["without", "with"])("is no use of the panel: the sheet used last stays open (%s Element.moveBefore)", (path) => {
    const resize = resizable({ current: 1440 });
    if (path === "with") {
      const insert = Node.prototype.insertBefore;
      Object.defineProperty(Element.prototype, "moveBefore", {
        value(this: Element, node: Node, child: Node | null) { insert.call(this, node, child); }, configurable: true, writable: true,
      });
    } else plainMoves();
    try {
      render(<Used />);
      const note = screen.getByRole("textbox", { name: "Note" });
      note.focus();
      fireEvent.pointerDown(screen.getByRole("button", { name: "Retenir" }));
      resize(600);
      // Given back where the browser drops it (jsdom cannot move an element whole with its focus), then to the heading
      // of the panel folded under it.
      if (path === "without") expect(screen.getByRole("button", { name: "Lignes" })).toHaveFocus();
      expect(screen.getByRole("button", { name: "Décision" })).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole("button", { name: "Lignes" })).toHaveAttribute("aria-expanded", "false");
    } finally {
      delete (Element.prototype as { moveBefore?: unknown }).moveBefore;
    }
  });
});

describe("Workspace keepPanels, mounted, hidden and left", () => {
  const boxes = () => [...document.querySelectorAll<HTMLElement>("[data-workspace-kept]")];
  /** Every box stands in a side slot: none left in the frame's root, nor anywhere else. */
  const laidInSlots = () => boxes().every((box) => box.parentElement?.matches("[data-workspace-slot=start], [data-workspace-slot=end]"));

  it("keeps the panels under StrictMode across 64rem and back and a panel given back, and leaves nothing once unmounted", () => {
    const resize = resizable({ current: 1440 });
    const { rerender, unmount } = render(<React.StrictMode><Screen /></React.StrictMode>);
    const elements = Object.fromEntries(["Liste", "Poste"].map((name) => [name, panel(name)]));
    fireEvent.click(screen.getByRole("button", { name: "Liste : 0" }));
    for (const width of [600, 1440]) {
      resize(width);
      expect(laidInSlots()).toBe(true);
      for (const [name, element] of Object.entries(elements)) expect(panel(name)).toBe(element);
    }
    rerender(<React.StrictMode><Screen without="Repères" /></React.StrictMode>);
    expect(shown("end")).toEqual(["Liste", "Poste"]);
    rerender(<React.StrictMode><Screen /></React.StrictMode>);
    expect(shown("end")).toEqual(["Liste", "Poste", "Repères"]);
    expect(boxes()).toHaveLength(3);
    expect(laidInSlots()).toBe(true);
    for (const [name, element] of Object.entries(elements)) expect(panel(name)).toBe(element);
    expect(screen.getByRole("button", { name: "Liste : 1" })).toBeInTheDocument();
    unmount();
    expect(boxes()).toEqual([]);
  });

  it("leaves the boxes where they are while React hides the frame, so a panel comes back scrolled as it was", () => {
    resizable({ current: 600 });
    // As a browser does: an element taken out of the page loses its scroll offsets.
    const remove = Element.prototype.remove;
    vi.spyOn(Element.prototype, "remove").mockImplementation(function (this: Element) {
      for (const element of [this, ...this.querySelectorAll("*")]) element.scrollTop = 0;
      remove.call(this);
    });
    const removeChild = Node.prototype.removeChild;
    vi.spyOn(Node.prototype, "removeChild").mockImplementation(function <T extends Node>(this: Node, child: T): T {
      if (child instanceof Element) for (const element of [child, ...child.querySelectorAll("*")]) element.scrollTop = 0;
      return removeChild.call(this, child) as T;
    });
    const hideable = (hidden: boolean) => <React.Activity mode={hidden ? "hidden" : "visible"}><Screen /></React.Activity>;
    const { rerender } = render(hideable(false));
    const list = panel("Liste");
    screen.getByTestId("liste-Liste").scrollTop = 90;
    rerender(hideable(true));
    rerender(hideable(false));
    expect(panel("Liste")).toBe(list);
    expect(shown("start")).toEqual(["Liste", "Repères"]);
    expect(screen.getByTestId("liste-Liste").scrollTop).toBe(90);
  });

  it("gives the panels back to their slots and leaves no box when the screen stops keeping them", () => {
    resizable({ current: 600 });
    const { rerender } = render(<Screen />);
    rerender(<Screen keep={false} />);
    expect(boxes()).toEqual([]);
    expect(panel("Liste").parentElement).toBe(slot("start"));
    expect(panel("Poste").parentElement).toBe(slot("end"));
  });

  it("warns in development, never in production, of a key given twice, and lays that panel once", () => {
    resizable({ current: 1440 });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const twice = <Workspace canvasLabel="Plan" canvas={null} keepPanels start={[<Tool key="x" name="Liste" />]}
      end={[<Tool key="x" name="Poste" />]} />;
    render(twice);
    expect(shown("start")).toEqual(["Liste"]);
    expect(errors.mock.calls.some(([message]) => /keepPanels/.test(String(message)) && String(message).includes("x"))).toBe(true);
    cleanup();
    errors.mockClear();
    vi.stubEnv("NODE_ENV", "production");
    render(twice);
    expect(errors.mock.calls.some(([message]) => /keepPanels/.test(String(message)))).toBe(false);
  });
});

// The review of keepPanels, 3: the rules that see through a kept box weighed one level more than those they double, and
// the :has() lists raised the weight of the rules for every screen.
describe("Workspace keepPanels, the stylesheet", () => {
  it("names the kept box only inside :where(), so each rule weighs what it weighed without kept panels", () => {
    const sheet = postcss.parse(readFileSync(join(process.cwd(), "src/components/workspace/workspace.module.css"), "utf8"));
    const selectors: string[] = [];
    sheet.walkRules((rule) => {
      if (rule.selector.includes("data-workspace-kept")) selectors.push(...rule.selectors);
    });
    expect(selectors.length).toBeGreaterThan(4);
    for (const selector of selectors) expect(selector.replaceAll(":where([data-workspace-kept])", "")).not.toContain("data-workspace-kept");
  });

  it("lets the column of windows leave once every kept window is closed", () => {
    resizable({ current: 1440 });
    const removeRules = applyWorkspaceRules(["end", "overlay", "kept"]);
    function Windows() {
      const panels = useWorkspacePanels(["postes", "poste"], { postes: true, poste: true });
      const toggle = (name: "postes" | "poste") => () => panels.set(name, panels.open[name] !== true);
      return <Workspace canvasLabel="Plan" canvas={null} keepPanels
        end={[
          <WorkspacePanel key="postes" id="fenetre-postes" title="Postes" control={panels.control("postes")}>liste</WorkspacePanel>,
          <WorkspacePanel key="poste" id="fenetre-poste" title="Poste" control={panels.control("poste")}>fiche</WorkspacePanel>,
        ]}
        startRail={null}
        endRail={<WorkspaceRail label="Fenêtres">
          <WorkspaceRailWindow label="Postes" icon={<ListChecks />} open={panels.open.postes === true} controls="fenetre-postes"
            onToggle={toggle("postes")} />
          <WorkspaceRailWindow label="Poste" icon={<ClipboardList />} open={panels.open.poste === true} controls="fenetre-poste"
            onToggle={toggle("poste")} />
        </WorkspaceRail>} />;
    }
    try {
      render(<Windows />);
      const column = slot("end")!;
      expect(column).toBeVisible();
      const rail = screen.getByRole("toolbar", { name: "Fenêtres" });
      fireEvent.click(within(rail).getByRole("button", { name: "Postes" }));
      expect(column).toBeVisible();
      fireEvent.click(within(rail).getByRole("button", { name: "Poste" }));
      expect(column).not.toBeVisible();
    } finally {
      removeRules();
    }
  });
});

// The review of keepPanels, 2: nothing was rendered on the server nor while the page hydrated, so a full page load showed
// no window until the panels popped in, and the rail's buttons named ids that did not exist.
describe("Workspace keepPanels, on the server and while the page hydrates", () => {
  /** A part of the bottom slot that names itself by an id React makes: the server's ids are the hydration's. */
  function Toolbar() {
    const id = React.useId();
    return <p id={id}>outils</p>;
  }
  function Served({ keep }: Readonly<{ keep: boolean }>) {
    const [narrow, setNarrow] = React.useState(false);
    const part = (name: string) => <WorkspacePanel key={name} id={`fenetre-${name}`} title={name}>{`corps ${name}`}</WorkspacePanel>;
    return <Workspace canvasLabel="Plan" canvas={null} keepPanels={keep} onNarrowChange={setNarrow}
      start={narrow ? [part("Liste")] : null} end={narrow ? [part("Poste")] : [part("Liste"), part("Poste")]} bottom={<Toolbar />} />;
  }
  /** The panels each side slot holds, by their heading, in their order. */
  const held = (root: ParentNode) => Object.fromEntries((["start", "end"] as const).map((side) => [side,
    [...root.querySelector(`[data-workspace-slot="${side}"]`)?.querySelectorAll("h2") ?? []].map((heading) => heading.textContent)]));

  it("renders on the server the HTML a frame without kept panels renders: each panel in its slot", () => {
    const html = renderToString(<Served keep />);
    expect(html).toBe(renderToString(<Served keep={false} />));
    const page = document.createElement("div");
    page.innerHTML = html;
    expect(held(page)).toEqual({ start: [], end: ["Liste", "Poste"] });
    expect(page.querySelector("#fenetre-Liste")?.parentElement).toBe(page.querySelector("[data-workspace-slot=end]"));
  });

  it("hydrates without a word, never commits a slot without its panels, then keeps them across 64rem", async () => {
    const resize = resizable({ current: 1440 });
    const container = document.createElement("div");
    container.innerHTML = renderToString(<Served keep />);
    document.body.append(container);
    const errors = vi.spyOn(console, "error");
    const warnings = vi.spyOn(console, "warn");
    const recoverable = vi.fn();
    const commits: Array<Record<string, Array<string | null>>> = [];
    const served = container.querySelector("#fenetre-Liste");
    const tools = container.querySelector("[data-workspace-slot=bottom] p");
    let root: ReturnType<typeof hydrateRoot> | null = null;
    await act(async () => {
      root = hydrateRoot(container, <React.Profiler id="cadre" onRender={() => commits.push(held(container))}><Served keep /></React.Profiler>,
        { onRecoverableError: recoverable });
    });
    try {
      expect(recoverable).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
      expect(warnings).not.toHaveBeenCalled();
      expect(commits.length).toBeGreaterThan(1);
      for (const commit of commits) expect(commit).toEqual({ start: [], end: ["Liste", "Poste"] });
      // Hydrated, the frame keeps its panels: each one in a box of its own (laid again once, the server's element
      // replaced), the same element across 64rem.
      const list = container.querySelector("#fenetre-Liste")!;
      expect(list).not.toBe(served);
      expect(list.parentElement).toHaveAttribute("data-workspace-kept");
      // What follows the side slots is not laid again by the switch (its keys in the frame): the toolbar is the server's
      // element, so a tool open as the page is served keeps its state.
      expect(tools).not.toBeNull();
      expect(container.querySelector("[data-workspace-slot=bottom] p")).toBe(tools);
      resize(600);
      expect(held(container)).toEqual({ start: ["Liste"], end: ["Poste"] });
      expect(container.querySelector("#fenetre-Liste")).toBe(list);
      resize(1440);
      expect(container.querySelector("#fenetre-Liste")).toBe(list);
    } finally {
      act(() => root?.unmount());
      container.remove();
    }
  });
});
