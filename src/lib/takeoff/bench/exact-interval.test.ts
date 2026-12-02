import { describe, expect, it } from "vitest";

import { clopperPearson } from "@/lib/takeoff/bench/exact-interval";

// The exact interval (TI-749) against published Clopper–Pearson values at 95 %. Ways it could mislead: a normal
// approximation (no width at 0 errors), bounds swapped or outside [0, 1], an interval claimed without any key.

describe("the exact interval of a proportion", () => {
  it("gives the published Clopper–Pearson bounds at 95 %", () => {
    const rounded = (value: [number, number] | null) => value?.map((bound) => Math.round(bound * 10_000) / 10_000);
    expect(rounded(clopperPearson(0, 20))).toEqual([0, 0.1684]);
    expect(rounded(clopperPearson(1, 10))).toEqual([0.0025, 0.445]);
    expect(rounded(clopperPearson(5, 10))).toEqual([0.1871, 0.8129]);
    expect(rounded(clopperPearson(10, 10))).toEqual([0.6915, 1]);
    expect(rounded(clopperPearson(3, 50))).toEqual([0.0125, 0.1655]);
  });

  it("gives no interval without a trial", () => {
    expect(clopperPearson(0, 0)).toBeNull();
  });
});
