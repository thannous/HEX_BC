/**
 * Lot 3.2, entrée 1 (D-b) : conversion ligne ↔ section d'une v3 en un seul lot de l'écrivain v3. Le parcours IO12
 * prouve l'écriture en base ; ici, les règles transposées de la v1 que le lot doit tenir avant tout envoi.
 */
import { describe, expect, it } from "vitest";

import type { EstimateItem } from "@/lib/estimates/editor-items";
import { planEstimateV3ItemConversion, buildEstimateV3ItemInsertPayload } from "@/lib/estimates/v3-editor";

const VERSION_ID = "11111111-1111-4111-8111-111111111111";

function item(id: string, overrides: Partial<EstimateItem>): EstimateItem {
  return { id, version_id: VERSION_ID, parent_id: null, position: 1, title: id, aid: null, ...overrides } as EstimateItem;
}

const lot = item("lot", { item_type: "section", position: 1, title: "Lot 1", aid: "LOT.CH.01" });
const tube = item("tube", {
  item_type: "line", parent_id: "lot", position: 1, title: "Tube cuivre", aid: "LOT.CH.02", quantity: 12,
  unit_price_ht_cents: 1250, unit_code: "ml", pricing_status: "priced", h_mo_per_unit: 0.25,
  source_provider: "dpgf", source_file_name: "DPGF lot 1.xlsx", source_page: null,
  source_metadata: { import_id: "22222222-2222-4222-8222-222222222222" },
});
const titleLine = item("title-line", { item_type: "line", parent_id: "lot", position: 2, title: "CHAUFFAGE", quantity: 1 });
const empty = item("empty", { item_type: "section", parent_id: "lot", position: 3, title: "Sous-lot vide", aid: "LOT.CH.03" });
const items = [lot, tube, titleLine, empty];

describe("planEstimateV3ItemConversion", () => {
  it("refuses by name what the v1 conversion refuses, before anything is sent", () => {
    expect(planEstimateV3ItemConversion(VERSION_ID, items, ["lot"], "line"))
      .toEqual({ ok: false, message: "La section contient des lignes ou des sous-sections." });
    expect(planEstimateV3ItemConversion(VERSION_ID, [...items, item("root-empty", { item_type: "section", position: 2 })],
      ["root-empty"], "line"))
      .toEqual({ ok: false, message: "Une ligne doit être ajoutée sous une section." });
    expect(planEstimateV3ItemConversion(VERSION_ID, items, ["tube", "empty"], "section"))
      .toEqual({ ok: false, message: "L’élément est déjà une section." });
    expect(planEstimateV3ItemConversion(VERSION_ID, items, ["tube"], "line"))
      .toEqual({ ok: false, message: "L’élément est déjà une ligne." });
    expect(planEstimateV3ItemConversion(VERSION_ID, [...items, item("tmp:new", { item_type: "line", position: 4 })],
      ["tmp:new"], "section"))
      .toEqual({ ok: false, message: "L’élément est en cours d’enregistrement : réessayez dans un instant." });
    expect(planEstimateV3ItemConversion(VERSION_ID, items, ["missing"], "section"))
      .toEqual({ ok: false, message: "Élément introuvable." });
    expect(planEstimateV3ItemConversion(VERSION_ID, items, [], "section"))
      .toEqual({ ok: false, message: "Aucun élément à convertir." });
  });
});

it("recreating a legacy line retains its effective supply coefficient once", () => {
  const legacy = item("legacy", { item_type: "line", k_fo: 1, fo_provision: 1.03, k_fo_manual: null });
  expect(buildEstimateV3ItemInsertPayload(VERSION_ID, legacy)).toMatchObject({ k_fo: 1.03, k_fo_manual: true });
});
