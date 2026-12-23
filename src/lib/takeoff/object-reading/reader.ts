import { boundCountedCall, OPENAI_PRICE_TABLE } from "@/lib/ai/access/openai-pricing";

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
export type TileReply = { text: string | null; complete: boolean; costNanoUsd: number | null };

/**
 * One provider. `check` runs before any picture leaves (switch, payer, money left), `prepare` builds and prices the
 * request, `execute` sends it once.
 */
export interface ObjectTileReader<Tile, Prepared> {
  check(tile: Tile): Promise<void>;
  prepare(tile: Tile): Promise<Prepared>;
  execute(prepared: Prepared, hooks: { signal?: AbortSignal }): Promise<TileReply>;
}

/** The provider's count for a picture read at its own size: patches of 32 pixels, 1,2 tokens each. Exact on 215 zones of the trials. */
export function imageTokens({ width, height }: { width: number; height: number }) {
  return Math.ceil(Math.ceil(width / 32) * Math.ceil(height / 32) * 1.2);
}

/** French text and the answer's schema, a little over what the trials measured (0,3 token a character). */
export function textTokens(characters: number) {
  return Math.ceil(characters / 3);
}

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
  const bound = boundCountedCall({ model: OBJECT_READER.model, inputTokens: prefixTokens + Math.max(...zoneTokens), maxOutputTokens: OBJECT_READER.outputCap });
  if (bound.status !== "priced") throw new Error(`No price for ${OBJECT_READER.model}.`);
  return {
    zones, withoutCacheNanoUsd, boundPerCallNanoUsd: bound.nanoUsd,
    expectedNanoUsd: own + prefixTokens * (price.cacheWrite30mNanoPerToken + (zones - 1) * price.cachedInputNanoPerToken),
    ceilingNanoUsd: Math.ceil(withoutCacheNanoUsd * (1 + SECOND_ATTEMPTS)) + bound.nanoUsd,
  };
}
