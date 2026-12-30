import type { ClaudeRequest } from "@/lib/ai/access/claude-api";

// Claude API prices, the size of a picture as Claude reads it, and what a request costs. Pure.
// Prices are kept in nano-dollars per token (integers): 1 $ / M = 1 000 n$ per token.
// The model's name is written here and nowhere else.

export const CLAUDE_PRICES = {
  verifiedOn: "2026-12-24",
  source: "https://platform.claude.com/docs/en/about-claude/pricing",
  /** Inference kept in the United States, a setting of the member's workspace, costs 1.1× on every token. */
  regionFactorPerThousand: 1_100,
  model: "claude-opus-5-6",
  name: "Claude Opus 5.6",
  inputNanoPerToken: 4_000,
  cacheReadNanoPerToken: 200,
  /** The one-hour cache, the dearer of the two. MergeOne asks for none. */
  cacheWriteNanoPerToken: 8_000,
  outputNanoPerToken: 20_000,
} as const;

/** Past a side or a token count, Claude reduces a picture before reading it. */
export const CLAUDE_IMAGE = { patchPx: 28, maxEdgePx: 2_576, maxTokens: 4_784, maxBase64: 10_000_000 } as const;

/** Message framing and the prompt the provider adds to explain the answer's schema. */
const REQUEST_OVERHEAD_TOKENS = 1_500;

export type ClaudeUsage = {
  /** Tokens read neither from nor into the cache. */
  input: number; cacheRead: number; cacheWrite: number;
  /** All output tokens, thinking included. */
  output: number;
  /** Where the provider says it ran (« global », « us »), or null. */
  region: string | null;
};

const patches = (px: number) => Math.ceil(px / CLAUDE_IMAGE.patchPx);

export function claudeImageTokens(size: { width: number; height: number }): number {
  return patches(size.width) * patches(size.height);
}

/** The largest scale, at most maxScale, that Claude reads without reducing. The size is a canvas's: rounded up. */
export function fitClaudeImage(box: { width: number; height: number }, maxScale: number): { scale: number; width: number; height: number } {
  const { patchPx, maxEdgePx, maxTokens } = CLAUDE_IMAGE;
  const mostPatches = maxEdgePx / patchPx;
  let largest = 0;
  // The best picture fills a whole number of columns or of rows.
  for (let columns = 1; columns <= mostPatches; columns += 1) {
    const rows = Math.min(mostPatches, Math.floor(maxTokens / columns));
    largest = Math.max(largest, Math.min(columns * patchPx / box.width, rows * patchPx / box.height));
  }
  // A hair less: the rounding of a product must not open one more column.
  const scale = Math.min(maxScale, largest * (1 - 1e-12));
  return { scale, width: Math.ceil(box.width * scale), height: Math.ceil(box.height * scale) };
}

/**
 * The most a request can cost, in nano-dollars, without asking the provider: the pictures by its formula, one token per
 * UTF-8 byte of text (a token never covers less than one), the whole output budget, at the dearer region's price.
 */
export function boundClaudeRequest(request: Pick<ClaudeRequest, "system" | "parts" | "schema" | "maxTokens">): number {
  const bytes = new TextEncoder();
  const text = (value: string) => bytes.encode(value).length;
  const input = request.parts.reduce((total, part) => total + (part.type === "text" ? text(part.text) : claudeImageTokens(part)),
    text(request.system) + text(JSON.stringify(request.schema)) + REQUEST_OVERHEAD_TOKENS);
  return priced(input * CLAUDE_PRICES.inputNanoPerToken + request.maxTokens * CLAUDE_PRICES.outputNanoPerToken, null);
}

/**
 * What the usage the provider reported costs, in nano-dollars. Some refusals made before any answer are not billed: their
 * category tells, but the provider may change the list, so they are counted like the others, never below the bill.
 */
export function costOfClaudeUsage(usage: ClaudeUsage): number {
  return priced(usage.input * CLAUDE_PRICES.inputNanoPerToken + usage.cacheRead * CLAUDE_PRICES.cacheReadNanoPerToken
    + usage.cacheWrite * CLAUDE_PRICES.cacheWriteNanoPerToken + usage.output * CLAUDE_PRICES.outputNanoPerToken, usage.region);
}

/** Only a region known to be « global » has the base price: a cost is never announced below the bill. */
function priced(nanoUsd: number, region: string | null) {
  return region === "global" ? nanoUsd : Math.ceil(nanoUsd * CLAUDE_PRICES.regionFactorPerThousand / 1_000);
}
