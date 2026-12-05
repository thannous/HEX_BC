import { createContext } from "react";
import type { SupplierComparisonResult } from "@/components/estimates/hooks/useEstimateSupplierComparison";
import type { EstimateItem } from "@/lib/estimates/editor-read-client";
import { isPendingCreateEstimateItem } from "@/lib/estimates/editor-items";
import type { OfferSelectionPatch } from "@/lib/estimates/pricing-round";

export function isComparableSupplierLine(item: EstimateItem, conversionPending: boolean) {
  return !isPendingCreateEstimateItem(item) && !conversionPending;
}

export type ComparableLineRef = { current: ((item: EstimateItem) => boolean) | null };

export type GridOfferCache = Record<string, SupplierComparisonResult>;

export const GridOfferCacheContext = createContext<{ current: GridOfferCache } | null>(null);

/**
 * « Retenir cette offre » as the comparison panel writes it, with its suggestion tracking (TI-746): what the pricing round
 * applies once the member clicks « Appliquer ». Filled by the grid's comparison; null while the grid is not mounted.
 */
export type RetainOfferRef = { current: ((itemId: string, patch: OfferSelectionPatch) => void) | null };
export const RetainOfferContext = createContext<RetainOfferRef | null>(null);

export function selectedGridOffer(item: Pick<EstimateItem, "selected_supplier_price_id" | "selected_supplier_details">, comparison?: SupplierComparisonResult) {
  const id = item.selected_supplier_price_id;
  const alternative = id ? comparison?.alternatives.find(offer => offer.supplier_price_id === id) : undefined;
  const saved = item.selected_supplier_details?.price_id === id ? item.selected_supplier_details : null;
  return { name: alternative?.supplier_name.trim() || saved?.name?.trim(), reference: alternative?.supplier_reference?.trim() || saved?.reference?.trim() };
}
