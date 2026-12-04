import { compareSupplierPrices } from "@/lib/estimates/supplier-comparison";
import type { EstimateItem } from "@/lib/estimates/editor-read-client";
import { supplierOfferZeroPriceLabel } from "@/lib/estimates/supplier-offer-price";
import type { SupplierComparisonResult } from "../hooks/useEstimateSupplierComparison";
import { comparisonLineTotal, comparisonOfferAmounts, formatSupplierPrice } from "../supplier-comparison-amounts";
import { selectedGridOffer } from "./selected-grid-offer";

export function quoteSupplierComparison(item: EstimateItem, comparison: SupplierComparisonResult, unit: string | null, currency: string) {
  const quantity = item.quantity;
  const offers = comparison.alternatives.map(offer => ({
    offer, ...comparisonOfferAmounts(offer, { currency, quantity, unit }),
  }));
  const applicable = offers.filter(row => !row.ineligibility);
  const cheapest = applicable.toSorted((left, right) => compareSupplierPrices(
    left.linePrice.priceCents, right.linePrice.priceCents, left.offer.updated_at, right.offer.updated_at,
  ))[0];
  const identity = (name?: string, reference?: string | null) => ({
    fournisseur: name?.slice(0, 60) ?? null, reference: reference?.slice(0, 40) ?? null,
  });
  const retained = selectedGridOffer(item, comparison);
  const retainedPrice = item.unit_price_ht_cents;
  const retainedTotal = typeof retainedPrice === "number" && typeof quantity === "number"
    ? comparisonLineTotal(retainedPrice, quantity) : null;
  const rows = [...applicable, ...offers.filter(row => row.ineligibility)].slice(0, 8).map(({ offer, ineligibility, linePrice, totalCents }) => ({
    ...identity(offer.supplier_name, offer.supplier_reference),
    unite: linePrice.unit?.slice(0, 32) ?? null,
    pu_ht: supplierOfferZeroPriceLabel(offer.zero_price_kind) ?? formatSupplierPrice(linePrice.priceCents, offer.currency),
    montant_ht: totalCents === null ? null : formatSupplierPrice(totalCents, offer.currency),
    applicable: !ineligibility, ...(ineligibility && { motif: ineligibility.slice(0, 100) }),
  }));
  const result = {
    ligne: item.id, libelle: item.title.slice(0, 80), quantite: quantity, unite: unit?.slice(0, 32) || "u",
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
