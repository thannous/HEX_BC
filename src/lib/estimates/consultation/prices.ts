import { isPriceStale } from "@/lib/catalogue/stale-prices";
import { supplierOfferValidityEnd, supplierOfferValidityState } from "@/lib/catalogue/supplier-offer-validity";
import { foCostBaseLabel, readFoPriceOrigin, type FoPriceLine } from "../fo-price-origin";
import { localDay } from "../kit-price-sources";
import { referenceQuantityWarning } from "../reference-quantity";
import type { SupplierOfferConditions } from "../supplier-offer-conditions";
import { supplierOfferIneligibility } from "../supplier-offer-eligibility";
import { conversionForLineUnit, offerEstimateUnitPriceCents } from "../supplier-offer-purchase-unit";
import { areSupplierUnitsCompatible } from "../supplier-offer-units";

export const PRICE_STATES = { missing: "Manquant", expired: "Expiré", check: "À vérifier", current: "À jour" };
export type PriceState = keyof typeof PRICE_STATES;
export type Reference = { unit: string; cents: number; quantity: number | null; date: string | null; currency: string };
export type Tariff = SupplierOfferConditions & { supplier: string | null; currency: string; date: string | null; product: string; adjusted?: number | null };
export type PriceBook = {
  codes?: Map<string,string|null>;
  tariffs: Map<string, Tariff>;
  references: Map<string, Reference>;
  currency: string;
  today: string;
  staleDays: number;
};

export type Cost = {
  origin: string;
  supplier: string | null;
  cents: number | null;
  date: string | null;
  staleDays: number;
  from: string | null;
  until: string | null;
  reference: Reference | null;
  tariff: Tariff | null;
  reasons: string[];
  siteProof?: boolean;
  catalogueProof?: boolean;
  siteDocument?: string | null;
  siteTransport?: string | null;
  siteReference?: string | null;
};

// A price on the line is a saved purchase cost. A newer catalogue value never replaces it.
export function purchaseCost(line: FoPriceLine & { unit_code: string | null }, book: PriceBook): Cost {
  const origin = readFoPriceOrigin(line.fo_price_origin);
  const tariff = line.selected_supplier_price_id ? book.tariffs.get(line.selected_supplier_price_id) ?? null : null;
  const reference = origin?.kind === "reference" && line.product_id === origin.source_id
    ? book.references.get(origin.source_id) ?? null : null;
  const site = origin?.kind === "site" ? origin.site : null;
  const cents = line.unit_price_ht_cents ?? null;
  const date = tariff?.date ?? reference?.date ?? site?.offer_date ?? null;
  const reasons: string[] = [];
  if (tariff) {
    if (!tariff.supplier) reasons.push("Fournisseur inconnu");
    if (!tariff.unit) reasons.push("Unité du tarif inconnue");
    if (tariff.product !== line.product_id || (origin && (origin.kind !== "supplier" || origin.source_id !== line.selected_supplier_price_id)))
      reasons.push("Origine du tarif à confirmer");
    if (tariff.unit_price_cents != null && offerEstimateUnitPriceCents(conversionForLineUnit(tariff, line.unit_code),
      tariff.adjusted ?? tariff.unit_price_cents) !== cents) reasons.push("Coût différent du tarif actuel");
  } else if (line.selected_supplier_price_id || origin?.kind === "supplier") reasons.push("Tarif introuvable");
  else if (reference) {
    if (!reference.quantity) reasons.push("Quantité de référence inconnue");
    if (!reference.unit || !areSupplierUnitsCompatible(line.unit_code, reference.unit)) reasons.push("Unité de référence incompatible");
    if (reference.cents !== cents) reasons.push("Prix de référence modifié");
    if (reference.currency !== book.currency) reasons.push("Devise différente");
  } else if (origin?.kind === "reference") reasons.push("Référence non validée ou retirée");
  else if (!site) reasons.push("Source à confirmer");
  if (!line.unit_code?.trim()) reasons.push("Unité à préciser");
  const siteProof = !!(site && (site.offer_reference || site.document) && !reasons.length);
  if (!tariff && !reference) reasons.push("Validité inconnue");
  return { origin: foCostBaseLabel(line), supplier: tariff?.supplier ?? site?.supplier ?? null,
    cents, date, staleDays: book.staleDays, from: tariff?.valid_from ?? null,
    until: tariff?.valid_from && tariff.valid_to ? supplierOfferValidityEnd(tariff.valid_from, tariff.valid_to) : null,
    reasons, reference, tariff,
    ...(!reasons.length && (origin?.kind === "reference" && reference || origin?.kind === "supplier" && tariff?.unit_price_cents != null)
      && { catalogueProof: true }),
    ...(site && { siteProof, siteTransport: origin?.transport_mode, siteDocument: site.document, siteReference: site.offer_reference }) };
}

export function priceReview(cost: Cost | null, quantity: number | null, unit: string,
  context: Pick<PriceBook, "currency" | "today">): { state: PriceState; reasons: string[]; documented?: boolean } {
  if (!cost) return { state: "missing", reasons: ["Aucun coût d’achat"] };
  const reasons = [...cost.reasons];
  const { tariff, reference, cents, date } = cost;
  // Only a site offer has a user-entered date. Assess it in the browser, on the same day as the form.
  const today = tariff || reference ? context.today : localDay();
  if (!date) reasons.push("Date inconnue");
  else if (date > today) reasons.push("Date future");
  else if (isPriceStale({ updatedAt: date }, cost.staleDays, new Date(today))) reasons.push("Prix ancien");
  const missing = cents == null || cents <= 0 && !(cents === 0 && tariff?.unit_price_cents === 0 &&
    (tariff.zero_price_kind === "free" || tariff.zero_price_kind === "included"));
  const documented = !missing && !!date && date <= today && !isPriceStale({ updatedAt: date }, cost.staleDays, new Date(today)) &&
    (cost.siteProof || (!!reference || !!tariff) && !cost.reasons.length);
  if (missing) reasons.unshift("Aucun coût d’achat");
  if (quantity == null || quantity <= 0) reasons.push("Quantité à préciser");
  const validity = cost.from && cost.until ? supplierOfferValidityState(cost.from, cost.until, context.today) : null;
  if (tariff) {
    const refusal = supplierOfferIneligibility(tariff, { ...context, quantity, unit });
    if (refusal) reasons.push(refusal);
    if (!validity) reasons.push("Validité inconnue");
    if (validity === "expired" && refusal !== "Offre expirée") reasons.push("Offre expirée");
    if (validity === "watch") reasons.push("Échéance dans moins de 30 jours");
  }
  if (reference) {
    const warning = referenceQuantityWarning(quantity, unit, { unit: reference.unit, reference_quantity: reference.quantity });
    if (warning) reasons.push(warning);
  }
  const state = missing ? "missing" : validity === "expired" ? "expired" : reasons.length ? "check" : "current";
  return { state, reasons: reasons.length ? reasons : ["Conditions compatibles"], ...(documented && { documented: true }) };
}

export function worstPrice(states: PriceState[]): PriceState {
  return (Object.keys(PRICE_STATES) as PriceState[]).find(state => states.includes(state)) ?? "missing";
}
