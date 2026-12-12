import { describe, expect, it } from "vitest";

import { selectedFoPriceOrigin } from "./fo-price-origin";
import {
  referenceQuantityWarning,
  selectedReferenceWarning,
  type SelectedReferencePrice,
} from "./reference-quantity";

const reference: SelectedReferencePrice = {
  product_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", unit: "m", unit_price_cents: 1250, reference_quantity: 800,
};
const line = {
  item_type: "line", quantity: 30, product_id: reference.product_id, unit_code: "ml", description: "Inox",
  unit_price_ht_cents: 1250, selected_supplier_price_id: null, pricing_status: "priced",
  fo_price_origin: selectedFoPriceOrigin({ price_source: "reference", product_id: reference.product_id }),
};

describe("prix validé pour une quantité supérieure à celle du poste", () => {
  it("affiche les deux quantités comparables sans toucher au prix ni à l’origine du prix", () => {
    const initial = structuredClone(line);
    expect(selectedReferenceWarning(line, 3, reference)).toBe("Prix à vérifier pour 30 ml. Référence validée pour 800 m.");
    expect(selectedReferenceWarning({ ...line, quantity: 799.5 }, 3, reference)).toContain("799,5 ml");
    expect(selectedReferenceWarning({ ...line, quantity: 800 }, 3, reference)).toBeNull();
    expect(selectedReferenceWarning({ ...line, quantity: 950 }, 3, reference)).toBeNull();
    expect(selectedReferenceWarning({ ...line, line_nature: "pose_only" }, 3, reference)).toContain("30 ml");
    expect(selectedReferenceWarning(line, 3, reference)).toContain("30 ml");
    expect(line).toEqual(initial);
  });

  it("prend l’unité de l’ancien moteur dans la description", () => {
    const legacy = { ...line, description: "m.l.", unit_code: null, fo_price_origin: null };
    expect(selectedReferenceWarning(legacy, 1, reference)).toContain("800 m");
    expect(selectedReferenceWarning(legacy, 3, reference)).toBeNull();
  });

  it.each([null, undefined, 0, -1, NaN, Infinity])("ignore un volume absent ou inutilisable (%s)", value => {
    expect(referenceQuantityWarning(value, "m", reference)).toBeNull();
    expect(referenceQuantityWarning(30, "m", { unit: "m", reference_quantity: value })).toBeNull();
  });

  it.each(["", "  ", null, "mm", "u", "m²", "barre"])("ne convertit pas une unité absente ou différente (%s)", unit => {
    expect(referenceQuantityWarning(30, unit, reference)).toBeNull();
    expect(referenceQuantityWarning(30, "m", { unit, reference_quantity: 800 })).toBeNull();
  });

  it("ne reporte pas le repère sur un autre prix, produit, fournisseur ou chiffrage manuel", () => {
    expect(selectedReferenceWarning(line, 3, null)).toBeNull();
    expect(selectedReferenceWarning(line, 3, { ...reference, unit_price_cents: 2000 })).toBeNull();
    for (const change of [
      { unit_price_ht_cents: 1251 }, { product_id: null }, { product_id: "autre" }, { selected_supplier_price_id: "fournisseur" },
      { fo_price_origin: null }, { fo_price_origin: { ...line.fo_price_origin, kind: "supplier" } },
      { fo_price_origin: { ...line.fo_price_origin, source_id: "bbbbaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } },
      { pricing_status: "not_priced" }, { item_type: "section" }, { line_nature: "pose_only", unit_price_ht_cents: 0 },
    ]) expect(selectedReferenceWarning({ ...line, ...change }, 3, reference)).toBeNull();
  });
});
