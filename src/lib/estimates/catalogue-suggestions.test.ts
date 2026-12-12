import { describe, expect, it } from "vitest";

import {
  mergeCatalogueProductSuggestions,
  type CatalogueProductSuggestionRecord,
} from "@/lib/estimates/catalogue-suggestions";

function product(
  partial: Partial<CatalogueProductSuggestionRecord>,
): CatalogueProductSuggestionRecord {
  return {
    id: "product-1",
    designation: "Produit",
    reference: null,
    supply_types: null,
    product_type: null,
    material: null,
    grade: null,
    dimensions: null,
    standard: null,
    unit: "u",
    unit_price_cents: 0,
    updated_at: "2026-08-20T19:34:00.000Z",
    ...partial,
  };
}

describe("mergeCatalogueProductSuggestions", () => {
  it("transmet le volume de la référence validée sans sa pièce d’achat ni son identifiant de validation", () => {
    const row = product({ unit: "m", unit_price_cents: 1250, catalogue_status: "validated",
      reference_price_validation_id: "validation-privée", reference_quantity: 800 });
    const get = (patch: Partial<CatalogueProductSuggestionRecord>) => mergeCatalogueProductSuggestions({
      query: "produit", stalePriceDays: 90, products: [{ ...row, ...patch }], supplierSuggestions: [],
    })[0]!;
    expect(get({})).toMatchObject({ price_source: "reference", reference_quantity: 800 });
    expect(get({})).not.toHaveProperty("reference_price_validation_id");
    for (const patch of [{ catalogue_status: "draft" as const }, { reference_price_validation_id: null },
      { reference_quantity: 0 }, { unit_price_cents: 0 }]) {
      expect(get(patch)).not.toHaveProperty("reference_quantity");
    }
  });

  it("conserve un produit sans aucun prix comme résultat sélectionnable", () => {
    const suggestions = mergeCatalogueProductSuggestions({
      query: "rouge",
      stalePriceDays: 90,
      products: [product({ id: "red-no-price", designation: "Rouge" })],
      supplierSuggestions: [],
    });

    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      price_source: "none",
      supplier_price_id: null,
      supplier_id: null,
      adjusted_unit_price_cents: 0,
      alternatives: [],
    });
  });

  // TI-690. Failure mode: a draft reached by a deliberate search is returned without its status, so the
  // panel cannot label it and the operator links an unreviewed article unknowingly.
  it("porte l’état brouillon d’un article, et considère validé un article sans état", () => {
    const suggestions = mergeCatalogueProductSuggestions({
      query: "cheville",
      stalePriceDays: 90,
      products: [
        product({ id: "draft", designation: "Cheville M10", catalogue_status: "draft" }),
        product({ id: "legacy", designation: "Cheville M12" }),
      ],
      supplierSuggestions: [],
    });

    expect(
      Object.fromEntries(suggestions.map((entry) => [entry.product_id, entry.product_catalogue_status])),
    ).toEqual({ draft: "draft", legacy: "validated" });
  });
});
