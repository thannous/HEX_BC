import { parseAmountCents } from "@/lib/numeric-input/parsers";

/** Maximum PostgreSQL integer value – caps computed cents to avoid DB overflow. */
export const MAX_CENTS = 2_147_483_647;

export const SUPPORTED_ESTIMATE_CURRENCIES = ["EUR", "USD", "GBP"] as const;

export type SupportedEstimateCurrency =
  (typeof SUPPORTED_ESTIMATE_CURRENCIES)[number];

const CURRENCY_LOCALE_BY_CODE: Record<SupportedEstimateCurrency, string> = {
  EUR: "fr-FR",
  USD: "en-US",
  GBP: "en-GB",
};

function normalizeCurrencyInput(value: string | null | undefined) {
  return value?.trim().toUpperCase() ?? "";
}

export function isSupportedEstimateCurrency(
  value: string | null | undefined
): value is SupportedEstimateCurrency {
  const normalized = normalizeCurrencyInput(value);
  return (SUPPORTED_ESTIMATE_CURRENCIES as readonly string[]).includes(normalized);
}

export function normalizeEstimateCurrency(
  value: string | null | undefined
): SupportedEstimateCurrency | null {
  return isSupportedEstimateCurrency(value) ? normalizeCurrencyInput(value) as SupportedEstimateCurrency : null;
}

// One formatter per currency: building an Intl.NumberFormat costs far more than formatting with it,
// and the editor formats every line amount on each render.
const currencyFormatters = new Map<SupportedEstimateCurrency, Intl.NumberFormat>();

export function formatCurrency(
  cents: number,
  currency: SupportedEstimateCurrency
) {
  let formatter = currencyFormatters.get(currency);
  if (!formatter) {
    formatter = new Intl.NumberFormat(CURRENCY_LOCALE_BY_CODE[currency], {
      style: "currency",
      currency,
    });
    currencyFormatters.set(currency, formatter);
  }
  return formatter.format(cents / 100);
}

function stripCurrencyMarkers(
  value: string,
  currency: SupportedEstimateCurrency
) {
  const markerPatterns: Record<SupportedEstimateCurrency, RegExp> = {
    EUR: /(EUR|€)/gi,
    USD: /(USD|\$)/gi,
    GBP: /(GBP|£)/gi,
  };
  return value.replace(markerPatterns[currency], "");
}

function parseUsdGbpInputToNumber(
  input: string,
  currency: "USD" | "GBP"
) {
  const stripped = stripCurrencyMarkers(input, currency).replace(/\s|\u00A0|\u202F/g, "");
  if (!stripped) return null;

  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(stripped)) {
    return null;
  }

  const normalized = stripped.replace(/,/g, "");
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseCurrencyToCents(
  input: string,
  currency: SupportedEstimateCurrency
) {
  // EUR shares the D11 amount parser (exact cents); USD/GBP keep their English convention.
  if (currency === "EUR") return parseAmountCents(input);
  const parsed = parseUsdGbpInputToNumber(input, currency);
  if (parsed === null) return null;
  return Math.round(parsed * 100);
}

export function formatEUR(cents: number) {
  return formatCurrency(cents, "EUR");
}

export function formatCentsInput(cents: number | null) {
  if (!Number.isFinite(cents ?? NaN)) return "";
  return ((cents ?? 0) / 100).toFixed(2);
}

/**
 * Cents as the text of a spreadsheet cell's editor: the stored amount without the display's padding (« 0 »,
 * « 12,5 », « 1234,56 »), so digits typed after a double-click extend the amount instead of its decimals. The decimal
 * mark is the one parseCurrencyToCents reads for the currency: a comma in euros, a dot in dollars and pounds.
 */
export function centsEditorValue(cents: number | null, currency: SupportedEstimateCurrency) {
  if (cents === null || !Number.isFinite(cents)) return "";
  const amount = Math.abs(Math.round(cents));
  const fraction = String(amount % 100).padStart(2, "0").replace(/0+$/, "");
  const sign = cents < 0 && amount > 0 ? "-" : "";
  return `${sign}${Math.floor(amount / 100)}${fraction ? `${currency === "EUR" ? "," : "."}${fraction}` : ""}`;
}

/** Cents as a French form value: « 1234,50 » (comma, two decimals, no grouping). */
export function euroInputFromCents(cents: number) {
  return (cents / 100).toFixed(2).replace(".", ",");
}

export function parseEuroToCents(input: string) {
  return parseCurrencyToCents(input, "EUR");
}

export function computeTaxCents(amountCents: number, taxRateBp: number) {
  return Math.round((amountCents * taxRateBp) / 10000);
}

/**
 * Banker's rounding (round half to nearest even).
 * Recommended by DGFIP to avoid systematic upward bias from Math.round.
 */
export function bankersRound(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const truncated = Math.trunc(value);
  const remainder = Math.abs(value - truncated);
  if (Math.abs(remainder - 0.5) < 1e-9) {
    const even = truncated % 2 === 0 ? truncated : truncated + Math.sign(value);
    return even === 0 ? 0 : even; // coerce -0 to +0
  }
  return Math.round(value);
}

/**
 * Rounds numerator / denominator half away from zero, as PostgreSQL's numeric round() does (2,5 -> 3, -2,5 -> -3),
 * exactly. The amount of a purchase line given for a lot is quantity x price / price_per in cents, rounded so
 * (TI-691); a discount, negative, rounds as its positive twin. The denominator is positive.
 */
export function roundHalfAwayFromZero(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= BigInt(0)) throw new RangeError("Le diviseur doit être positif.");
  const negative = numerator < BigInt(0);
  const magnitude = negative ? -numerator : numerator;
  const rounded = (magnitude * BigInt(2) + denominator) / (denominator * BigInt(2));
  return negative ? -rounded : rounded;
}

/**
 * The amount of a quantity at a unit price, in cents, exactly: the quantity read to the thousandth as stored
 * (numeric(12,3)), the product rounded half away from zero (TI-701, a takeoff line at its estimate line's price).
 */
export function quantityAmountCents(quantity: number, unitPriceCents: number): number {
  if (!Number.isFinite(quantity) || !Number.isSafeInteger(unitPriceCents)) {
    throw new RangeError("Quantité ou prix unitaire invalide.");
  }
  const thousandths = BigInt(Math.round(quantity * 1000));
  const amount = Number(roundHalfAwayFromZero(thousandths * BigInt(unitPriceCents), BigInt(1000)));
  if (!Number.isSafeInteger(amount)) throw new RangeError("Montant hors des bornes exactes.");
  return amount;
}
