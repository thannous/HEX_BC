import { describe, expect, it } from "vitest";

import { isHandAnswer, itemDetailOutcomeLabel } from "./item-detail-labels";

describe("itemDetailOutcomeLabel", () => {
  it("says a plan opened by hand is to measure, never an uncertain reading", () => {
    expect(itemDetailOutcomeLabel({ outcome: "uncertain", reasonCode: "HAND_MEASURE" })).toBe("À mesurer à la main");
    expect(isHandAnswer({ reasonCode: "HAND_MEASURE" })).toBe(true);
    expect(itemDetailOutcomeLabel({ outcome: "uncertain", reasonCode: "TAKEOFF_ITEM_AMBIGUOUS" })).toBe("Incertain");
    expect(itemDetailOutcomeLabel({ outcome: "not_found", reasonCode: null })).toBe("Non trouvé");
    expect(isHandAnswer(null)).toBe(false);
  });
});
