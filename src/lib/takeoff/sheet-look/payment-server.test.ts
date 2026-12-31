import { expect, it, vi } from "vitest";

import { euroCentsForNanoUsd, NANO_USD_PER_CENT } from "@/lib/ai/request-ceilings";
import { cardPrice, sealedNanoUsd } from "./payment-server";

vi.mock("server-only", () => ({}));

it("shows a price by ten cents, whose ceiling once sealed in dollars covers the most the request can cost", () => {
  // Every cent up to 40 $, each a hair below, on and above.
  for (let cent = 1; cent <= 4_000; cent += 1) {
    for (const boundNanoUsd of [-1, 0, 1].map((hair) => cent * NANO_USD_PER_CENT + hair)) {
      const { estimateEuroCents, ceilingEuroCents } = cardPrice({ boundNanoUsd, expectedNanoUsd: boundNanoUsd / 2 }), sealed = sealedNanoUsd(ceilingEuroCents);
      if (sealed < boundNanoUsd || ceilingEuroCents % 10 !== 0 || estimateEuroCents > ceilingEuroCents) throw new Error(`${boundNanoUsd} n$: ${estimateEuroCents} c€, ${ceilingEuroCents} c€, ${sealed} n$`);
      // Never more than the ten cents of the rounding, and one cent of each currency.
      if (ceilingEuroCents - euroCentsForNanoUsd(boundNanoUsd) >= 10) throw new Error(`${boundNanoUsd} n$ announced as ${ceilingEuroCents} c€`);
    }
  }
  expect(euroCentsForNanoUsd(0)).toBe(0);
  expect(cardPrice({ boundNanoUsd: 800_000_000, expectedNanoUsd: 300_000_000 })).toEqual({ estimateEuroCents: 28, ceilingEuroCents: 80 });
});
