// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  HAND_STROKE_SHAPE_DEFAULT, HAND_STROKE_STYLE_DEFAULT, HAND_STROKE_STYLES_DEFAULT, handStrokeStylesKey, handTraceGesture, planTraceDash, planTraceStrokeOf,
  readHandStrokeStyles, resetHandStrokeStyle, subscribeHandStrokeStyles, writeHandStrokeStyle,
} from "./hand-stroke-style";

const ALICE = handStrokeStylesKey({ tenantId: "tenant-a", userId: "alice" });
const BOB = handStrokeStylesKey({ tenantId: "tenant-a", userId: "bob" });

afterEach(() => {
  for (const key of [ALICE, BOB]) for (const tool of ["trace", "follow", "fill", "shape"] as const) resetHandStrokeStyle(key, tool);
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("the look of the poste's tracés a member chose, per gesture", () => {
  it("starts on the board's tracé blue, medium and solid, for every gesture, and the shapes in orange", () => {
    expect(readHandStrokeStyles(ALICE)).toEqual({
      trace: { color: "blue", weight: "medium", pattern: "solid" },
      follow: { color: "blue", weight: "medium", pattern: "solid" },
      fill: { color: "blue", weight: "medium", pattern: "solid" },
      shape: { color: "orange", weight: "medium", pattern: "solid" },
    });
  });

  it("keeps the shapes' look apart from the measures', back to its own orange", () => {
    writeHandStrokeStyle(ALICE, "shape", { color: "green", pattern: "dotted" });
    expect(readHandStrokeStyles(ALICE).shape).toEqual({ color: "green", weight: "medium", pattern: "dotted" });
    expect(readHandStrokeStyles(ALICE).trace).toEqual(HAND_STROKE_STYLE_DEFAULT);
    resetHandStrokeStyle(ALICE, "shape");
    expect(readHandStrokeStyles(ALICE).shape).toEqual(HAND_STROKE_SHAPE_DEFAULT);
    expect(window.localStorage.getItem(ALICE)).toBeNull();
  });

  it("changes one gesture's look and leaves the others, each member's apart on one device, kept after a reload", () => {
    writeHandStrokeStyle(ALICE, "follow", { color: "orange" });
    writeHandStrokeStyle(ALICE, "follow", { weight: "thick", pattern: "dashed" });
    expect(readHandStrokeStyles(ALICE).follow).toEqual({ color: "orange", weight: "thick", pattern: "dashed" });
    expect(readHandStrokeStyles(ALICE).trace).toEqual(HAND_STROKE_STYLE_DEFAULT);
    expect(readHandStrokeStyles(BOB)).toEqual(HAND_STROKE_STYLES_DEFAULT);
    expect(JSON.parse(window.localStorage.getItem(ALICE)!).follow).toEqual({ color: "orange", weight: "thick", pattern: "dashed" });
  });

  it("puts one gesture back to the default, and forgets the entry once every gesture is back", () => {
    writeHandStrokeStyle(ALICE, "trace", { color: "red" });
    writeHandStrokeStyle(ALICE, "fill", { pattern: "dotted" });
    resetHandStrokeStyle(ALICE, "trace");
    expect(readHandStrokeStyles(ALICE).trace).toEqual(HAND_STROKE_STYLE_DEFAULT);
    expect(readHandStrokeStyles(ALICE).fill.pattern).toBe("dotted");
    resetHandStrokeStyle(ALICE, "fill");
    expect(window.localStorage.getItem(ALICE)).toBeNull();
  });

  it("completes a stored entry it cannot fully read with the default, and survives one that is not JSON", () => {
    window.localStorage.setItem(ALICE, JSON.stringify({ trace: { color: "violet", weight: "thick" }, follow: "green" }));
    expect(readHandStrokeStyles(ALICE)).toEqual({
      trace: { color: "blue", weight: "thick", pattern: "solid" },
      follow: HAND_STROKE_STYLE_DEFAULT,
      fill: HAND_STROKE_STYLE_DEFAULT,
      shape: HAND_STROKE_SHAPE_DEFAULT,
    });
    window.localStorage.setItem(ALICE, "{not json");
    expect(readHandStrokeStyles(ALICE)).toEqual(HAND_STROKE_STYLES_DEFAULT);
  });

  it("gives the same value to repeated reads of one entry, so a store hook does not render forever", () => {
    writeHandStrokeStyle(ALICE, "trace", { color: "green" });
    expect(readHandStrokeStyles(ALICE)).toBe(readHandStrokeStyles(ALICE));
  });

  it("tells this page's readers of a change and of a reset, and hears another tab's choice", () => {
    const listener = vi.fn();
    const stop = subscribeHandStrokeStyles(listener);
    writeHandStrokeStyle(ALICE, "trace", { color: "navy" });
    resetHandStrokeStyle(ALICE, "trace");
    window.dispatchEvent(new StorageEvent("storage", { key: ALICE }));
    window.dispatchEvent(new StorageEvent("storage", { key: "another-feature" }));
    stop();
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("keeps a choice for the page when the browser refuses to store it", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    writeHandStrokeStyle(ALICE, "trace", { weight: "fine" });
    expect(readHandStrokeStyles(ALICE).trace).toEqual({ color: "blue", weight: "fine", pattern: "solid" });
  });

  it("ignores a value outside the palette", () => {
    writeHandStrokeStyle(ALICE, "trace", { color: "violet" as never });
    expect(readHandStrokeStyles(ALICE)).toEqual(HAND_STROKE_STYLES_DEFAULT);
  });
});

describe("which gesture laid a tracé", () => {
  it("is « Tracer » by hand, « Suivre un trait » for a length on the drawing, « Remplir une zone » for a surface on it", () => {
    expect(handTraceGesture({ origin: "hand", shape: { kind: "length" } })).toBe("trace");
    expect(handTraceGesture({ origin: "hand", shape: { kind: "surface" } })).toBe("trace");
    expect(handTraceGesture({ origin: "drawing", shape: { kind: "length" } })).toBe("follow");
    expect(handTraceGesture({ origin: "drawing", shape: { kind: "surface" } })).toBe("fill");
  });
});

describe("a look as the plan draws it", () => {
  it("draws the default exactly as tracés were drawn before: the measure's blue and tint, 3 px, solid", () => {
    expect(planTraceStrokeOf(HAND_STROKE_STYLE_DEFAULT)).toEqual({
      colour: "var(--trace-measure)", tint: "var(--trace-measure-tint)", width: 3, pattern: "solid",
    });
    expect(planTraceDash("solid", 3)).toBeUndefined();
  });

  it("tints a surface in its own colour and scales dashes and dots with the width", () => {
    expect(planTraceStrokeOf({ color: "green", weight: "thick", pattern: "dotted" })).toEqual({
      colour: "var(--trace-measure-green)", tint: "color-mix(in oklab, var(--trace-measure-green) 10%, transparent)", width: 5,
      pattern: "dotted",
    });
    expect(planTraceDash("dashed", 2)).toBe("4 6");
    expect(planTraceDash("dotted", 5)).toBe("0 10");
  });
});
