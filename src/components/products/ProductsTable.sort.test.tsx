import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProductsTable } from "@/components/products/ProductsTable";
import type { ProductView } from "@/components/products/product-view";

/**
 * Failure modes guarded here (products table, sort by header):
 *  1. a sortable column cannot be sorted from its header, or its header does not say the order to a screen reader;
 *  2. the direction shown differs from the list's;
 *  3. a click on the header of the sorted column does not reverse the order.
 */

const PRODUCT: ProductView = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  created_at: "2026-11-10T08:00:00.000Z",
  updated_at: "2026-11-10T08:00:00.000Z",
  reference: "TE-RED-54",
  designation: "Té réduit inox serti 54-28",
  product_type: null,
  material: null,
  grade: null,
  dimensions: null,
  standard: null,
  unit: "u",
  unit_price_cents: 0,
  reference_quantity: null,
  reference_transport_mode: null,
  reference_price_validation_id: null,
  is_active: true,
  catalogue_status: "validated",
  supply_type_id: null,
  reliability_score: null,
  _supplyTypeName: null,
  _status: "active",
  _priceStatus: "none",
  _supplierPriceCount: 0,
  _bestSupplierPriceCents: null,
  _bestSupplierName: null,
  _bestSupplierPriceUpdatedAt: null,
  _referencePriceSourceOrderId: null,
  _referencePriceSourceOrderReference: null,
  _referencePriceSourceSupplierName: null,
  _referencePriceSourceDate: null,
};

function renderTable(sort: { key: string; direction: "asc" | "desc" }) {
  const onSort = vi.fn();
  render(
    <ProductsTable
      products={[PRODUCT]}
      isInitialLoading={false}
      isCatalogueEmpty={false}
      totalItems={1}
      updatingStatusId={null}
      sort={sort}
      onSort={onSort}
      onCreate={vi.fn()}
      onTemplateImport={vi.fn()}
      onEdit={vi.fn()}
      onReviewPrice={vi.fn()}
      onToggleArchive={vi.fn()}
      onValidate={vi.fn()}
    />,
  );
  return { onSort };
}

describe("ProductsTable, sort by header", () => {
  afterEach(cleanup);

  it("says the order on the sorted column only (1, 2)", () => {
    renderTable({ key: "designation", direction: "asc" });
    expect(screen.getByRole("columnheader", { name: /Désignation/ })).toHaveAttribute("aria-sort", "ascending");
    expect(screen.getByRole("columnheader", { name: /Référence/ })).not.toHaveAttribute("aria-sort");
    expect(screen.getByRole("columnheader", { name: /Prix/ })).not.toHaveAttribute("aria-sort");
    cleanup();

    renderTable({ key: "unit_price_cents", direction: "desc" });
    expect(screen.getByRole("columnheader", { name: /Prix/ })).toHaveAttribute("aria-sort", "descending");
    expect(screen.getByRole("columnheader", { name: /Désignation/ })).not.toHaveAttribute("aria-sort");
  });

  it("sorts on another column from its header (1)", async () => {
    const user = userEvent.setup({ delay: null });
    const { onSort } = renderTable({ key: "designation", direction: "asc" });
    await user.click(screen.getByRole("button", { name: /Référence/ }));
    expect(onSort).toHaveBeenCalledWith("reference");
    await user.click(screen.getByRole("button", { name: /Prix/ }));
    expect(onSort).toHaveBeenCalledWith("unit_price_cents");
  });

  it("reverses the sorted column from its header (3)", async () => {
    const user = userEvent.setup({ delay: null });
    const { onSort } = renderTable({ key: "designation", direction: "asc" });
    await user.click(screen.getByRole("button", { name: /Désignation/ }));
    expect(onSort).toHaveBeenCalledWith("designation");
  });

  it("sorts the chosen Famille and Dernière mise à jour columns, not the other optional ones (1, 2)", async () => {
    const user = userEvent.setup({ delay: null });
    const onSort = vi.fn();
    render(
      <ProductsTable
        products={[PRODUCT]}
        isInitialLoading={false}
        isCatalogueEmpty={false}
        totalItems={1}
        updatingStatusId={null}
        sort={{ key: "updated_at", direction: "desc" }}
        onSort={onSort}
        visibleColumns={new Set(["family", "unit", "referencePrice", "price", "updatedAt"])}
        onCreate={vi.fn()}
        onTemplateImport={vi.fn()}
        onEdit={vi.fn()}
        onReviewPrice={vi.fn()}
        onToggleArchive={vi.fn()}
        onValidate={vi.fn()}
      />,
    );
    expect(screen.getByRole("columnheader", { name: /Dernière mise à jour/ })).toHaveAttribute("aria-sort", "descending");
    expect(screen.getByRole("columnheader", { name: /Famille/ })).not.toHaveAttribute("aria-sort");
    expect(screen.queryByRole("button", { name: /Unité/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Prix de référence/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Famille/ }));
    expect(onSort).toHaveBeenCalledWith("supply_type_name");
    await user.click(screen.getByRole("button", { name: /Dernière mise à jour/ }));
    expect(onSort).toHaveBeenCalledWith("updated_at");
  });

  it("keeps plain headers when the table is not sortable", () => {
    render(
      <ProductsTable
        products={[PRODUCT]}
        isInitialLoading={false}
        isCatalogueEmpty={false}
        totalItems={1}
        updatingStatusId={null}
        onCreate={vi.fn()}
        onTemplateImport={vi.fn()}
        onEdit={vi.fn()}
        onReviewPrice={vi.fn()}
        onToggleArchive={vi.fn()}
        onValidate={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /Désignation/ })).not.toBeInTheDocument();
  });
});
