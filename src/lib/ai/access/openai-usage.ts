import { z } from "zod";

import type { ApiKeyCallUsage } from "./api-key-errors";

const tokens = z.number().int().nonnegative();
export const openAiUsageSchema = z.looseObject({
  input_tokens: tokens, output_tokens: tokens, total_tokens: tokens.optional(),
  input_tokens_details: z.looseObject({
    cached_tokens: tokens.default(0), cache_write_tokens: tokens.default(0),
    cache_write_tokens_details: z.looseObject({ ttl_30m_tokens: tokens.optional(), ttl_12h_tokens: tokens.optional() }).nullable().optional(),
  }).nullable().optional(),
  output_tokens_details: z.looseObject({ reasoning_tokens: tokens.default(0) }).nullable().optional(),
});

export function usageOf(usage: z.infer<typeof openAiUsageSchema>): ApiKeyCallUsage {
  const details = usage.input_tokens_details;
  const written = details?.cache_write_tokens ?? 0;
  // The documented 30-minute bucket; every written token it does not account for is priced at the 12-hour rate.
  const thirtyMinutes = Math.min(written, details?.cache_write_tokens_details?.ttl_30m_tokens ?? 0);
  return {
    input: usage.input_tokens, cachedInput: details?.cached_tokens ?? 0, cacheWrite: written, cacheWrite12h: written - thirtyMinutes,
    output: usage.output_tokens, reasoning: usage.output_tokens_details?.reasoning_tokens ?? 0,
    total: usage.total_tokens ?? usage.input_tokens + usage.output_tokens,
  };
}
