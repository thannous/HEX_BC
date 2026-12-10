"use client";

import { useTableColumns, type TableColumnsState } from "@/components/data-table/useTableColumns";
import { PRODUCT_COLUMNS_CONFIG, type ProductColumnId } from "@/components/products/product-columns";

export type ProductColumnsState = TableColumnsState<ProductColumnId>;

/**
 * The columns one person chose for the products table in the active company, kept in their browser (shared column
 * chooser). Without a current (v2) choice, a v1 choice is read through migrateLegacyProductColumns; the next save
 * stores v2 and forgets v1.
 */
export function useProductColumns(): ProductColumnsState {
  return useTableColumns(PRODUCT_COLUMNS_CONFIG);
}
