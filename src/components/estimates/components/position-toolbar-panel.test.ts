import { afterEach, expect, it, vi } from "vitest";

import { positionToolbarPanel, TOOLBAR_PANEL_TOP_PROPERTY } from "./position-toolbar-panel";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps a wrapped menu reachable and restores right alignment when the ribbon widens", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const anchor = document.createElement("div");
  const panel = anchor.appendChild(document.createElement("div"));
  const rect = (left: number, width: number) => DOMRect.fromRect({ x: left, width, height: 40 });
  const trigger = vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(() => rect(22, 100));
  vi.spyOn(panel, "getBoundingClientRect").mockImplementation(() => rect(0, 380));
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(768);
  const close = positionToolbarPanel(panel);
  try {
    expect(panel.style.right).toBe("-258px");
    trigger.mockImplementation(() => rect(580, 100));
    window.dispatchEvent(new Event("resize"));
    expect(panel.style.right).toBe("0px");
  } finally {
    close?.();
  }
});

// The redesign's critical run: under the grown shell the « Affichage » panel ran its last action (« Ouvrir le
// paramétrage du devis ») under the status bar, its height capped from the viewport alone.
it("tells the panel where it starts, so its room ends above the shell's bottom band, and follows the page's scroll", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const anchor = document.createElement("div");
  const panel = anchor.appendChild(document.createElement("div"));
  let top = 196;
  vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(() => DOMRect.fromRect({ x: 600, width: 100, height: 40 }));
  vi.spyOn(panel, "getBoundingClientRect").mockImplementation(() => DOMRect.fromRect({ x: 320, y: top, width: 380, height: 300 }));
  const close = positionToolbarPanel(panel);
  try {
    expect(panel.style.getPropertyValue(TOOLBAR_PANEL_TOP_PROPERTY)).toBe(`${top}px`);
    top = 120;
    window.dispatchEvent(new Event("scroll"));
    expect(panel.style.getPropertyValue(TOOLBAR_PANEL_TOP_PROPERTY)).toBe(`${top}px`);
  } finally {
    close?.();
  }
});
