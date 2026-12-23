import { describe, expect, it } from "vitest";

import { handScaleForDenominator } from "@/lib/takeoff/plan-traces/scale";
import { OUTSIDE_REVIEWED_FRAMES } from "@/lib/takeoff/vectors/scale";
import { readingAreas as areasOf, type PageScales } from "./areas";

// A wrong scale draws every zone too small to be read, or pays for twice as many: which one is retained, and when none is.

const SIZE = { width: 200, height: 100 };
const readingAreas = (scales: PageScales) => areasOf(scales, SIZE);
const nothing: PageScales = { frames: undefined, read: null, hand: null, prepared: null };
type View = { title?: string; bounds_pt: object | null; denominator: number; status: string };
const read = (status: string, denominator: number | null, zones: View[] = []) => ({ status, denominator, zones }) as unknown as PageScales["read"];
/** Posed on the middle of the page, from a quarter to three quarters of its width. */
const hand = (denominator: number) => handScaleForDenominator(denominator, SIZE);
const frame = (include: boolean, ratio: number, [x0, y0, x1, y1]: number[]) => ({ include, ratio, bounds: { x0, y0, x1, y1 } });
const frames = (zones: object[], more: object = {}) => ({ page: 1, width: 200, height: 100, zones, ...more }) as unknown as PageScales["frames"];
const whole = (denominator: number) => [{ box: [0, 0, 1, 1], denominator }];

describe("the scale a page is read at", () => {
  it.each<[string, Partial<PageScales>, number]>([
    ["checked on the drawing, before what a hand posed", { read: read("verified", 50), hand: hand(100), prepared: 200 }, 50],
    ["posed by hand, before a scale only printed", { read: read("format", 100), hand: hand(50), prepared: 200 }, 50],
    ["confirmed at the preparation, before a scale only printed", { read: read("format", 100), prepared: 50 }, 50],
    ["printed, when nothing else is known", { read: read("format", 100) }, 100],
  ])("is the one %s", (_, known, denominator) => {
    const [area, ...others] = readingAreas({ ...nothing, ...known });
    expect(others).toEqual([]);
    expect(area).toEqual({ box: [0, 0, 1, 1], denominator: expect.closeTo(denominator, 9) });
  });

  it("is asked for when none is known, or when the one read was not proven", () => {
    expect(readingAreas(nothing)).toEqual([]);
    expect(readingAreas({ ...nothing, read: read("unverified", 50) })).toEqual([]);
  });
});

describe("the scale of a sheet that carries several", () => {
  // The main view at 1:100, and a detail at 1:50 on the left half or on the right strip of the sheet.
  const main = (status: string): View => ({ bounds_pt: null, denominator: 100, status });
  const onDimension: View = { bounds_pt: { x0: 10, y0: 10, x1: 190, y1: 90 }, denominator: 50, status: "verified" };
  const aside: View = { ...onDimension, bounds_pt: { x0: 160, y0: 10, x1: 190, y1: 90 } };
  const sheet = (...zones: View[]) => ({ ...nothing, read: read("zoned", null, zones) });

  it("is its main view's, never the one posed by hand in a detail", () => {
    expect(readingAreas(sheet(onDimension, main("no_dimension")))).toEqual(whole(100));
    expect(readingAreas({ ...sheet(main("no_dimension"), onDimension), hand: hand(50) })).toEqual(whole(100));
    // Posed in the main view, it says it better than a printed scale nothing checks.
    expect(readingAreas({ ...sheet(main("no_dimension"), aside), hand: hand(120) })[0].denominator).toBeCloseTo(120, 9);
    expect(readingAreas({ ...sheet(main("verified"), aside), hand: hand(120) })).toEqual(whole(100));
  });

  it("is asked for when a dimension of the main view contradicts it", () => {
    expect(readingAreas(sheet(main("dimension_mismatch"), aside))).toEqual([]);
  });

  it("is asked for when no frame is retained: what lies outside them has none", () => {
    const outside: View = { title: OUTSIDE_REVIEWED_FRAMES, bounds_pt: null, denominator: 1, status: "no_dimension" };
    const reviewed = sheet(outside, { ...onDimension, title: "Zone 1 · hors métré" });
    expect(readingAreas(reviewed)).toEqual([]);
    expect(readingAreas({ ...reviewed, hand: hand(50) })[0].denominator).toBeCloseTo(50, 9);
  });
});

it("reads the frames retained at the preparation, each at its own scale, and nothing else of the page", () => {
  const kept = frames([frame(true, 50, [0, 0, 100, 100]), frame(false, 5, [100, 0, 200, 50]), frame(true, 20, [100, 50, 200, 100])]);
  expect(readingAreas({ ...nothing, frames: kept, read: read("verified", 100) })).toEqual([
    { box: [0, 0, 0.5, 1], denominator: 50 }, { box: [0.5, 0.5, 1, 1], denominator: 20 }]);
  // None retained, or a sheet to be read as one: the whole page.
  expect(readingAreas({ ...nothing, frames: frames([frame(false, 50, [0, 0, 200, 100])]), prepared: 100 })).toEqual(whole(100));
  expect(readingAreas({ ...nothing, frames: frames([frame(true, 50, [0, 0, 100, 100])], { reading: "combined" }), prepared: 100 })).toEqual(whole(100));
});
