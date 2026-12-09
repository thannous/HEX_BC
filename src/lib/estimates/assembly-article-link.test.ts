import { describe, expect, it } from "vitest";

import {
  countLinesWithoutReferencePrice,
  hasArticleReferencePrice,
  toAssemblyLinkedArticle,
} from "@/lib/estimates/assembly-article-link";

describe("ouvrage lines linked to an article", () => {
  it("reads a reference price as the Produits page does: 0 without validation is missing, a validated 0 € is a price", () => {
    expect(hasArticleReferencePrice({ unit_price_cents: 1234, reference_price_validation_id: null })).toBe(true);
    expect(hasArticleReferencePrice({ unit_price_cents: 0, reference_price_validation_id: null })).toBe(false);
    expect(hasArticleReferencePrice({ unit_price_cents: 0, reference_price_validation_id: "validation-1" })).toBe(true);
  });

  it("keeps what the editor shows of the article", () => {
    expect(toAssemblyLinkedArticle({
      id: "product-1",
      reference: "  TUB-020 ",
      designation: "Tube fictif DN20",
      unit: "ml",
      unit_price_cents: 0,
      reference_price_validation_id: null,
      is_active: false,
    })).toEqual({
      id: "product-1",
      reference: "TUB-020",
      designation: "Tube fictif DN20",
      unit: "ml",
      unit_price_cents: 0,
      has_reference_price: false,
      is_active: false,
    });
  });

  it("counts the linked lines whose article has no reference price, not the free lines", () => {
    const priced = { id: "a", reference: null, designation: "A", unit: "u", unit_price_cents: 10, has_reference_price: true, is_active: true };
    const missing = { ...priced, id: "b", unit_price_cents: 0, has_reference_price: false };
    expect(countLinesWithoutReferencePrice([
      { linked_article: priced },
      { linked_article: missing },
      { linked_article: missing },
      { linked_article: null },
      {},
    ])).toBe(2);
  });
});
