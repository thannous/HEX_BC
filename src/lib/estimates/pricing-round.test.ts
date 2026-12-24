import { describe, expect, it } from "vitest";

import { isPricingRoundLine, offerSelectionPatch, statusChangePatch } from "@/lib/estimates/pricing-round";

const offer = {
  supplier_price_id: "11111111-1111-4111-8111-111111111111", adjusted_unit_price_cents: 8_400, unit: "m",
  transport_mode: "included" as const,
};

describe("the pricing round's lines", () => {
  it.each([
    [{ item_type: "line", pricing_status: "priced" }, ["missing_price"], true],
    [{ item_type: "line", pricing_status: "not_priced" }, [], true],
    [{ item_type: "line", pricing_status: "priced" }, ["missing_quantity"], false],
    [{ item_type: "line", pricing_status: "included" }, [], false],
    [{ item_type: "section", pricing_status: null }, ["missing_price"], false],
  ] as const)("takes %j flagged %j: %s", (line, flags, expected) => {
    expect(isPricingRoundLine(line, flags)).toBe(expected);
  });
});

describe("the offer a line retains", () => {
  it("writes the PR FO, the offer and its origin on a v3 line, and keeps its unit", () => {
    const patch = offerSelectionPatch(offer, "m", true);
    expect(patch).toEqual({
      unit_price_ht_cents: 8_400, selected_supplier_price_id: offer.supplier_price_id,
      fo_price_origin: { selection_id: expect.any(String), kind: "supplier", source_id: offer.supplier_price_id, transport_mode: "included" },
    });
  });

  it("gives a v3 line the family of the offer's article, when it has one", () => {
    const family = "22222222-2222-4222-8222-222222222222";
    expect(offerSelectionPatch({ ...offer, article_supply_type_id: family }, "m", true)).toMatchObject({ supply_type_id: family });
    expect(offerSelectionPatch({ ...offer, article_supply_type_id: null }, "m", true)).not.toHaveProperty("supply_type_id");
    expect(offerSelectionPatch({ ...offer, article_supply_type_id: family }, "m", false)).not.toHaveProperty("supply_type_id");
  });

  it("writes the offer's unit on a v1 line", () => {
    expect(offerSelectionPatch(offer, "m", false)).toEqual({
      description: "m", unit_price_ht_cents: 8_400, selected_supplier_price_id: offer.supplier_price_id,
    });
  });
});

describe("a change of status in the pricing round", () => {
  const notPriced = { item_type: "line", pricing_status: "not_priced", was_not_priced: true, status_reason: null };

  it("sends the status and its reason in one patch", () => {
    expect(statusChangePatch(notPriced, "included", "included_elsewhere")).toEqual({
      patch: { pricing_status: "included", status_reason: { code: "included_elsewhere", note: null } },
    });
  });

  it("refuses a line the editor would ask a reason for, without one", () => {
    expect(statusChangePatch(notPriced, "included", null)).toEqual({ refusal: expect.stringContaining("demande un motif") });
  });

  it("keeps the reason a line moving between excluded statuses already has", () => {
    const excluded = { ...notPriced, pricing_status: "included", status_reason: { code: "other_trade", note: null } };
    expect(statusChangePatch(excluded, "out_of_scope", null)).toEqual({ patch: { pricing_status: "out_of_scope" } });
  });

  it("needs no reason for a line priced from the start", () => {
    expect(statusChangePatch({ item_type: "line", pricing_status: "priced", was_not_priced: false }, "for_memory", null))
      .toEqual({ patch: { pricing_status: "for_memory" } });
  });
});
