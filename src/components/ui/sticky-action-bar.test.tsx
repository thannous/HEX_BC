import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StickyActionBar } from "@/components/ui/sticky-action-bar";

// A fictional template page.

afterEach(() => {
  vi.restoreAllMocks();
});

describe("StickyActionBar", () => {
  it("keeps what the keyboard reaches above the bar, and gives the page back its padding when it leaves", () => {
    const root = document.documentElement;
    root.style.setProperty("scroll-padding-block-end", "1rem");
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const height = this.dataset.slot === "sticky-action-bar" ? 73 : 0;
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height, toJSON: () => ({}) } as DOMRect;
    });

    const { unmount } = render(
      <main>
        <label>Titre du gabarit <input defaultValue="Plomberie d’essai" /></label>
        <StickyActionBar label="Publication du gabarit">
          <button type="button">Publier la version 2</button>
        </StickyActionBar>
      </main>,
    );
    const bar = screen.getByRole("region", { name: "Publication du gabarit" });
    const room = root.style.getPropertyValue("scroll-padding-block-end");
    // The padding at the scroller's end holds the shell's bottom band and the bar's own measured height.
    expect(room).toContain("--shell-bottom-offset");
    expect(room).toContain(`${Math.ceil(bar.getBoundingClientRect().height)}px`);

    unmount();
    expect(root.style.getPropertyValue("scroll-padding-block-end")).toBe("1rem");
    root.style.removeProperty("scroll-padding-block-end");
  });
});
