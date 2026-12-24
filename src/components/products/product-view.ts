import type { ProductRecord } from "@/components/products/ProductFormModal";
import type { ProductCatalogueStatus } from "@/lib/catalogue/product-validation";
import type { PriceFreshnessLevel } from "@/lib/catalogue/stale-prices";

/** One row of `/api/catalogue?view=page`: the product plus its price-coverage facts. */
export type ProductView = ProductRecord & {
  catalogue_status: ProductCatalogueStatus;
  supply_type_id: string | null;
  reliability_score: number | null;
  /** Created from a line of a material request: « Nouveau » until it is validated (TI-690). */
  created_from_material_request?: boolean;
  _supplyTypeName: string | null;
  _status: "active" | "archived";
  _priceStatus: "none" | PriceFreshnessLevel;
  _supplierPriceCount: number;
  /**
   * Suppliers the article is linked to: its active supplier references (supplier_catalog_items), the « Fournisseurs »
   * of its form, under which its tariffs hang. Optional for rows built before it was read.
   */
  _supplierCount?: number;
  _bestSupplierPriceCents: number | null;
  _bestSupplierName: string | null;
  _bestSupplierPriceUpdatedAt: string | null;
  _referencePriceSourceOrderId: string | null;
  _referencePriceSourceOrderReference: string | null;
  _referencePriceSourceSupplierName: string | null;
  _referencePriceSourceDate: string | null;
};

export type ProductCatalogueCounters = {
  active: number;
  covered: number;
  withoutSupplierPrice: number;
  stale: number;
  /** Drafts, archived or not: the list of the « Brouillons » validation filter. */
  draft: number;
  /** Archived articles: the list of the « Archivés » status filter. */
  archived: number;
  /** Articles with a reference price (a validated 0 € among them). */
  withReferencePrice: number;
  /** Articles without one (0 €, never validated): the list of the « Sans prix de référence » filter. */
  withoutReferencePrice: number;
};

/** A price of 0 is a price still to set, unless it was validated as such. */
export function hasReferencePrice(product: Pick<ProductRecord, "unit_price_cents" | "reference_price_validation_id">) {
  return product.unit_price_cents !== 0 || Boolean(product.reference_price_validation_id);
}
