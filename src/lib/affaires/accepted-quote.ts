import { z } from "zod";
import { parseDecimalFactor, roundCentsByParsedFactor } from "@/lib/estimate-decimal-cents";
import { MAX_CENTS, SUPPORTED_ESTIMATE_CURRENCIES } from "@/lib/money";

export const MAX_QUOTE_LINES = 2000;
const cents = z.int().min(0).max(MAX_CENTS);
const line = z.strictObject({
  title: z.string().trim().min(1).max(400),
  unit: z.string().trim().min(1).max(24),
  quantity: z.number().positive().max(999_999_999.999).refine(q => Number(q.toFixed(3)) === q),
  priceCents: cents,
  source: z.string().trim().min(1).max(120),
});
export const frozenQuoteLines = z.array(line.extend({ id: z.uuid() })).min(1).max(MAX_QUOTE_LINES);
export type QuoteLine = z.infer<typeof line>;
export type QuoteInput = Pick<QuoteLine, "title" | "source" | "unit"> & {
  quantity: string;
  price: string;
  reviewNote?: string;
  unquantified?: true;
};

export function quoteAmount(item: QuoteLine) {
  const result = roundCentsByParsedFactor(item.priceCents, parseDecimalFactor(item.quantity));
  return result.isCapped ? null : result.cents;
}

export function quoteTotal(lines: QuoteLine[]) {
  let total = 0;
  for (const item of lines) {
    const amount = quoteAmount(item);
    if (amount === null || total + amount > MAX_CENTS) return null;
    total += amount;
  }
  return total;
}

export const confirmationSchema = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  updatedAt: z.string().min(1).max(60),
  confirmed: z.literal(true),
  currency: z.enum(SUPPORTED_ESTIMATE_CURRENCIES),
  totalCents: cents.positive(),
  discountCents: cents,
  lines: z.array(line).min(1).max(MAX_QUOTE_LINES),
}).refine(value => quoteTotal(value.lines) === value.totalCents + value.discountCents);

// Accept French groups of three separated by spaces. Reject extra digits
// instead of rounding a selling price or treating a missing PU as zero.
function decimal(value: string) {
  const text = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d+)?$/.test(text)) return null;
  return text.replace(/\s/g, "").replace(",", ".");
}

export function quoteCents(value: string) {
  const text = decimal(value);
  if (!text) return null;
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > 2) return null;
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return result <= MAX_CENTS ? result : null;
}

export function parseQuoteLine(input: QuoteInput) {
  const quantity = decimal(input.quantity);
  if (!quantity || (quantity.split(".")[1]?.length ?? 0) > 3) return null;
  const { price, title, source, unit } = input;
  const parsed = line.safeParse({ title, source, unit, quantity: Number(quantity), priceCents: quoteCents(price) });
  return parsed.success && quoteAmount(parsed.data) !== null ? parsed.data : null;
}
