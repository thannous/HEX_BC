import { isValidDateOnly } from "@/lib/date-only";
import { maxPriceValidTo, PRICE_VALIDITY_MONTHS } from "@/lib/catalogue/price-validity";

/**
 * « État du tarif »: the validity state of a supplier tariff. The rule lives in SQL
 * (public.supplier_offer_validity_state / public.supplier_offer_validity_end, migration
 * 20261210034246_supplier_offer_validity_state.sql), the `expired` rule of the reference price proposal; this module
 * holds the same thresholds for the interface and for readers that judge a tariff already loaded.
 *
 * - upcoming (« À venir »): before valid_from;
 * - expired (« Expiré »): after its last day, the earlier of valid_to and valid_from + 6 months;
 * - watch (« À surveiller »): its last day is less than 30 days away (it expires within the next 30 days);
 * - current (« À jour »): otherwise.
 */
export const SUPPLIER_OFFER_VALIDITY_MONTHS = PRICE_VALIDITY_MONTHS;
export const SUPPLIER_OFFER_WATCH_DAYS = 30;

export const SUPPLIER_OFFER_VALIDITY_STATES = ["current", "watch", "expired", "upcoming"] as const;
export type SupplierOfferValidityState = (typeof SUPPLIER_OFFER_VALIDITY_STATES)[number];

export const SUPPLIER_OFFER_VALIDITY_LABELS: Record<SupplierOfferValidityState, string> = {
  current: "À jour",
  watch: "À surveiller",
  expired: "Expiré",
  upcoming: "À venir",
};

export function isSupplierOfferValidityState(value: unknown): value is SupplierOfferValidityState {
  return typeof value === "string" && (SUPPLIER_OFFER_VALIDITY_STATES as readonly string[]).includes(value);
}

/** A calendar day `YYYY-MM-DD` as a UTC date, or null when it is not one. */
function parseDay(value: string) {
  return isValidDateOnly(value) ? new Date(`${value}T00:00:00Z`) : null;
}

/** The last day a tariff counts (`YYYY-MM-DD`), as public.supplier_offer_validity_end. */
export function supplierOfferValidityEnd(validFrom: string, validTo: string): string | null {
  if (!isValidDateOnly(validFrom) || !isValidDateOnly(validTo)) return null;
  const ceiling = maxPriceValidTo(validFrom);
  return validTo < ceiling ? validTo : ceiling;
}

/** The state of a tariff on a day (`YYYY-MM-DD`), as public.supplier_offer_validity_state; null when unreadable. */
export function supplierOfferValidityState(
  validFrom: string,
  validTo: string,
  onDay: string,
): SupplierOfferValidityState | null {
  const from = parseDay(validFrom);
  const day = parseDay(onDay);
  const endDay = supplierOfferValidityEnd(validFrom, validTo);
  const end = endDay ? parseDay(endDay) : null;
  if (!from || !day || !end) return null;
  if (from > day) return "upcoming";
  if (day > end) return "expired";
  const daysLeft = Math.round((end.getTime() - day.getTime()) / 86_400_000);
  return daysLeft < SUPPLIER_OFFER_WATCH_DAYS ? "watch" : "current";
}
