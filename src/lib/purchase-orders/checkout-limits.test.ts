import { describe, expect, it } from "vitest";

import { checkoutCents } from "@/lib/purchase-orders/checkout-contracts";
import { CHECKOUT_CENTS_MAX, isCheckoutCents } from "@/lib/purchase-orders/checkout-limits";

// The basket checks shipping and discount amounts without zod; the route then parses them with `checkoutCents`.
// Both must accept and refuse the same amounts, or the basket would send what the route refuses.
describe("isCheckoutCents", () => {
  it.each([
    [null, false],
    [0, true],
    [-0, true],
    [1001, true],
    [CHECKOUT_CENTS_MAX, true],
    [CHECKOUT_CENTS_MAX + 1, false],
    [-1, false],
    [10.5, false],
    [Number.NaN, false],
    [Number.POSITIVE_INFINITY, false],
  ])("answers %s like the route's schema: %s", (value, accepted) => {
    expect(isCheckoutCents(value)).toBe(accepted);
    expect(checkoutCents.safeParse(value).success).toBe(accepted);
  });
});
