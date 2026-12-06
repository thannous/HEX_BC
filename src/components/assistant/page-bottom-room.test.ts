import { afterEach, expect, it } from "vitest";

import { bottomBandTop, PAGE_BOTTOM_BAND_ATTRIBUTE } from "./page-bottom-room";

/** A band of the page laid where the test says, the window being `innerHeight` tall. */
function band(top: number, height: number) {
  const element = document.createElement("div");
  element.setAttribute(PAGE_BOTTOM_BAND_ATTRIBUTE, "");
  element.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: top, width: 800, height });
  document.body.append(element);
  return element;
}

afterEach(() => document.body.replaceChildren());

it("floats nothing higher without a band", () => {
  expect(bottomBandTop()).toBe(0);
});

it("floats above a band stuck to the bottom edge, and above it still at the page's end", () => {
  const bottom = window.innerHeight;
  // Stuck above the shell's status bar (48 px).
  band(bottom - 48 - 88, 88);
  expect(bottomBandTop()).toBe(48 + 88);
  document.body.replaceChildren();
  // At the page's end, a little higher than stuck.
  band(bottom - 80 - 88, 88);
  expect(bottomBandTop()).toBe(80 + 88);
});

it("leaves alone a band far from the bottom, or out of the window", () => {
  const bottom = window.innerHeight;
  band(bottom - 400, 88);
  band(bottom + 20, 88);
  expect(bottomBandTop()).toBe(0);
});
