import type { EstimateItem } from "@/lib/estimates/editor-read-client";
import { supplierOfferZeroPriceLabel } from "@/lib/estimates/supplier-offer-price";
import type { SupplierComparisonResult } from "../hooks/useEstimateSupplierComparison";
import { comparisonLineTotal, compareOffersForLine, formatSupplierPrice } from "../supplier-comparison-amounts";
import { selectedGridOffer } from "./selected-grid-offer";

type ComparisonLine = Pick<EstimateItem, "id" | "title" | "quantity" | "unit_price_ht_cents" | "selected_supplier_price_id" | "selected_supplier_details">;

export function quoteSupplierComparison(item: ComparisonLine, comparison: SupplierComparisonResult, unit: string | null, currency: string, isV3: boolean) {
  const quantity = item.quantity;
  const { offers, applicable, cheapest } = compareOffersForLine(comparison.alternatives, { currency, quantity, unit, isV3 });
  const identity = (name?: string, reference?: string | null) => ({
    fournisseur: name?.slice(0, 60) ?? null, ref: reference?.slice(0, 40) ?? null,
  });
  const retained = selectedGridOffer(item, comparison);
  const retainedPrice = item.unit_price_ht_cents;
  const retainedTotal = typeof retainedPrice === "number" && typeof quantity === "number"
    ? comparisonLineTotal(retainedPrice, quantity, isV3) : null;
  // The offer's identifier, what the pricing round retains it by (TI-746), costs a UUID per offer. To keep eight offers
  // in the 1 500 characters, an offer says only what differs: its unit when it is not the line's, its staleness when
  // stale, and « applicable: false » with its reason when it may not be retained.
  const lineUnit = unit?.slice(0, 32) || "u";
  const rows = [...applicable, ...offers.filter(row => row.ineligibility)].slice(0, 8).map(({ offer, ineligibility, linePrice, totalCents }) => ({
    offre: offer.supplier_price_id, ...identity(offer.supplier_name, offer.supplier_reference),
    ...(offer.is_stale === true && { perimee: true }),
    ...((linePrice.unit?.slice(0, 32) || lineUnit) !== lineUnit && { unite: linePrice.unit?.slice(0, 32) ?? null }),
    pu_ht: offer.unit_price_cents == null ? null : supplierOfferZeroPriceLabel(offer.zero_price_kind) ?? formatSupplierPrice(linePrice.priceCents, offer.currency),
    total_ht: totalCents === null ? null : formatSupplierPrice(totalCents, offer.currency),
    ...(ineligibility && { applicable: false, motif: ineligibility.slice(0, 100) }),
  }));
  const result = {
    ligne: item.id, libelle: item.title.slice(0, 80), quantite: quantity, unite: lineUnit,
    offre_retenue: item.selected_supplier_price_id ? { ...identity(retained.name, retained.reference),
      pu_ht: retainedPrice == null ? null : formatSupplierPrice(retainedPrice, currency) } : null,
    moins_chere: cheapest ? identity(cheapest.offer.supplier_name, cheapest.offer.supplier_reference) : null,
    economie_ht: item.selected_supplier_price_id && retainedTotal !== null && cheapest?.totalCents != null
      ? formatSupplierPrice(Math.max(0, retainedTotal - cheapest.totalCents), currency) : null,
    lignes: rows, autres: offers.length - rows.length,
    indication: "Aucun choix enregistré. Le chiffreur choisit dans le comparateur.",
  };
  while (rows.length && JSON.stringify(result).length > 1500) {
    rows.pop();
    result.autres++;
  }
  return result;
}
