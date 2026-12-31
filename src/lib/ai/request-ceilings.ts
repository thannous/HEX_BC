import { z } from "zod";

// Published EUR/USD reference, 11 December 2026. A dated rate, not a live quote.
// https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/eurofxref-graph-usd.en.html
export const AI_EXCHANGE_RATE = { date: "11/12/2026", usdPerTenThousandEur: 10_820 } as const;
export const NANO_USD_PER_CENT = 10_000_000;
export const DEFAULT_CEILING_CENTS = 500;
// The admission ledger and the provider adapter exchange safe integer nano-dollars.
export const MAX_CEILING_CENTS = Math.floor(Number.MAX_SAFE_INTEGER / NANO_USD_PER_CENT
  * 10_000 / AI_EXCHANGE_RATE.usdPerTenThousandEur);

const cents = z.number().int().min(1).max(MAX_CEILING_CENTS);
export const aiCeilingsSchema = z.strictObject({
  shortQuestion: cents, generationOrDocument: cents, assistantMessage: cents,
  documentBatch: cents, takeoff: cents, lab: cents,
});
export type AiCeilings = z.infer<typeof aiCeilingsSchema>;
export type AiCeilingKind = keyof AiCeilings;
export type CeilingSource = { ceilings?: AiCeilings };
export const DEFAULT_AI_CEILINGS: AiCeilings = {
  shortQuestion: DEFAULT_CEILING_CENTS, generationOrDocument: DEFAULT_CEILING_CENTS,
  assistantMessage: DEFAULT_CEILING_CENTS, documentBatch: DEFAULT_CEILING_CENTS,
  takeoff: DEFAULT_CEILING_CENTS, lab: DEFAULT_CEILING_CENTS,
};

export function parseCeilingCents(value: string) {
  const match = /^(\d{1,7})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return amount > 0 && amount <= MAX_CEILING_CENTS ? amount : null;
}

// Round down once, before admission. The amount displayed is exactly what can be reserved.
export function usdCentsForEuros(euroCents: number) {
  return Math.floor(euroCents * AI_EXCHANGE_RATE.usdPerTenThousandEur / 10_000);
}

export function euroCentsForUsd(usdCents: number) {
  return Math.ceil(usdCents * 10_000 / AI_EXCHANGE_RATE.usdPerTenThousandEur);
}

/** An amount billed or announced in dollars, in euros and never below it. */
export const euroCentsForNanoUsd = (nanoUsd: number) => euroCentsForUsd(Math.ceil(nanoUsd / NANO_USD_PER_CENT));

export function aiCeiling(kind: AiCeilingKind, source?: CeilingSource | null): number {
  return usdCentsForEuros(source?.ceilings?.[kind] ?? DEFAULT_AI_CEILINGS[kind]) * NANO_USD_PER_CENT;
}

const money = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amount = (cents: number) => money.format(cents / 100).replace(/\s/g, " ");

/** For launch notices only. Receipts keep the original USD amount. */
export function formatAiCeiling(nanoUsd: number, multiplier = 1) {
  const usdCents = Math.floor(nanoUsd / NANO_USD_PER_CENT);
  const euroCents = euroCentsForUsd(usdCents);
  return `${amount(euroCents * multiplier)} € (${amount(usdCents * multiplier)} $ US)`;
}

export const AI_REQUEST_CEILINGS_NANO_USD = {
  shortQuestion: aiCeiling("shortQuestion"),
  generationOrDocument: aiCeiling("generationOrDocument"),
  assistantMessage: aiCeiling("assistantMessage"),
  documentBatch: aiCeiling("documentBatch"),
} as const;
