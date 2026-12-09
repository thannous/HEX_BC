import { describe, expect, it } from "vitest";

import { targetedReviewValueLabel } from "./TargetedReviewFilters";

describe("targetedReviewValueLabel, a network value as the reviewer reads it", () => {
  const lots = new Map([["lot-1", "Plomberie"]]);

  it("names a network, a sub-network its plan labels print, and a lot", () => {
    expect(targetedReviewValueLabel("network", "EF", lots)).toBe("EF · Eau froide");
    expect(targetedReviewValueLabel("network", "EF|EFNORD", lots, new Map([["EF|EFNORD", "EF · EF-Nord"]]))).toBe("EF · EF-Nord");
    expect(targetedReviewValueLabel("network", "lot:lot-1", lots)).toBe("Lot · Plomberie");
    expect(targetedReviewValueLabel("network", "EF|EFNORD", lots)).toBe("EF|EFNORD");
  });
});
