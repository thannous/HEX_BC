import { describe, expect, it } from "vitest";

import { resolveEffectiveMarginBp } from "@/lib/estimates/effective-margin";

describe("resolveEffectiveMarginBp", () => {
  it("keeps the v1 stored margin before its multiplier fallback", () => {
    expect(
      resolveEffectiveMarginBp({
        calc_engine_version: 1,
        margin_bp: 1_450,
        margin_multiplier: 2,
      })
    ).toBe(1_450);
  });


  it("ignores a snapshot from an older content revision", () => {
    expect(
      resolveEffectiveMarginBp({
        calc_engine_version: 3,
        margin_mode: "tiered",
        margin_bp: 0,
        margin_multiplier: 1.4,
        content_revision: 8,
        calc_snapshot_content_revision: 7,
        calc_snapshot_context: { engine: 3, cost_subtotal_cents: 500 },
        total_ht_cents: 1000,
      })
    ).toBeNull();
  });
});
