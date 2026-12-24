import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PricesTable } from "@/components/catalogue/prices-manager/PricesTable";
import { PRICE_COLUMNS, PRICE_COLUMNS_CONFIG } from "@/components/catalogue/prices-manager/price-columns";
import type { EnrichedPrice } from "@/components/catalogue/prices-manager/types";
import type { TableDensity } from "@/components/data-table/table-density";
import { TableViewMenu } from "@/components/data-table/TableViewMenu";
import { useTableColumns } from "@/components/data-table/useTableColumns";

/**
 * Failure modes guarded here (« Prix fournisseurs » table):
 *  1. what « Conditions et historique du tarif » showed (transport, source, supplier sheet, notes, update) cannot be
 *     reached any more;
 *  2. the quantity minimum or the purchase unit conversion is lost from the price;
 *  3. a column chosen in « Affichage » is not shown or not remembered, or Fournisseur / Article / Prix can be hidden;
 *  4. the state of a tariff is shown by its age instead of its validity.
 */

const OFFER: EnrichedPrice = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  supplier_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  product_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  supplier_sku: "FOURN-42",
  product_url: "https://fournisseur.example.test/fiche/42",
  unit: "barre",
  min_quantity: 10,
  unit_price_cents: 26245,
  currency: "EUR",
  valid_from: "2026-10-01",
  valid_to: "2027-03-31",
  is_active: true,
  transport_mode: "excluded",
  source_import_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  notes: "Remise chantier fictive",
  estimate_unit_code: "ml",
  estimate_units_per_purchase_unit: 3,
  purchase_rounding: "ceil",
  updated_at: "2026-11-20T10:00:00.000Z",
  _supplierName: "Fournisseur fictif",
  _productName: "Tube fonte DN100",
  _productReference: "FON-100",
  _freshnessLevel: "stale",
  _ageDays: 120,
  _validityState: "expired",
  _validityEnd: "2027-03-31",
  _supplierReference: "FOURN-42",
};

function Harness({ density = "comfortable" }: { density?: TableDensity }) {
  const columns = useTableColumns(PRICE_COLUMNS_CONFIG);
  return (
    <>
      <TableViewMenu density={{ value: density, onChange: vi.fn() }} columns={{ definitions: PRICE_COLUMNS, state: columns }} />
      <PricesTable
        items={[OFFER]}
        isInitialLoading={false}
        isEmpty={false}
        totalItems={1}
        density={density}
        sort={{ key: "updated_at", direction: "desc" }}
        onSort={vi.fn()}
        visibleColumns={columns.visible}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    </>
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("PricesTable", () => {
  it("keeps the minimum and the conversion under the price, and states the validity (2, 4)", () => {
    render(<Harness />);
    const row = screen.getAllByRole("row")[1]!;
    expect(row).toHaveTextContent("dès 10 barre");
    expect(row).toHaveTextContent("3 ml par barre · commande en unités entières");
    expect(row).toHaveTextContent("01/10/2026 → 31/03/2027");
    expect(within(row).getByText("Expiré")).toBeInTheDocument();
    expect(row).not.toHaveTextContent(/Ancien|Vieillissant/);
  });

  it("offers the former conditions as columns, remembered, the fixed ones not hideable (1, 3)", async () => {
    const user = userEvent.setup({ delay: null });
    const view = render(<Harness />);

    await user.click(screen.getByRole("button", { name: "Affichage" }));
    expect(screen.getByRole("menuitemcheckbox", { name: "Fournisseur" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitemcheckbox", { name: "Prix unitaire HT" })).toHaveAttribute("aria-disabled", "true");
    for (const name of ["Transport", "Source (import, fiche fournisseur)", "Notes", "Mise à jour"]) {
      await user.click(screen.getByRole("menuitemcheckbox", { name }));
    }
    await user.keyboard("{Escape}");

    const row = screen.getAllByRole("row")[1]!;
    expect(row).toHaveTextContent("Non inclus");
    expect(row).toHaveTextContent("Import");
    expect(within(row).getByRole("link", { name: /Fiche article du fournisseur/ })).toHaveAttribute(
      "href", "https://fournisseur.example.test/fiche/42",
    );
    expect(row).toHaveTextContent("Remise chantier fictive");
    expect(row).toHaveTextContent("20/11/2026");

    view.unmount();
    render(<Harness />);
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toContain("Transport");
  });

  it("holds each tariff on one line in the compact rows, the details in the price's title", () => {
    render(<Harness density="compact" />);
    const row = screen.getAllByRole("row")[1]!;
    expect(row).not.toHaveTextContent("3 ml par barre");
    expect(within(row).getByTitle("dès 10 barre · 3 ml par barre · commande en unités entières")).toBeInTheDocument();
  });

  it("keeps a long article reference and its designation independently readable in compact rows", () => {
    const reference = "FOURNISSEUR-ARTICLE-TUBE-FONTE-DN100-0004";
    render(<PricesTable items={[{ ...OFFER, _productReference: reference }]} density="compact"
      isInitialLoading={false} isEmpty={false} totalItems={1} sort={{ key: "updated_at", direction: "desc" }}
      onSort={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />);
    const article = screen.getByRole("cell", { name: /Tube fonte DN100/ });
    expect(within(article).getByTitle(reference)).toHaveTextContent(reference);
    expect(within(article).getByTitle(OFFER._productName)).toHaveTextContent(OFFER._productName);
    expect(within(article).getByText(reference)).toBeVisible();
    expect(within(article).getByText(OFFER._productName)).toBeVisible();
  });
});
