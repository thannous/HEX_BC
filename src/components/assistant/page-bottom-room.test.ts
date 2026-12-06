import { afterEach, expect, it } from "vitest";

import { assistantRoom, bottomBandTop, PAGE_BOTTOM_BAND_ATTRIBUTE, stickyBottomBands } from "./page-bottom-room";

/** A band of the page laid where the test says, the window being `innerHeight` tall. */
function band(top: number, height: number, position = "sticky") {
  const element = document.createElement("div");
  element.setAttribute(PAGE_BOTTOM_BAND_ATTRIBUTE, "");
  element.style.position = position;
  element.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: top, width: 800, height });
  document.body.append(element);
  return element;
}

afterEach(() => document.body.replaceChildren());

it("floats nothing higher without a band", () => {
  expect(bottomBandTop(stickyBottomBands())).toBe(0);
});

it("floats above a band stuck to the bottom edge, and above it still at the page's end", () => {
  const bottom = window.innerHeight;
  // Stuck above the shell's status bar (48 px).
  band(bottom - 48 - 88, 88);
  expect(bottomBandTop(stickyBottomBands())).toBe(48 + 88);
  document.body.replaceChildren();
  // At the page's end, a little higher than stuck.
  band(bottom - 80 - 88, 88);
  expect(bottomBandTop(stickyBottomBands())).toBe(80 + 88);
});

it("leaves alone a band far from the bottom, or out of the window", () => {
  const bottom = window.innerHeight;
  band(bottom - 400, 88);
  band(bottom + 20, 88);
  expect(bottomBandTop(stickyBottomBands())).toBe(0);
});

it("counts neither a band kept mounted under `hidden` nor one that does not stick", () => {
  const bottom = window.innerHeight;
  const page = document.createElement("div");
  page.hidden = true;
  document.body.append(page);
  page.append(band(bottom - 48 - 88, 88));
  // The estimate's totals on a phone: in the flow, not stuck.
  band(bottom - 48 - 88, 88, "static");
  expect(stickyBottomBands()).toEqual([]);
});

it("keeps room for what the assistant covers now, never more than the panel opened on one question", () => {
  const cap = 272;
  const room = (shown: Partial<Parameters<typeof assistantRoom>[0]>) => assistantRoom({ open: false, wide: true, panel: 0, pill: 0, cap, ...shown });
  // Nothing covered, nothing kept: folded under 64rem (no pill), or nothing measured.
  expect(room({ wide: false, pill: 44 })).toBe(0);
  expect(room({})).toBe(0);
  // Folded from 64rem, the pill and a gap above the page's last line; open, the panel instead of the pill: the room
  // grows by what is shown.
  const pill = room({ pill: 44 });
  expect(pill).toBeGreaterThan(44);
  expect(room({ pill: 54 }) - pill).toBe(54 - 44);
  expect(room({ open: true, panel: 180, pill: 44 }) - pill).toBe(180 - 44);
  // Unfolded, the conversation covers the page and pushes nothing: the cap, however tall it is.
  expect(room({ open: true, panel: 620 })).toBe(cap);
  expect(room({ open: true, panel: cap * 3 })).toBe(cap);
});
