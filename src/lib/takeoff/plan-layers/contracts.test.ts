import { describe, expect, it } from "vitest";

import {
  PLAN_LAYER_PALETTE,
  formatPlanLayerPosteTotals,
  planLayerColorForItem,
  planLayersQuerySchema,
  planLayersResponseSchema,
} from "./contracts";

const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const ITEM_A = "22222222-2222-4222-8222-222222222222";
const ITEM_B = "33333333-3333-4333-8333-333333333333";
const SHA = "a".repeat(64);

describe("plan-layers contracts", () => {
  it("validates query params and coerces page numbers", () => {
    const parsed = planLayersQuerySchema.parse({
      plan: PLAN_ID,
      empreinte: SHA,
      page: "3",
    });
    expect(parsed).toEqual({
      plan: PLAN_ID,
      empreinte: SHA,
      page: 3,
      planFileId: undefined,
    });
  });

  it("rejects invalid sha256 digests and out-of-range pages", () => {
    expect(
      planLayersQuerySchema.safeParse({ plan: PLAN_ID, empreinte: "not-a-sha", page: 1 }).success,
    ).toBe(false);
    expect(
      planLayersQuerySchema.safeParse({ plan: PLAN_ID, empreinte: SHA, page: 0 }).success,
    ).toBe(false);
  });

  it("assigns deterministic CSS-var colors from the token palette", () => {
    const first = planLayerColorForItem(ITEM_A);
    const upper = planLayerColorForItem(ITEM_A.toUpperCase());
    expect(first).toBe(upper);
    expect(PLAN_LAYER_PALETTE).toContain(first);
    expect(first.startsWith("var(--color-")).toBe(true);
    expect(PLAN_LAYER_PALETTE).toContain(planLayerColorForItem(ITEM_B));
  });

  it("formats French poste totals for counts, lengths, and surfaces", () => {
    expect(
      formatPlanLayerPosteTotals({
        itemId: ITEM_A,
        label: "Cloisons",
        expectedUnit: "ml",
        countMarks: 3,
        retainedCountMarks: 3,
        lengthTraceCount: 2,
        lengthM: 12.5,
        surfaceTraceCount: 1,
        surfaceM2: 18.25,
        listed: true,
        retainedCountMarksTotal: null,
        acceptedCountMarksTotal: null,
        lengthMTotal: null,
        surfaceM2Total: null,
      }),
    ).toBe("3\u00a0u · 12,5\u00a0ml · 18,25\u00a0m²");

    expect(
      formatPlanLayerPosteTotals({
        itemId: ITEM_B,
        label: "Prises",
        expectedUnit: "u",
        countMarks: 5,
        retainedCountMarks: 2,
        lengthTraceCount: 2,
        lengthM: null,
        surfaceTraceCount: 1,
        surfaceM2: null,
        listed: true,
        retainedCountMarksTotal: null,
        acceptedCountMarksTotal: null,
        lengthMTotal: null,
        surfaceM2Total: null,
      }),
    ).toBe("2/5\u00a0u · 2 tracés · 1 surface");
  });

  it("validates a complete response payload", () => {
    const parsed = planLayersResponseSchema.parse({
      planLogicalId: PLAN_ID,
      planContentSha256: SHA,
      page: 1,
      items: [],
      traces: [],
      countMarks: [],
      acceptedAnswerIds: [],
      rooms: [],
      truncated: { countMarks: false, retainedCountMarks: false, rooms: false },
    });
    expect(parsed.page).toBe(1);
  });
});
