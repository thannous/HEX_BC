// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  IDENTICAL_SYMBOLS_DISPLAY_DEFAULT, identicalSymbolsDisplayKey, readIdenticalSymbolsDisplay, resetIdenticalSymbolsDisplay,
  subscribeIdenticalSymbolsDisplay, writeIdenticalSymbolsDisplay,
} from "./identical-symbols-display";

const ALICE = identicalSymbolsDisplayKey({ tenantId: "tenant-a", userId: "alice" });
const BOB = identicalSymbolsDisplayKey({ tenantId: "tenant-a", userId: "bob" });

afterEach(() => {
  resetIdenticalSymbolsDisplay(ALICE);
  resetIdenticalSymbolsDisplay(BOB);
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("the identical symbols display a member chose", () => {
  it("starts on the washed plan with the copies in orange", () => {
    expect(readIdenticalSymbolsDisplay(ALICE)).toEqual({ backdrop: "fade", color: "orange", intensity: "medium" });
  });

  it("keeps each member's choice apart on one device, and gives it back after a reload", () => {
    writeIdenticalSymbolsDisplay(ALICE, { backdrop: "veil", color: "navy", intensity: "strong" });
    expect(readIdenticalSymbolsDisplay(BOB)).toEqual(IDENTICAL_SYMBOLS_DISPLAY_DEFAULT);
    expect(JSON.parse(window.localStorage.getItem(ALICE)!)).toEqual({ backdrop: "veil", color: "navy", intensity: "strong" });
    expect(readIdenticalSymbolsDisplay(ALICE)).toEqual({ backdrop: "veil", color: "navy", intensity: "strong" });
  });

  it("completes a stored entry it cannot fully read with the default, and survives one that is not JSON", () => {
    window.localStorage.setItem(ALICE, JSON.stringify({ backdrop: "veil", color: "violet" }));
    expect(readIdenticalSymbolsDisplay(ALICE)).toEqual({ backdrop: "veil", color: "orange", intensity: "medium" });
    window.localStorage.setItem(ALICE, "{not json");
    expect(readIdenticalSymbolsDisplay(ALICE)).toEqual(IDENTICAL_SYMBOLS_DISPLAY_DEFAULT);
  });

  it("gives the same value to repeated reads of one entry, so a store hook does not render forever", () => {
    writeIdenticalSymbolsDisplay(ALICE, { backdrop: "fade", color: "green", intensity: "light" });
    expect(readIdenticalSymbolsDisplay(ALICE)).toBe(readIdenticalSymbolsDisplay(ALICE));
  });

  it("tells this page's readers of a change and of a reset to the default", () => {
    const listener = vi.fn();
    const stop = subscribeIdenticalSymbolsDisplay(listener);
    writeIdenticalSymbolsDisplay(ALICE, { backdrop: "veil", color: "red", intensity: "medium" });
    resetIdenticalSymbolsDisplay(ALICE);
    stop();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(readIdenticalSymbolsDisplay(ALICE)).toEqual(IDENTICAL_SYMBOLS_DISPLAY_DEFAULT);
  });

  it("hears another tab's choice", () => {
    const listener = vi.fn();
    const stop = subscribeIdenticalSymbolsDisplay(listener);
    window.dispatchEvent(new StorageEvent("storage", { key: ALICE }));
    window.dispatchEvent(new StorageEvent("storage", { key: "another-feature" }));
    stop();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("keeps a choice for the page when the browser refuses to store it", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    writeIdenticalSymbolsDisplay(ALICE, { backdrop: "veil", color: "blue", intensity: "light" });
    expect(readIdenticalSymbolsDisplay(ALICE)).toEqual({ backdrop: "veil", color: "blue", intensity: "light" });
  });

  it("ignores a value outside the palette", () => {
    writeIdenticalSymbolsDisplay(ALICE, { backdrop: "veil", color: "violet" as never, intensity: "light" });
    expect(readIdenticalSymbolsDisplay(ALICE)).toEqual(IDENTICAL_SYMBOLS_DISPLAY_DEFAULT);
  });
});
