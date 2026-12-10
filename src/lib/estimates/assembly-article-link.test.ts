import { describe, expect, it } from "vitest";

import {
  countLinesWithoutReferencePrice,
  hasArticleReferencePrice,
  laborHoursForQuantity,
  readArticleLayingValues,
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

  it("also counts a free line at 0 € left « à choisir » by a size variant, until it is priced or linked", () => {
    const toChoose = { kind: "assembly_dimension_variant_line", article_to_choose: true };
    expect(countLinesWithoutReferencePrice([
      { product_id: null, unit_cost_ht_cents: 0, source_metadata: toChoose },
      { product_id: null, unit_cost_ht_cents: 1250, source_metadata: toChoose },
      { product_id: null, unit_cost_ht_cents: 0, source_metadata: {} },
      { product_id: null, unit_cost_ht_cents: 0, source_metadata: { article_to_choose: "true" } },
    ])).toBe(1);
  });

  it("reads the article's laying values as the catalogue returns them, an absent or unreadable one as not filled", () => {
    expect(readArticleLayingValues({
      labor_hours_per_unit: 0.0125,
      labor_role_id: "role-1",
      default_k_fo: "1.123456",
      default_k_mo: 1.15,
    })).toEqual({ labor_hours_per_unit: 0.0125, labor_role_id: "role-1", default_k_fo: 1.123456, default_k_mo: 1.15 });
    expect(readArticleLayingValues({ id: "product-1" })).toEqual({
      labor_hours_per_unit: null, labor_role_id: null, default_k_fo: null, default_k_mo: null,
    });
    expect(readArticleLayingValues({
      labor_hours_per_unit: -1, labor_role_id: "", default_k_fo: "abc", default_k_mo: Number.NaN,
    })).toEqual({ labor_hours_per_unit: null, labor_role_id: null, default_k_fo: null, default_k_mo: null });
    expect(readArticleLayingValues({ labor_hours_per_unit: 0 }).labor_hours_per_unit).toBe(0);
  });

  it("gives a line the hours of its quantity in thousandths of an hour, and says when they are rounded", () => {
    expect(laborHoursForQuantity(0.25, 4)).toEqual({ hours: 1, inexact: false });
    expect(laborHoursForQuantity(0.0125, 2)).toEqual({ hours: 0.025, inexact: false });
    // 0.0125 × 3 = 0.0375 h: an ouvrage line keeps 0.038 h, which a v3 estimate cannot divide back exactly.
    expect(laborHoursForQuantity(0.0125, 3)).toEqual({ hours: 0.038, inexact: true });
    expect(laborHoursForQuantity(0.1, 0.3)).toEqual({ hours: 0.03, inexact: false });
    expect(laborHoursForQuantity(1.5, 0)).toEqual({ hours: 0, inexact: true });
    expect(laborHoursForQuantity(0, 0)).toEqual({ hours: 0, inexact: false });
    // Beyond 2^53 units of 1e-7 h: still exact.
    expect(laborHoursForQuantity(9999.9999, 99999.999)).toEqual({ hours: 999999980, inexact: true });
    expect(laborHoursForQuantity(9999.9999, 10000)).toEqual({ hours: 99999999, inexact: false });
  });
});
