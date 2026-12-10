"use client";

import { TableColumnsMenu } from "@/components/data-table/TableColumnsMenu";
import { PRODUCT_COLUMNS } from "@/components/products/product-columns";
import type { ProductColumnsState } from "@/components/products/useProductColumns";

/** « Colonnes » of the products table: the columns to show, Référence and Désignation always among them. */
export function ProductColumnsMenu({ columns }: { columns: ProductColumnsState }) {
  return <TableColumnsMenu definitions={PRODUCT_COLUMNS} columns={columns} />;
}
