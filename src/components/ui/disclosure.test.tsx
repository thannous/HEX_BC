import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Disclosure } from "@/components/ui/disclosure";
import { RevealOnHash } from "@/components/ui/reveal-on-hash";

// Fictional plans of a fictional affaire.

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

  it("follows the state it is given when controlled", () => {
    const change = vi.fn();
    render(<Disclosure label="Historique de la liste" open onOpenChange={change}><p>Révision 1</p></Disclosure>);
    expect(screen.getByText("Révision 1")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Historique de la liste" }));
    expect(change).toHaveBeenCalledWith(false);
    expect(screen.getByText("Révision 1")).toBeVisible();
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

  function renderTarget(hash: string) {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    window.history.replaceState(null, "", `/#${hash}`);
    render(
      <section id="liste" tabIndex={-1} aria-label="Liste">
        <RevealOnHash targetId="liste" focusId="liste" />
        <button type="button">Ajouter</button>
      </section>,
    );
    return scroll;
  }

  it("brings the part the address names into view and gives it the focus", () => {
    const scroll = renderTarget("liste");
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    expect(screen.getByRole("region", { name: "Liste" })).toHaveFocus();
  });

  it("keeps it in view while the page above settles, until the member takes over", () => {
    const scroll = renderTarget("liste");
    scroll.mockClear();
    act(() => observers[0].callback());
    expect(scroll).toHaveBeenCalledTimes(1);
    fireEvent.wheel(window);
    expect(observers[0].disconnect).toHaveBeenCalled();
  });

  it("stops following once the page has settled", () => {
    vi.useFakeTimers();
    renderTarget("liste");
    act(() => vi.advanceTimersByTime(4000));
    expect(observers[0].disconnect).toHaveBeenCalled();
  });

  it("leaves the page as it is when the address names another part", () => {
    const scroll = renderTarget("ailleurs");
    expect(scroll).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Liste" })).not.toHaveFocus();
  });
});
