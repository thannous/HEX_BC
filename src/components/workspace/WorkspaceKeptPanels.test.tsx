import { act, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Workspace, WorkspacePanel } from "@/components/workspace";

// A screen that lays its panels out by the workspace's width, as « Détail du poste » does: under 64rem the list and the
// marks in the start column and the post in the end one; from 64rem every one in the end column, in another order.

const mounts: string[] = [];
afterEach(() => {
  mounts.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

function Screen({ extra = false, without = null, keep = true }: { extra?: boolean; without?: string | null; keep?: boolean }) {
  const [narrow, setNarrow] = React.useState(false);
  const panel = (name: string) => (name === without ? null : <Tool key={name} name={name} />);
  const list = panel("Liste");
  const marks = panel("Repères");
  const post = panel("Poste");
  const layers = extra ? panel("Calques") : null;
  return (
    <Workspace canvasLabel="Plan" canvas={null} keepPanels={keep} onNarrowChange={setNarrow}
      start={narrow ? <>{list}{marks}{layers}</> : null}
      end={narrow ? [post] : [list, post, layers, marks]} />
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
