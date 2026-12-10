import type { SupplierPrice } from "@/components/catalogue/types";
import type { SupplierOfferValidityState } from "@/lib/catalogue/supplier-offer-validity";

export type EnrichedPrice = SupplierPrice & {
  _supplierName: string;
  _productName: string;
  _productReference?: string | null;
  /** Legacy age of the tariff (updated_at); the page states its validity instead. */
  _freshnessLevel: "fresh" | "aging" | "stale";
  _ageDays: number;
  /**
   * « État du tarif » (public.supplier_offer_validity_state), read with the page; absent on an offer built elsewhere
   * (form fixtures), which the form does not need.
   */
  _validityState?: SupplierOfferValidityState;
  /** The last day the tariff counts: the earlier of valid_to and valid_from + 6 months. */
  _validityEnd?: string | null;
  /** The offer's supplier reference, else its supplier catalog item's; null when neither has one. */
  _supplierReference?: string | null;
};

export type SupplierPricesCounters = {
  total: number;
  fresh: number;
  aging: number;
  stale: number;
  uniqueSuppliers: number;
  current: number;
  watch: number;
  expired: number;
  upcoming: number;
  /** Tariffs without supplier reference: they never count in the reference price. */
  missingSupplierReference: number;
};

export type SupplierPricesPage = {
  items: EnrichedPrice[];
  pagination: {
    page: number;
    size: 25 | 50 | 100;
    totalItems: number;
    totalPages: number;
  };
  counters: SupplierPricesCounters;
  /** The filter choices: suppliers and units of the company's tariffs (of the article in its view). */
  facets: {
    suppliers: Array<{ id: string; name: string }>;
    units: string[];
  };
};
