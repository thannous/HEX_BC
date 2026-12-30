import { describe, expect, it } from "vitest";

import { boundClaudeRequest, CLAUDE_IMAGE, CLAUDE_PRICES, claudeImageTokens, costOfClaudeUsage, fitClaudeImage } from "@/lib/ai/access/claude-pricing";

// What a request to Claude costs. Failure modes:
// - a ceiling announced to the member below what the provider can bill (accents, schema, region);
// - a picture sent larger than Claude reads, so reduced or refused, or smaller than it could be.

describe("the size of a picture", () => {
  it("counts one token per patch of 28 px, as the provider's examples do", () => {
    expect(claudeImageTokens({ width: 1_075, height: 1_520 })).toBe(2_145);
    expect(claudeImageTokens({ width: 2_576, height: 1_449 })).toBe(4_784);
    expect(claudeImageTokens({ width: 28, height: 29 })).toBe(2);
  });

  /** The provider's own rule (docs « vision-coordinates »): the long side Claude would reduce a picture to. */
  function longSideRead(width: number, height: number) {
    const [long, short] = [Math.max(width, height), Math.min(width, height)];
    const fits = (side: number) => side <= CLAUDE_IMAGE.maxEdgePx
      && claudeImageTokens({ width: side, height: Math.max(1, Math.round(side * short / long)) }) <= CLAUDE_IMAGE.maxTokens;
    let side = long;
    while (!fits(side)) side -= 1;
    return side;
  }

  it.each([["A4", 595, 842], ["A3", 1_191, 842], ["A1", 2_384, 1_684], ["A0", 3_370, 2_384], ["3 m strip", 8_504, 842], ["upright strip", 842, 8_504], ["square", 5_000, 5_000]])(
    "draws %s as large as Claude reads it without reducing", (_name, width, height) => {
      const picture = fitClaudeImage({ width, height }, 20);
      expect(claudeImageTokens(picture)).toBeLessThanOrEqual(CLAUDE_IMAGE.maxTokens);
      expect(Math.max(picture.width, picture.height)).toBeLessThanOrEqual(CLAUDE_IMAGE.maxEdgePx);
      expect(picture).toMatchObject({ width: Math.ceil(width * picture.scale), height: Math.ceil(height * picture.scale) });
      expect(Math.abs(Math.max(picture.width, picture.height) - longSideRead(width * 20, height * 20))).toBeLessThanOrEqual(1);
    });

  it("never enlarges past the scale asked for", () => {
    expect(fitClaudeImage({ width: 100, height: 50 }, 2)).toEqual({ scale: 2, width: 200, height: 100 });
  });
});

describe("the bound announced before a request", () => {
  const request = { system: "Lis.", parts: [], schema: {}, maxTokens: 1_000 };
  /** The input tokens a bound stands for, at the dearer region's price. */
  const inputOf = (bound: number, maxTokens: number) => (bound / 1.1 - maxTokens * CLAUDE_PRICES.outputNanoPerToken) / CLAUDE_PRICES.inputNanoPerToken;

  it("counts at least one token per byte of text, accents included", () => {
    const accented = "Évacuation – eaux usées · Ø 100 à créer €";
    const bytes = Buffer.byteLength(accented);
    expect(bytes).toBeGreaterThan(accented.length);
    const without = boundClaudeRequest(request);
    for (const changed of [{ ...request, parts: [{ type: "text" as const, text: accented }] }, { ...request, system: request.system + accented }]) {
      expect(inputOf(boundClaudeRequest(changed), 1_000) - inputOf(without, 1_000)).toBeCloseTo(bytes, 6);
    }
    expect(inputOf(boundClaudeRequest({ ...request, schema: { description: accented } }), 1_000)).toBeGreaterThan(inputOf(without, 1_000) + bytes);
  });

  it("adds the pictures by their formula and the whole answer, at the dearer region's price", () => {
    const picture = { type: "image" as const, mimeType: "image/png" as const, data: "AAAA", width: 2_576, height: 1_449 };
    // (4 + 2 bytes of text and schema + 1 500 + 4 784 tokens of picture) × 4 $ + 32 000 × 20 $, all × 1,1.
    expect(boundClaudeRequest({ ...request, parts: [picture], maxTokens: 32_000 })).toBe((6_290 * 4_000 + 32_000 * 20_000) * 1.1);
  });

  it("covers the cost of the same tokens, wherever they ran", () => {
    const usage = { input: 1_506, cacheRead: 0, cacheWrite: 0, output: 1_000 };
    for (const region of ["us", "global", null]) expect(costOfClaudeUsage({ ...usage, region })).toBeLessThanOrEqual(boundClaudeRequest(request));
  });
});

describe("the cost of an answer", () => {
  const usage = { input: 1_000, cacheRead: 100, cacheWrite: 10, output: 50 };

  it("prices each kind of token at its own rate", () => {
    expect(costOfClaudeUsage({ ...usage, region: "global" })).toBe(1_000 * 4_000 + 100 * 200 + 10 * 8_000 + 50 * 20_000);
  });

  it("adds the region's tenth unless the provider says it ran anywhere", () => {
    const anywhere = costOfClaudeUsage({ ...usage, region: "global" });
    expect(costOfClaudeUsage({ ...usage, region: "us" })).toBe(anywhere * 1.1);
    expect(costOfClaudeUsage({ ...usage, region: null })).toBe(anywhere * 1.1);
  });
});
