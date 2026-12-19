import { describe, expect, it } from "vitest";

import { mergeOneImportSummary } from "@/components/catalogue/MergeOneImportPreview";

const NOTHING = {
  created_products: 0, updated_products: 0, created_prices: 0, updated_prices: 0, created_kits: 0, updated_kits: 0,
  batch_id: "00000000-0000-4000-8000-000000000001",
};

describe("mergeOneImportSummary", () => {
  it("tells that a created ouvrage is a draft to validate before an estimate", () => {
    expect(mergeOneImportSummary({ ...NOTHING, created_kits: 1 })).toBe(
      "1 ouvrage créé, 0 modifié. L’import figure dans l’historique, d’où il peut être annulé. L’ouvrage créé est en brouillon : validez-le avant de le placer dans un devis.",
    );
    expect(mergeOneImportSummary({ ...NOTHING, created_kits: 3, updated_kits: 2 })).toBe(
      "3 ouvrages créés, 2 modifiés. L’import figure dans l’historique, d’où il peut être annulé. Les ouvrages créés sont en brouillon : validez-les avant de les placer dans un devis.",
    );
  });

  it("says nothing of drafts when the import only updates ouvrages", () => {
    expect(mergeOneImportSummary({ ...NOTHING, updated_kits: 2 })).toBe(
      "0 ouvrage créé, 2 modifiés. L’import figure dans l’historique, d’où il peut être annulé.",
    );
  });
});
