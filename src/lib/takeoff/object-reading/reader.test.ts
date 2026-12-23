import { expect, it } from "vitest";

import type { PromptPart } from "./prompt";
import { estimateReading, imageTokens, OBJECT_READER, textTokens, tokensOf, zoneReduced } from "./reader";
import { boundCountedCall, costOfOpenAiUsage } from "@/lib/ai/access/openai-pricing";

// What a reading costs before anything is sent. Ways to surprise the person: a book counted at the cache's price when
// no cache works, a ceiling the last zones do not fit in, a call held for less than it may cost, a whole sheet paid for
// points in the pixels of another picture.

it("counts a picture as the provider does", () => {
  // Measured on the trials: a zone of 7.6 m with its margins, and an example.
  expect(imageTokens({ width: 3_014, height: 3_014 })).toBe(Math.ceil(95 * 95 * 1.2));
  expect(imageTokens({ width: 504, height: 472 })).toBe(Math.ceil(16 * 15 * 1.2));
});

it("counts the text and the answer's schema as the provider does", () => {
  // Measured on the five sheets of the trials: 7 871 characters of rules, sentences and zone.
  expect(Math.abs(textTokens(7_871) - 2_367)).toBeLessThan(24);
});

it.each([0, 6, 30])("sees the zone's picture made smaller beside a book of %d examples", (examples) => {
  const zone = { width: 2_961, height: 2_829 }, rules = "x".repeat(6_000 + examples * 500);
  const parts = ({ width, height }: typeof zone): PromptPart[] => [{ type: "text", text: rules },
    ...Array.from({ length: examples }, (): PromptPart => ({ type: "image", data: "", width: 640, height: 640 })), { type: "image", data: "", width, height }];
  const reduced = (edge: number) => tokensOf(parts({ width: edge, height: Math.round((edge * zone.height) / zone.width) }));
  expect([2_560, 2_048, 1_024].map((edge) => zoneReduced(parts(zone), reduced(edge)))).toEqual([true, true, true]);
  // Neither the whole picture nor words that weigh a tenth less than expected.
  expect(zoneReduced(parts(zone), tokensOf(parts(zone)))).toBe(false);
  expect(zoneReduced(parts(zone), tokensOf(parts(zone)) - Math.ceil(textTokens(rules.length) / 10))).toBe(false);
});

it.each([10, 43, 96])("bounds what %d zones cost, with the cache and without", (zones) => {
  const prefix = 12_000, zone = 9_800;
  const estimate = estimateReading(prefix, Array.from({ length: zones }, () => zone));
  const call = (parts: { cached: number; written: number }) => costOfOpenAiUsage(OBJECT_READER.model, {
    input: prefix + zone, cachedInput: parts.cached, cacheWrite: parts.written, cacheWrite12h: 0, output: 200, reasoning: 0, total: prefix + zone + 200 }, "default")!;
  expect(estimate.expectedNanoUsd).toBeCloseTo(call({ cached: 0, written: prefix }) + (zones - 1) * call({ cached: prefix, written: 0 }), -3);
  expect(estimate.withoutCacheNanoUsd).toBeCloseTo(zones * call({ cached: 0, written: 0 }), -3);
  expect(estimate.expectedNanoUsd).toBeLessThan(estimate.withoutCacheNanoUsd);
  // What one call may cost is what the key's own ceiling holds, and the last call still fits under the ceiling.
  expect(boundCountedCall({ model: OBJECT_READER.model, inputTokens: prefix + zone, maxOutputTokens: OBJECT_READER.outputCap }))
    .toMatchObject({ status: "priced", nanoUsd: estimate.boundPerCallNanoUsd });
  expect(estimate.ceilingNanoUsd).toBeGreaterThanOrEqual(estimate.withoutCacheNanoUsd + estimate.boundPerCallNanoUsd);
});

it("costs nothing without a zone to send", () => {
  expect(estimateReading(12_000, [])).toEqual({ zones: 0, expectedNanoUsd: 0, withoutCacheNanoUsd: 0, boundPerCallNanoUsd: 0, ceilingNanoUsd: 0 });
});
