import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Disclosure } from "@/components/ui/disclosure";
import { RevealOnHash } from "@/components/ui/reveal-on-hash";

// Fictional plans of a fictional affaire.
const Field = () => <input aria-label="Plan fictif" />;

describe("Disclosure", () => {
  it("is a button named by its label and count that opens its content on demand", () => {
    render(
      <Disclosure label="Plans écartés" count={2}>
        <ul aria-label="Plans écartés de cette analyse"><li>Plan B.pdf</li></ul>
      </Disclosure>,
    );
    const trigger = screen.getByRole("button", { name: "Plans écartés 2" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    // Folded, the content stays in the document but is not shown.
    expect(screen.getByText("Plan B.pdf")).not.toBeVisible();
    expect(document.getElementById(trigger.getAttribute("aria-controls")!)).toContainElement(screen.getByText("Plan B.pdf"));
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("list", { name: "Plans écartés de cette analyse" })).toBeVisible();
    fireEvent.click(trigger);
    expect(screen.getByText("Plan B.pdf")).not.toBeVisible();
  });

  it("shows its content in place while there is nothing to fold, and keeps it mounted when the row comes", () => {
    const view = (folds: boolean) => <Disclosure label="Plans écartés" count={1} folds={folds}><Field /></Disclosure>;
    const { rerender } = render(view(false));
    expect(screen.queryByRole("button", { name: "Plans écartés 1" })).toBeNull();
    const field = screen.getByRole("textbox", { name: "Plan fictif" });
    expect(field).toBeVisible();
    // The row is offered: the same field, folded away; then nothing to fold again, the same field in place.
    rerender(view(true));
    expect(screen.getByRole("button", { name: "Plans écartés 1" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("textbox", { name: "Plan fictif", hidden: true })).toBe(field);
    expect(field).not.toBeVisible();
    rerender(view(false));
    expect(screen.getByRole("textbox", { name: "Plan fictif" })).toBe(field);
    expect(field).toBeVisible();
  });

  it("gives the focus to its own button when it folds by itself while the focus is in it", () => {
    const view = (folds: boolean, open?: boolean) =>
      <Disclosure label="Plans écartés" count={1} folds={folds} open={open}><Field /></Disclosure>;
    const { rerender } = render(view(false));
    screen.getByRole("textbox", { name: "Plan fictif" }).focus();
    // Its owner offers the row while the person types in it: the focus is not lost to the page.
    rerender(view(true));
    const button = screen.getByRole("button", { name: "Plans écartés 1" });
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-expanded", "false");
    // Controlled: opened by its owner, then closed by its owner while the focus is inside.
    rerender(view(true, true));
    screen.getByRole("textbox", { name: "Plan fictif" }).focus();
    rerender(view(true, false));
    expect(button).toHaveFocus();
  });

  it("leaves the focus alone when it folds while the focus is elsewhere", () => {
    const view = (folds: boolean) => <><button type="button">Ailleurs</button>
      <Disclosure label="Plans écartés" count={1} folds={folds}><Field /></Disclosure></>;
    const { rerender } = render(view(false));
    screen.getByRole("button", { name: "Ailleurs" }).focus();
    rerender(view(true));
    expect(screen.getByRole("button", { name: "Ailleurs" })).toHaveFocus();
  });

  it("follows the state it is given when controlled", () => {
    const change = vi.fn();
    render(<Disclosure label="Historique de la liste" open onOpenChange={change}><p>Révision 1</p></Disclosure>);
    expect(screen.getByText("Révision 1")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Historique de la liste" }));
    expect(change).toHaveBeenCalledWith(false);
    expect(screen.getByText("Révision 1")).toBeVisible();
  });
});

describe("Disclosure found in the page", () => {
  it("keeps its folded content findable by the browser's search, and opens when the search shows a match", () => {
    const change = vi.fn();
    render(<Disclosure label="Plans écartés" count={1} onOpenChange={change}><p>Plan B.pdf</p></Disclosure>);
    const trigger = screen.getByRole("button", { name: "Plans écartés 1" });
    const content = document.getElementById(trigger.getAttribute("aria-controls")!)!;
    // Only a browser searches the page: it reveals the match and says so with « beforematch ».
    expect(content).toHaveAttribute("hidden", "until-found");
    act(() => {
      content.removeAttribute("hidden");
      content.dispatchEvent(new Event("beforematch"));
    });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(change).toHaveBeenCalledWith(true);
    expect(screen.getByText("Plan B.pdf")).toBeVisible();
    // Folded again by the person, it stays findable.
    fireEvent.click(trigger);
    expect(screen.getByText("Plan B.pdf")).not.toBeVisible();
    expect(content).toHaveAttribute("hidden", "until-found");
  });
});

describe("RevealOnHash", () => {
  const observers: Array<{ callback: () => void; disconnect: ReturnType<typeof vi.fn> }> = [];
  class FakeResizeObserver {
    disconnect = vi.fn();
    constructor(callback: () => void) { observers.push({ callback, disconnect: this.disconnect }); }
    observe() {}
  }

  const scrollIntoView = Element.prototype.scrollIntoView;
  afterEach(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
    observers.length = 0;
    window.history.replaceState(null, "", "/");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  // Each case opens its own page: what a person did is kept per address, as the browser keeps one module for the tab.
  let page = 0;
  function open(hash: string) {
    page += 1;
    window.history.replaceState(null, "", `/affaire-${page}/takeoff?postes=liste#${hash}`);
  }

  function renderTarget() {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(
      <section id="liste" tabIndex={-1} aria-label="Liste">
        <RevealOnHash targetId="liste" focusId="liste" />
        <button type="button">Ajouter</button>
      </section>,
    );
    return scroll;
  }

  it("brings the part the address names into view and gives it the focus", () => {
    open("liste");
    const scroll = renderTarget();
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    expect(screen.getByRole("region", { name: "Liste" })).toHaveFocus();
  });

  it("keeps it in view while the page above settles, until the person takes over", () => {
    open("liste");
    const scroll = renderTarget();
    scroll.mockClear();
    act(() => observers[0].callback());
    expect(scroll).toHaveBeenCalledTimes(1);
    fireEvent.wheel(window);
    expect(observers[0].disconnect).toHaveBeenCalled();
  });

  it("stops following once the page has settled", () => {
    vi.useFakeTimers();
    open("liste");
    renderTarget();
    act(() => vi.advanceTimersByTime(4000));
    expect(observers[0].disconnect).toHaveBeenCalled();
  });

  it("leaves the page as it is when the address names another part", () => {
    open("ailleurs");
    const scroll = renderTarget();
    expect(scroll).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Liste" })).not.toHaveFocus();
  });

  // The part streams in after the person has done something on the page: they have moved on, and are left there.
  it.each([
    ["pressed a key", () => fireEvent.keyDown(document.body, { key: "ArrowDown" })],
    ["pressed the pointer", () => fireEvent.pointerDown(document.body)],
    ["scrolled with the wheel", () => fireEvent.wheel(window)],
    ["scrolled by touch", () => fireEvent.touchStart(window)],
    ["moved the focus", () => screen.getByRole("button", { name: "Plus haut" }).focus()],
  ])("does nothing once the person has %s since the page opened", (_, actOnPage) => {
    open("liste");
    render(<button type="button">Plus haut</button>);
    actOnPage();
    const scroll = renderTarget();
    expect(scroll).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Liste" })).not.toHaveFocus();
    expect(observers).toHaveLength(0);
  });

  it("counts what was done on the previous page as the way here, not as moving on", () => {
    open("ailleurs");
    // The click on the link that leads to the list was made under the previous address.
    fireEvent.pointerDown(document.body);
    open("liste");
    const scroll = renderTarget();
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    expect(screen.getByRole("region", { name: "Liste" })).toHaveFocus();
  });

  it("brings the part into view when the person follows a link to it on the same page", () => {
    open("ailleurs");
    const scroll = renderTarget();
    expect(scroll).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    act(() => {
      window.history.replaceState(null, "", window.location.href.replace("#ailleurs", "#liste"));
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    expect(screen.getByRole("region", { name: "Liste" })).toHaveFocus();
  });
});
