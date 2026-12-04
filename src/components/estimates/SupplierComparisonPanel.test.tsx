import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SupplierComparisonPanel,
  type SupplierComparisonAlternative,
} from "@/components/estimates/SupplierComparisonPanel";

const alternatives: SupplierComparisonAlternative[] = [
  {
    kind: "best_price",
    supplier_price_id: "price-best",
    supplier_id: "supplier-best",
    supplier_name: "Best Supplier",
    adjusted_unit_price_cents: 900,
    unit_price_cents: 900,
    currency: "EUR",
    supplier_reference: "BEST-1",
    updated_at: "2026-02-20T00:00:00.000Z",
    is_stale: false,
    catalogue_url: "https://example.com/best",
    product_designation: "Faux plafond acoustique",
    is_selected: false,
  },
  {
    kind: "most_recent",
    supplier_price_id: "price-recent",
    supplier_id: "supplier-recent",
    supplier_name: "Recent Supplier",
    adjusted_unit_price_cents: 1200,
    unit_price_cents: 1200,
    currency: "EUR",
    supplier_reference: "RECENT-1",
    updated_at: "2026-03-05T00:00:00.000Z",
    is_stale: false,
    catalogue_url: "https://example.com/recent",
    product_designation: "Faux plafond acoustique",
    is_selected: false,
  },
  {
    kind: "preferred_supplier",
    supplier_price_id: "price-preferred",
    supplier_id: "supplier-preferred",
    supplier_name: "Preferred Supplier",
    adjusted_unit_price_cents: 1000,
    unit_price_cents: 1000,
    currency: "EUR",
    supplier_reference: "PREF-1",
    updated_at: "2026-02-10T00:00:00.000Z",
    is_stale: false,
    catalogue_url: "https://example.com/preferred",
    product_designation: "Faux plafond acoustique",
    is_selected: false,
  },
  {
    kind: "selected_current",
    supplier_price_id: "price-old",
    supplier_id: "supplier-old",
    supplier_name: "Old Supplier",
    adjusted_unit_price_cents: 1100,
    unit_price_cents: 1100,
    currency: "EUR",
    supplier_reference: "OLD-1",
    updated_at: "2025-10-01T00:00:00.000Z",
    is_stale: true,
    catalogue_url: "https://example.com/old",
    product_designation: "Faux plafond acoustique",
    is_selected: true,
  },
];

describe("SupplierComparisonPanel", () => {
  afterEach(() => {
    cleanup();
  });

  it.each([[false, "4,48"], [true, "4,49"]])("arrondit le total d’une offre comme le moteur du devis (v3 : %s)", (isV3, total) => {
    render(<SupplierComparisonPanel isOpen itemTitle="Sol" isLoading={false} error={null} isReadOnly={false}
      estimateCurrency="EUR" quantity={1.5} itemUnit="m²" isV3={isV3} onClose={vi.fn()} onSelectAlternative={vi.fn()}
      alternatives={[{ ...alternatives[1], unit: "m²", adjusted_unit_price_cents: 299, unit_price_cents: 299 }]} />);
    expect(screen.getByText(`Total fourniture : ${total} € HT`)).toBeVisible();
  });

  it("attribue le badge au meilleur prix applicable sans déplacer le minimum de 150 m²", () => {
    render(<SupplierComparisonPanel isOpen itemTitle="Sol" isLoading={false} error={null} isReadOnly={false}
      estimateCurrency="EUR" quantity={80} itemUnit="m²" isV3={false} onClose={vi.fn()} onSelectAlternative={vi.fn()}
      alternatives={[
        { ...alternatives[0], unit: "m²", min_quantity: 150 },
        { ...alternatives[1], unit: "m²" },
        { ...alternatives[2], unit: "m²", is_withdrawn: true },
      ]} />);
    const [belowMinimum, applicable, withdrawn] = screen.getAllByRole("article");
    expect(within(belowMinimum).getByText("Minimum 150 m²")).toBeVisible();
    expect(within(belowMinimum).queryByText("Meilleur prix")).toBeNull();
    expect(within(applicable).getByText("Meilleur prix")).toBeVisible();
    expect(applicable).toHaveClass("ring-1");
    expect(belowMinimum).not.toHaveClass("ring-1");
    expect(withdrawn).not.toHaveClass("ring-1");
    expect(within(applicable).getByRole("button", { name: "Retenir cette offre" })).toBeEnabled();
    expect(within(withdrawn).getByRole("button", { name: "Retenir cette offre" })).toBeDisabled();
  });

  it("affiche un prix fournisseur dans sa devise, jamais en euros", () => {
    render(
      <SupplierComparisonPanel
        isOpen
        isV3={false}
        itemTitle="Faux plafond acoustique"
        alternatives={[
          {
            ...alternatives[0]!,
            currency: "USD",
            adjusted_unit_price_cents: 100000,
            unit_price_cents: 100000,
          },
        ]}
        isLoading={false}
        error={null}
        isReadOnly={false}
      estimateCurrency="EUR"
        onClose={vi.fn()}
        onSelectAlternative={vi.fn()}
      />
    );

    const priceText =
      document.querySelector(".estimate-supplier-comparison-option__price")
        ?.textContent ?? "";
    expect(priceText).not.toContain("€");
    expect(priceText).toMatch(/\$|USD/);
  });

  it("exclut le prix le plus bas libellé dans une autre devise du classement et du total de ligne", () => {
    // 5d21030 avait bloque la PRESELECTION automatique sur ce motif, mais la
    // selection manuelle depuis ce panneau restait ouverte : un prix en USD
    // etait injecte tel quel dans un devis EUR, et passait pour des euros.
    const onSelectAlternative = vi.fn();
    render(
      <SupplierComparisonPanel
        isOpen
        isV3={false}
        itemTitle="Faux plafond acoustique"
        alternatives={[
          { ...alternatives[0]!, currency: "USD" },
          { ...alternatives[1]!, currency: "EUR" },
        ]}
        isLoading={false}
        error={null}
        isReadOnly={false}
        estimateCurrency="EUR"
        quantity={2}
        onClose={vi.fn()}
        onSelectAlternative={onSelectAlternative}
      />
    );

    const [foreignOffer, comparableOffer] = screen.getAllByRole("article");
    const foreign = within(foreignOffer);
    const comparable = within(comparableOffer);
    expect(foreign.getByRole("button", { name: "Retenir cette offre" })).toBeDisabled();
    expect(foreign.getByText("Conversion de devise requise")).toBeVisible();
    expect(foreign.queryByText("Meilleur prix")).toBeNull();
    expect(foreign.queryByText(/Total fourniture/)).toBeNull();
    expect(comparable.getByRole("button", { name: "Retenir cette offre" })).toBeEnabled();
    expect(comparable.getByText("Meilleur prix")).toBeVisible();
    expect(comparable.getByText("Total fourniture : 24,00 € HT")).toBeVisible();
  });

  it("laisse selectionner un prix sans devise renseignee", () => {
    // Le catalogue historique ne renseignait pas la devise : la traiter comme
    // incompatible bloquerait tout l existant.
    render(
      <SupplierComparisonPanel
        isOpen
        isV3={false}
        itemTitle="Faux plafond acoustique"
        alternatives={[{ ...alternatives[0]!, currency: null }]}
        isLoading={false}
        error={null}
        isReadOnly={false}
        estimateCurrency="EUR"
        onClose={vi.fn()}
        onSelectAlternative={vi.fn()}
      />
    );

    expect(
      screen.getAllByRole("button", { name: "Retenir cette offre" })[0]
    ).not.toBeDisabled();
  });
});
