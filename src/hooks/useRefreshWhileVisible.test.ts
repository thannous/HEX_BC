import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useRefreshWhileVisible } from "./useRefreshWhileVisible";

const MINUTE = 60_000;
let visibility: DocumentVisibilityState;

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("refreshes every interval while visible and never while hidden", () => {
  const refresh = vi.fn();
  renderHook(() => useRefreshWhileVisible(refresh, MINUTE));
  vi.advanceTimersByTime(3 * MINUTE);
  expect(refresh).toHaveBeenCalledTimes(3);
  setVisibility("hidden");
  vi.advanceTimersByTime(60 * MINUTE);
  expect(refresh).toHaveBeenCalledTimes(3);
});

it("refreshes at once when the tab returns after a full interval, and not when it returns sooner", () => {
  const refresh = vi.fn();
  renderHook(() => useRefreshWhileVisible(refresh, MINUTE));
  vi.advanceTimersByTime(10_000);
  setVisibility("hidden");
  vi.advanceTimersByTime(20_000);
  setVisibility("visible");
  expect(refresh).not.toHaveBeenCalled();
  setVisibility("hidden");
  vi.advanceTimersByTime(5 * MINUTE);
  setVisibility("visible");
  expect(refresh).toHaveBeenCalledTimes(1);
});
