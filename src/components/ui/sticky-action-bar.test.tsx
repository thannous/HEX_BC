import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StickyActionBar } from "@/components/ui/sticky-action-bar";

// A fictional template page.

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The room a scroller keeps clear at its end when it brings a field into view, in pixels, for a shell band of `band`. */
function roomAtEnd(scroller: HTMLElement, band: number): number {
  const value = scroller.style.getPropertyValue("scroll-padding-block-end").replaceAll(/var\(--shell-bottom-offset[^)]*\)/g, `${band}px`);
  return [...value.matchAll(/(\d+(?:\.\d+)?)px/g)].reduce((sum, [, amount]) => sum + Number(amount), 0);
}

describe("StickyActionBar", () => {
  it("keeps a field the keyboard reaches clear of the bar as the bar measures, as it wraps, and gives the room back", () => {
    // The bar's height as the browser lays it out: one line, then two once its actions wrap.
    let barHeight = 73;
    let resized = () => undefined as void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resized = callback; }
      observe() {}
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const height = this.dataset.slot === "sticky-action-bar" ? barHeight : 0;
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height, toJSON: () => ({}) } as DOMRect;
    });

    const { unmount } = render(
      <main style={{ overflowY: "auto", scrollPaddingBlockEnd: "1rem" }} aria-label="Gabarit">
        <label>Titre du gabarit <input defaultValue="Plomberie d’essai" /></label>
        <StickyActionBar label="Publication du gabarit">
          <button type="button">Publier la version 2</button>
        </StickyActionBar>
      </main>,
    );
    // What scrolls the page is the page's own scroller, not the document.
    const scroller = screen.getByRole("main", { name: "Gabarit" });
    const band = 56;
    // A field the keyboard reaches stops clear of the shell's band and of the bar, as tall as the bar measures.
    expect(roomAtEnd(scroller, band)).toBeGreaterThanOrEqual(band + barHeight);
    expect(document.documentElement.style.getPropertyValue("scroll-padding-block-end")).toBe("");

    barHeight = 121;
    act(() => resized());
    expect(roomAtEnd(scroller, band)).toBeGreaterThanOrEqual(band + barHeight);

    unmount();
    expect(scroller.style.getPropertyValue("scroll-padding-block-end")).toBe("1rem");
  });

  it("falls back to the document when nothing around the bar scrolls, and gives the document its own value back", () => {
    const barHeight = 64;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const height = this.dataset.slot === "sticky-action-bar" ? barHeight : 0;
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height, toJSON: () => ({}) } as DOMRect;
    });
    const page = document.documentElement;
    page.style.setProperty("scroll-padding-block-end", "2rem");
    try {
      const { unmount } = render(
        <div>
          <label>Titre du gabarit <input defaultValue="Plomberie d’essai" /></label>
          <StickyActionBar label="Publication du gabarit"><button type="button">Publier la version 2</button></StickyActionBar>
        </div>,
      );
      expect(roomAtEnd(page, 56)).toBeGreaterThanOrEqual(56 + barHeight);
      unmount();
      expect(page.style.getPropertyValue("scroll-padding-block-end")).toBe("2rem");
    } finally {
      page.style.removeProperty("scroll-padding-block-end");
    }
  });
});
