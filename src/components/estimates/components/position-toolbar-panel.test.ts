import { afterEach, expect, it, vi } from "vitest";

import { positionToolbarPanel, TOOLBAR_PANEL_ROOM_CLASS } from "./position-toolbar-panel";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// jsdom lays nothing out: the panel is laid where its right offset puts it under its trigger, as a browser would.
function layOutPanel(anchorBox: () => { left: number; width: number }, panelWidth: number) {
  const anchor = document.createElement("div");
  const panel = anchor.appendChild(document.createElement("div"));
  vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(() => DOMRect.fromRect({ x: anchorBox().left, width: anchorBox().width, height: 40 }));
  vi.spyOn(panel, "getBoundingClientRect").mockImplementation(() => {
    const right = anchorBox().left + anchorBox().width - (Number.parseFloat(panel.style.right) || 0);
    return DOMRect.fromRect({ x: right - panelWidth, width: panelWidth, height: 300 });
  });
  return panel;
}

it("keeps a wrapped menu within the screen and aligns it with its trigger's end again when the ribbon widens", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  let trigger = { left: 22, width: 100 };
  const panel = layOutPanel(() => trigger, 380);
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(768);
  const close = positionToolbarPanel(panel);
  try {
    // Right-aligned on a trigger wrapped to the row's start, it would run off the screen's left edge.
    let box = panel.getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(768);
    trigger = { left: 580, width: 100 };
    window.dispatchEvent(new Event("resize"));
    box = panel.getBoundingClientRect();
    expect(box.right).toBe(680);
  } finally {
    close?.();
  }
});

/** The height the browser gives the panel: its content, capped by the room its class leaves it (min(), calc() and
 *  var() of TOOLBAR_PANEL_ROOM_CLASS, read from the panel and the page as a browser would). */
function shownHeight(panel: HTMLElement, content: number, page: { height: number; band: number; gap: number }) {
  const room = TOOLBAR_PANEL_ROOM_CLASS.match(/^max-h-\[(.+)\]$/)![1].replaceAll("_", " ")
    .replace(/var\((--[\w-]+)(?:,([^)]*))?\)/g, (_, name: string, fallback = "") => {
      if (name === "--shell-bottom-offset") return `${page.band}px`;
      if (name === "--space-2") return `${page.gap}px`;
      return panel.style.getPropertyValue(name) || fallback;
    })
    .replace("100dvh", `${page.height}px`);
  const arithmetic = room.replaceAll("px", "").replaceAll("calc(", "(").replaceAll("min(", "Math.min(");
  expect(arithmetic.replaceAll("Math.min", ""), "every length resolved in pixels").toMatch(/^[\d.\s+\-(),]*$/);
  return Math.min(content, Function(`return ${arithmetic};`)() as number);
}

// The redesign's critical run: under the grown shell the « Affichage » panel ran its last action (« Ouvrir le
// paramétrage du devis ») under the status bar, its height capped from the viewport alone.
it("ends a long panel above the shell's bottom band wherever it starts, and as the page scrolls", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const page = { height: 812, band: 56, gap: 8 };
  const anchor = document.createElement("div");
  const panel = anchor.appendChild(document.createElement("div"));
  let top = 196;
  vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(() => DOMRect.fromRect({ x: 600, width: 100, height: 40 }));
  vi.spyOn(panel, "getBoundingClientRect").mockImplementation(() => DOMRect.fromRect({ x: 320, y: top, width: 380, height: 300 }));
  const close = positionToolbarPanel(panel);
  try {
    const bottom = () => top + shownHeight(panel, 2000, page);
    expect(bottom()).toBeLessThanOrEqual(page.height - page.band);
    const before = shownHeight(panel, 2000, page);
    // Scrolled: the panel starts higher, and its room follows, still ending above the band.
    top = 120;
    window.dispatchEvent(new Event("scroll"));
    expect(bottom()).toBeLessThanOrEqual(page.height - page.band);
    expect(shownHeight(panel, 2000, page)).toBeGreaterThan(before);
  } finally {
    close?.();
  }
});
