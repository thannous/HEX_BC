import { describe, expect, it } from "vitest";

import { normalizeV3ItemWrite } from "@/lib/estimates/v3-persistence";

// PU imposé (revue 1) : une ligne qui quitte « Chiffrée » perd son PU imposé dans l'écriture (miroir du déclencheur
// derive_estimate_item_v3_columns), pour qu'aucun PU caché ne revienne quand elle est de nouveau chiffrée.
describe("normalizeV3ItemWrite and the imposed PU", () => {
  it.each(["included", "for_memory", "not_priced", "out_of_scope", "not_applicable"])(
    "drops the imposed PU of a line moved to %s", (status) => {
      expect(normalizeV3ItemWrite({ pricing_status: status }, "line")).toEqual({ pricing_status: status, imposed_pu_ht_cents: null });
    });

  it("keeps the imposed PU of a priced line, and a write that does not touch the status", () => {
    expect(normalizeV3ItemWrite({ pricing_status: "priced", imposed_pu_ht_cents: 5666 }, "line"))
      .toEqual({ pricing_status: "priced", imposed_pu_ht_cents: 5666 });
    expect(normalizeV3ItemWrite({ imposed_pu_ht_cents: 5666 }, "line")).toEqual({ imposed_pu_ht_cents: 5666 });
  });
});
