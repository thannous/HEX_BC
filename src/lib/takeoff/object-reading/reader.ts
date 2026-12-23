import { boundCountedCall, OPENAI_PRICE_TABLE } from "@/lib/ai/access/openai-pricing";
import type { PromptPart } from "./prompt";

/**
 * The reading of a sheet's objects by an image model: the one place that names the model, how its pictures are made and
 * what a reading costs. Another provider is another implementation of ObjectTileReader, and another OBJECT_READER.
 * Pure: the screen may read the grid's settings from here.
 */
export const OBJECT_READER = {
  provider: "openai",
  model: "gpt-6.3-astra",
  effort: "medium",
  /** The picture is read at its own size: the points come back in its pixels. */
  detail: "original",
  outputCap: 16_000,
  minOutput: 8_000,
  parallel: 6,
  timeoutMs: 240_000,
  /** The part of the sheet one picture counts, the margin that shows what the frame cuts, and the pixels of a real metre. */
  frameM: 7.6,
  marginM: 1,
  pxPerM: 314,
  /** An example shows its box and this much around it, at the same size, at most this many pixels a side. */
  exampleMarginM: 0.5,
  exampleEdgePx: 640,
  maxTiles: 96,
  /** Under this many pixels that are not paper, a frame has nothing drawn in it: it is not sent. */
  minInkPixels: 20,
} as const;

/** What a zone's call brought back: null text when the answer was lost, `complete` false when it was cut. */
export type TileReply = { text: string | null; complete: boolean; costNanoUsd: number | null; tokens: number | null };

/**
 * A zone's call that was not made or brought nothing, and cost nothing. `busy`: to be tried again later (`retryAt` when
 * the provider says when). `rejected`: the provider refuses this very zone, now and later. The others end the reading:
 * the key is no longer usable, its account is empty, the call does not fit what is left, the provider reduced the picture.
 */
export class TileRefusal extends Error {
  constructor(readonly reason: "busy" | "rejected" | "key" | "credit" | "ceiling" | "reduced", readonly retryAt: string | null = null) {
    super(`The zone was not read: ${reason}`);
    this.name = "TileRefusal";
  }
}

/** One provider. What allows a picture to leave (switch, payer, money left) is asked by the runner, before either. */
export interface ObjectTileReader<Call = unknown> {
  /** Prices a zone's request within `allotmentNanoUsd`: the most it may cost, and the tokens that go with it. */
  prepare(parts: readonly PromptPart[], kinds: readonly string[], allotmentNanoUsd: number): Promise<{ call: Call; boundNanoUsd: number; boundTokens: number }>;
  /** Sends it once. `reserve` holds its bound, just before it leaves; when it throws, nothing is sent. */
  execute(call: Call, reserve: () => Promise<void>): Promise<TileReply>;
}

/** The provider's count for a picture read at its own size: patches of 32 pixels, 1,2 tokens each. Exact on 215 zones of the trials. */
export function imageTokens({ width, height }: { width: number; height: number }) {
  return Math.ceil(Math.ceil(width / 32) * Math.ceil(height / 32) * 1.2);
}

/** French text, with the answer's schema: 0,3 token a character on the five sheets of the trials, within 1 %. */
export function textTokens(characters: number) {
  return Math.ceil(characters * 0.3);
}

/** What these parts weigh once sent. */
export function tokensOf(parts: ReadonlyArray<{ type: "text"; text: string } | { type: "image"; width: number; height: number }>) {
  return parts.reduce((sum, part) => sum + (part.type === "text" ? textTokens(part.text.length) : imageTokens(part)), 0);
}

/** A zone's picture counted for this much less than its size was made smaller by the provider. */
const REDUCED = 0.2;

/**
 * Whether the provider, which counts `counted` tokens for these parts, made the zone's picture (the last one) smaller:
 * its points would come back in other pixels. Measured on that picture alone: in the whole, a rich book would hide it.
 */
export function zoneReduced(parts: readonly PromptPart[], counted: number) {
  const zone = parts.at(-1);
  return zone?.type === "image" && tokensOf(parts) - counted > imageTokens(zone) * REDUCED;
}

function boundOf(inputTokens: number, maxOutputTokens: number) {
  const bound = boundCountedCall({ model: OBJECT_READER.model, inputTokens, maxOutputTokens });
  if (bound.status !== "priced") throw new Error(`No price for ${OBJECT_READER.model}.`);
  return bound.nanoUsd;
}

/** The least a zone's call must be able to spend: under it, its picture is not even sent to be counted. */
export const leastBoundNanoUsd = (inputTokens: number) => boundOf(inputTokens, OBJECT_READER.minOutput);

/** Tokens of one answer, thinking included: 124 on average over 215 zones of the trials, three quarters of them empty. */
const EXPECTED_OUTPUT_TOKENS = 200;
/** Second attempts to provide for, as a share of the zones. */
const SECOND_ATTEMPTS = 0.15;

export type ReadingEstimate = {
  zones: number;
  /** The book read from the cache by every zone but the first. */
  expectedNanoUsd: number;
  /** The same reading if the cache never works. */
  withoutCacheNanoUsd: number;
  /** The most one call may cost: what is held before each sending. */
  boundPerCallNanoUsd: number;
  /** The ceiling to offer: no cache, some second attempts, and one call's bound so that the last zones still fit. */
  ceilingNanoUsd: number;
};

/** What reading `zoneTokens.length` zones costs with a constant part of `prefixTokens` (rules and book), without sending anything. */
export function estimateReading(prefixTokens: number, zoneTokens: readonly number[]): ReadingEstimate {
  const price = OPENAI_PRICE_TABLE.models[OBJECT_READER.model];
  const zones = zoneTokens.length;
  if (zones === 0) return { zones, expectedNanoUsd: 0, withoutCacheNanoUsd: 0, boundPerCallNanoUsd: 0, ceilingNanoUsd: 0 };
  const own = zoneTokens.reduce((sum, tokens) => sum + tokens * price.inputNanoPerToken + EXPECTED_OUTPUT_TOKENS * price.outputNanoPerToken, 0);
  const withoutCacheNanoUsd = own + zones * prefixTokens * price.inputNanoPerToken;
  const boundPerCallNanoUsd = boundOf(prefixTokens + Math.max(...zoneTokens), OBJECT_READER.outputCap);
  return {
    zones, withoutCacheNanoUsd, boundPerCallNanoUsd,
    expectedNanoUsd: own + prefixTokens * (price.cacheWrite30mNanoPerToken + (zones - 1) * price.cachedInputNanoPerToken),
    ceilingNanoUsd: Math.ceil(withoutCacheNanoUsd * (1 + SECOND_ATTEMPTS)) + boundPerCallNanoUsd,
  };
}
