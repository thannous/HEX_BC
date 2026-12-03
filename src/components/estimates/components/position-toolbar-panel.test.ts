import { afterEach, expect, it, vi } from "vitest";

import { positionToolbarPanel } from "./position-toolbar-panel";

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
