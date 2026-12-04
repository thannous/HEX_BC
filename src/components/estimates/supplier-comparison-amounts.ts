import {
  bankersRound,
  formatCurrency,
  formatEUR,
  normalizeEstimateCurrency,
} from "@/lib/money";
import { supplierOfferIneligibility } from "@/lib/estimates/supplier-offer-eligibility";
import { alternativePriceForLineUnit } from "@/lib/estimates/supplier-offer-purchase-unit";
import { compareSupplierPrices } from "@/lib/estimates/supplier-comparison";
import type { SupplierComparisonAlternative } from "./SupplierComparisonPanel";

/**
 * Affiche un prix fournisseur dans SA devise. Auparavant tout passait par
 * formatEUR avec le code devise concaténé, ce qui produisait « 1 000,00 €USD »
 * (et « 95,00 €EUR ») : un acheteur pouvait prendre un montant USD pour des
 * euros.
 */
export function formatSupplierPrice(cents: number, currency: string | null) {
  const normalized = normalizeEstimateCurrency(currency);
  if (normalized) {
    return formatCurrency(cents, normalized);
  }
  if (currency?.trim()) {
    // Devise non supportée : montant brut + code, jamais le symbole €.
    return `${(cents / 100).toFixed(2)} ${currency.trim()}`;
  }
  return formatEUR(cents);
}

export function comparisonLineUnit(item: { unit_code: string | null; description: string | null }, isV3: boolean) {
  return isV3 ? item.unit_code : item.description;
}

export function comparisonLineTotal(price: number, quantity: number) {
  return bankersRound(price * quantity);
}

function comparisonOfferAmounts(offer: SupplierComparisonAlternative,
  line: { currency: string; quantity?: number | null; unit?: string | null }) {
  const ineligibility = supplierOfferIneligibility(offer, line);
  const linePrice = alternativePriceForLineUnit(offer, line.unit);
  const totalCents = typeof line.quantity === "number" && !ineligibility
    ? comparisonLineTotal(linePrice.priceCents, line.quantity) : null;
  return { ineligibility, linePrice, totalCents };
}

export function compareOffersForLine(alternatives: SupplierComparisonAlternative[],
  line: { currency: string; quantity?: number | null; unit?: string | null }) {
  const offers = alternatives.map(offer => ({ offer, ...comparisonOfferAmounts(offer, line) }));
  const applicable = offers.filter(row => !row.ineligibility);
  const cheapest = applicable.toSorted((left, right) => compareSupplierPrices(
    left.linePrice.priceCents, right.linePrice.priceCents, left.offer.updated_at, right.offer.updated_at,
  ))[0];
  return { offers, applicable, cheapest };
}
