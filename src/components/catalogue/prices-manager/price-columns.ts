import {
  scopedStorageKey,
  type TableColumn,
  type TableColumnsConfig,
} from "@/components/data-table/table-columns";

/**
 * The columns of the « Prix fournisseurs » table, chosen like those of Produits (« Colonnes », kept in the person's
 * browser). Fournisseur, Article and Prix unitaire HT are always shown; by default the table shows the supplier
 * reference, the validity and the state of each tariff. What the former « Conditions et historique du tarif » held
 * (transport, source, notes, last update) is offered as optional columns; the quantity minimum and the purchase unit
 * conversion stay under the price.
 */
export type PriceColumnId =
  | "supplier"
  | "article"
  | "supplierReference"
  | "price"
  | "validity"
  | "state"
  | "transport"
  | "source"
  | "notes"
  | "updatedAt";

export const PRICE_COLUMNS: readonly TableColumn<PriceColumnId>[] = [
  { id: "supplier", label: "Fournisseur", fixed: true, sortKey: "supplier" },
  { id: "article", label: "Article", fixed: true, sortKey: "product" },
  { id: "supplierReference", label: "Réf. fournisseur" },
  { id: "price", label: "Prix unitaire HT", fixed: true, sortKey: "unit_price_cents" },
  { id: "validity", label: "Validité", sortKey: "validity" },
  { id: "state", label: "État du tarif" },
  { id: "transport", label: "Transport" },
  { id: "source", label: "Source", menuLabel: "Source (import, fiche fournisseur)" },
  { id: "notes", label: "Notes" },
  { id: "updatedAt", label: "Mise à jour", sortKey: "updated_at" },
];

export const DEFAULT_PRICE_COLUMNS: readonly PriceColumnId[] = ["supplierReference", "validity", "state"];

export function priceColumnsStorageKey(profileId?: string, tenantId?: string | null) {
  return scopedStorageKey("mergeone:supplier-prices-columns:v1", profileId, tenantId);
}

export const PRICE_COLUMNS_CONFIG: TableColumnsConfig<PriceColumnId> = {
  columns: PRICE_COLUMNS,
  defaults: DEFAULT_PRICE_COLUMNS,
  storageKey: priceColumnsStorageKey,
};

/** The density of the table, kept under its own key (shared « Compacte / Confortable » control). */
export const PRICES_TABLE_ID = "supplier-prices";
