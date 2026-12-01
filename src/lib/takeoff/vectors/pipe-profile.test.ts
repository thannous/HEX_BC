import { describe, expect, it } from "vitest";

import { passesProfile, widthSections } from "@/lib/takeoff/vectors/pipe-profile";

const rails = (lo: number, hi: number, width: number) => [width / 2, -width / 2].map(offset => ({ lo, hi, offset }));

describe("drawn bore widths", () => {
  it("represents a bore by its measured distance across both adjoining and disconnected rails", () => {
    // Narrow end samples differ; the long stretches of the two branches have the same drawn width.
    const sections = (initial: number) => widthSections([
      ...rails(0, 7, initial), ...rails(7, 27, 2.2), ...rails(32, 82, 2.2), ...rails(82, 132, 2.75),
    ], 0, 0, 132);
    const left = sections(2), right = sections(2.32);
    expect(left).toHaveLength(2);
    expect(right).toHaveLength(2);
    expect(left[0].profileWidth).toBeCloseTo((7 * 2 + 70 * 2.2) / 77, 9);
    expect(right[0].profileWidth).toBeCloseTo((7 * 2.32 + 70 * 2.2) / 77, 9);
    expect(passesProfile(left[0].profileWidth, right[0].profileWidth)).toBe(true);
    expect(passesProfile(left[0].profileWidth, left[1].profileWidth)).toBe(false);
  });

  it("keeps a sustained quarter-step on a narrow drawn bore, and accepts noise within half that step", () => {
    const sections = widthSections([...rails(0, 32, 0.6), ...rails(32, 64, 0.75)], 0, 0, 64);
    expect(sections.map(section => section.profileWidth)).toEqual([0.6, 0.75]);
    expect(passesProfile(2, 2.23)).toBe(true);
    expect(passesProfile(2, 2.5)).toBe(false);
  });
});
