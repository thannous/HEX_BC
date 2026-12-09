import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProductsTable } from "@/components/products/ProductsTable";
import type { ProductColumnId } from "@/components/products/product-columns";
import type { ProductsTableDensity } from "@/components/products/products-table-density";
import type { ProductView } from "@/components/products/product-view";

/**
 * Failure modes guarded here (products table density):
 *  1. the compact rows drop what the comfortable ones say: the price source, the review of the price or the
 *     supplier tariff can no longer be reached by keyboard or screen reader;
 *  2. a compact price cell stacks its facts again, so a row is several lines tall;
 *  3. the comfortable rows differ from the stacked cells they replaced.
 */

function buildProduct(overrides: Partial<ProductView>): ProductView {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    created_at: "2026-11-10T08:00:00.000Z",
    updated_at: "2026-11-10T08:00:00.000Z",
    reference: "TE-RED-54",
    designation: "Té réduit inox serti 54-28",
    product_type: "Té réduit",
    material: "Inox 304L",
    grade: null,
    dimensions: "54-28",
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
    _supplyTypeName: "Tuyauterie inox",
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
    ...overrides,
  };
}

const UNPRICED = buildProduct({});
const PRICED = buildProduct({
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  designation: "Tube inox 304L DN50",
  reference: "TUB-DN50",
  unit: "m",
  unit_price_cents: 1250,
  catalogue_status: "draft",
  _priceStatus: "fresh",
  _supplierPriceCount: 2,
  _bestSupplierPriceCents: 1100,
  _bestSupplierName: "Négoce fictif",
});

function renderTable(density: ProductsTableDensity, visibleColumns?: ReadonlySet<ProductColumnId>) {
  const onReviewPrice = vi.fn();
  render(
    <ProductsTable
      products={[UNPRICED, PRICED]}
      visibleColumns={visibleColumns}
      isInitialLoading={false}
      isCatalogueEmpty={false}
      totalItems={2}
      updatingStatusId={null}
      density={density}
      onCreate={vi.fn()}
      onTemplateImport={vi.fn()}
      onEdit={vi.fn()}
      onReviewPrice={onReviewPrice}
      onToggleArchive={vi.fn()}
      onValidate={vi.fn()}
    />,
  );
  return { onReviewPrice };
}

function priceCellOf(product: ProductView) {
  const row = screen.getByText(product.designation).closest("tr");
  if (!row) throw new Error(`No row for ${product.designation}`);
  const cell = within(row).getByRole("button", { name: `Examiner le prix de ${product.designation}` }).closest("td");
  if (!cell) throw new Error(`No price cell for ${product.designation}`);
  return cell;
}

describe("ProductsTable, compact rows", () => {
  afterEach(cleanup);

  it("marks the table as compact", () => {
    renderTable("compact");
    expect(screen.getByRole("table")).toHaveAttribute("data-density", "compact");
  });

  it("puts the missing price and the tariff hint on one line, the details behind the review button (1, 2)", async () => {
    const user = userEvent.setup({ delay: null });
    const { onReviewPrice } = renderTable("compact");
    const cell = priceCellOf(UNPRICED);

    // One line: every visible fact of the cell sits in a single row container.
    expect(cell.children).toHaveLength(1);
    expect(within(cell).getByText("Prix manquant", { exact: true })).toBeInTheDocument();
    // No source beside a missing price: « Prix manquant · Examiner ».
    expect(within(cell).queryByText("À définir à partir des offres", { exact: true })).not.toBeInTheDocument();
    expect(within(cell).getByText("Aucun tarif", { exact: true })).toBeInTheDocument();

    const review = within(cell).getByRole("button", { name: `Examiner le prix de ${UNPRICED.designation}` });
    expect(review).toHaveAccessibleDescription(/À définir à partir des offres/);
    await user.click(review);
    expect(onReviewPrice).toHaveBeenCalledWith(UNPRICED);
  });

  it("shows the price, its unit, its source and the best supplier tariff on the same line", () => {
    renderTable("compact");
    const cell = priceCellOf(PRICED);

    expect(cell.children).toHaveLength(1);
    expect(cell).toHaveTextContent(/12,50\s*€\s*\/m/);
    expect(within(cell).getByText("Saisie interne", { exact: true })).toBeInTheDocument();
    expect(within(cell).getByText(/Fournisseur 11,00\s*€/)).toBeInTheDocument();
    const review = within(cell).getByRole("button", { name: `Examiner le prix de ${PRICED.designation}` });
    expect(review).toHaveAccessibleDescription(/Saisie interne/);
    expect(review).toHaveAccessibleDescription(/Négoce fictif/);
  });

  it("keeps the draft mark beside the designation", () => {
    renderTable("compact");
    const row = screen.getByText(PRICED.designation).closest("tr")!;
    expect(within(row).getByText("Brouillon", { exact: true })).toBeInTheDocument();
  });
});

describe("ProductsTable, compact rows with chosen columns", () => {
  afterEach(cleanup);

  const CHOSEN = new Set<ProductColumnId>(["family", "price", "supplierPrices", "updatedAt"]);

  function cellOf(product: ProductView, header: string) {
    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
    const index = headers.indexOf(header);
    if (index < 0) throw new Error(`No column ${header}`);
    const row = screen.getByText(product.designation).closest("tr")!;
    return row.children[index] as HTMLElement;
  }

  it("keeps the reference price block on one line among chosen columns (2)", () => {
    renderTable("compact", CHOSEN);
    expect(priceCellOf(PRICED).children).toHaveLength(1);
    expect(cellOf(PRICED, "Prix de référence")).toHaveTextContent(/^12,50\s*€/);
    expect(cellOf(UNPRICED, "Prix de référence")).toHaveTextContent(/^Prix manquant/);
  });

  it("puts the best supplier tariff and its count on one line, who in its title (2)", () => {
    renderTable("compact", CHOSEN);
    const cell = cellOf(PRICED, "Tarifs fournisseurs");
    expect(cell.children).toHaveLength(1);
    expect(cell).toHaveTextContent(/11,00\s*€\s*2 tarifs/);
    expect(cell.firstElementChild).toHaveAttribute("title", expect.stringContaining("Négoce fictif"));
  });

  it("stacks the supplier tariff details in comfortable rows (3)", () => {
    renderTable("comfortable", CHOSEN);
    const cell = cellOf(PRICED, "Tarifs fournisseurs");
    expect(within(cell).getByText(/Négoce fictif/)).toBeInTheDocument();
    expect(cell.children.length).toBeGreaterThan(1);
  });
});

describe("ProductsTable, comfortable rows", () => {
  afterEach(cleanup);

  it("stacks the price source, the review link and the tariff as before (3)", () => {
    renderTable("comfortable");
    expect(screen.getByRole("table")).toHaveAttribute("data-density", "comfortable");
    const cell = priceCellOf(UNPRICED);

    expect(within(cell).getByText("À définir à partir des offres", { exact: true })).toBeInTheDocument();
    expect(within(cell).getByRole("button", { name: `Examiner le prix de ${UNPRICED.designation}` })).toHaveTextContent(
      "Examiner le prix",
    );
    expect(within(cell).getByText("Aucun tarif", { exact: true })).toBeInTheDocument();
    expect(cell.children.length).toBeGreaterThan(1);
  });
});
