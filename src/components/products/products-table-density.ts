"use client";

import {
  DEFAULT_TABLE_DENSITY,
  readTableDensity,
  tableDensityKey,
  useTableDensity,
  writeTableDensity,
  type TableDensity,
} from "@/components/data-table/table-density";

/**
 * How tall a row of the products table is, kept in the person's browser for the active company: « Compacte », one
 * line per article (the default, 2 500 imported articles read at a glance), or « Confortable », the stacked cells
 * with the price source, the review link and the supplier tariff each on its own line. The shared table density,
 * under the products table's own key.
 */
export type ProductsTableDensity = TableDensity;

export const DEFAULT_PRODUCTS_TABLE_DENSITY: ProductsTableDensity = DEFAULT_TABLE_DENSITY;

const TABLE_ID = "products";

export function productsTableDensityKey(userId: string | null | undefined, tenantId: string | null | undefined) {
  return tableDensityKey(TABLE_ID, userId, tenantId);
}

export const readProductsTableDensity = readTableDensity;
export const writeProductsTableDensity = writeTableDensity;

/** The density of the products table for the signed-in person and active company, and its setter. */
export function useProductsTableDensity() {
  return useTableDensity(TABLE_ID);
}
