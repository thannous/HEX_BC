import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { keyboardInset, useKeyboardInset, useVisibleViewportHeight } from "./useKeyboardInset";

const original = Object.getOwnPropertyDescriptor(window, "visualViewport");

/** A visual viewport the test moves as a keyboard would. */
function fakeViewport(height: number) {
  const target = new EventTarget() as EventTarget & { height: number; offsetTop: number };
  target.height = height;
  target.offsetTop = 0;
  Object.defineProperty(window, "visualViewport", { configurable: true, value: target });
  return target;
}

afterEach(() => {
  if (original) Object.defineProperty(window, "visualViewport", original);
  else Reflect.deleteProperty(window, "visualViewport");
});

it("reads no keyboard without the Visual Viewport API", () => {
  Object.defineProperty(window, "visualViewport", { configurable: true, value: null });
  expect(keyboardInset()).toBe(0);
});

it("follows the keyboard as it opens and closes", () => {
  const viewport = fakeViewport(window.innerHeight);
  const { result } = renderHook(() => useKeyboardInset());
  const { result: height } = renderHook(() => useVisibleViewportHeight());
  expect(result.current).toBe(0);

  act(() => {
    viewport.height = window.innerHeight - 320;
    viewport.dispatchEvent(new Event("resize"));
  });
  expect(result.current).toBe(320);

  // The page scrolled under the keyboard: the visual viewport moved down, the keyboard's height is the same.
  act(() => {
    viewport.offsetTop = 120;
    viewport.height = window.innerHeight - 440;
    viewport.dispatchEvent(new Event("scroll"));
  });
  expect(result.current).toBe(320);
  expect(height.current).toBe(window.innerHeight - 440);

  act(() => {
    viewport.offsetTop = 0;
    viewport.height = window.innerHeight;
    viewport.dispatchEvent(new Event("resize"));
  });
  expect(result.current).toBe(0);
  expect(height.current).toBe(window.innerHeight);
});
