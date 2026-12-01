import { describe, expect, it } from "vitest";

import { parseEstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import { prepareEstimateEditorRead } from "@/lib/estimates/editor-read-snapshot";
import { mergeReloadedEditorSettings } from "@/lib/estimates/editor-settings-state";
import { createEstimateEditorResponseFixture } from "@/test/fixtures/estimate-editor-response";

function read() {
  const fixture = createEstimateEditorResponseFixture();
  return parseEstimateEditorData(fixture, fixture.version.id);
}

function discountedHistoricalRead() {
  const data = read();
  data.version = { ...data.version, calc_engine_version: 1, discount_bp: 1667,
    margin_multiplier: 1, total_ht_cents: 5, total_tax_cents: 0, total_ttc_cents: 5 };
  const base = { ...data.items[0], quantity: 1, unit_price_ht_cents: 3, k_fo: 1, h_mo: 0, k_mo: 1 };
  data.items = [
    { ...base, title: "A", position: 1, tax_rate_bp: 2000, pu_ht_cents: 2,
      line_total_ht_cents: 2, line_tax_cents: 0, line_total_ttc_cents: 2 },
    { ...base, id: "55555555-5555-4555-8555-555555555555", title: "B", position: 2,
      tax_rate_bp: 0, pu_ht_cents: 3, line_total_ht_cents: 3, line_tax_cents: 0, line_total_ttc_cents: 3 },
  ];
  return data;
}

describe("preparing a confirmed editor read", () => {


  it("preserves the historical V1 normalization of stored derived amounts", () => {
    const data = discountedHistoricalRead();
    data.version.calc_engine_version = 1;
    const prepared = prepareEstimateEditorRead(data, false);
    expect(prepared.normalizationUpdates[0]).toMatchObject({ id: data.items[0].id,
      updates: { pu_ht_cents: 3, line_total_ht_cents: 3, line_tax_cents: 1, line_total_ttc_cents: 4 } });
  });

  it.each([1, 3] as const)("does not recalculate issued engine %s lines", (engine) => {
    const data = read();
    data.version.calc_engine_version = engine;
    data.version.status = "sent";
    const prepared = prepareEstimateEditorRead(data, true);
    expect(prepared.draft.items).toEqual(data.items);
    expect(prepared.normalizationUpdates).toEqual([]);
  });
});

describe("reconciling confirmed settings with a local draft", () => {
  it("keeps edited fields while accepting concurrent server changes elsewhere", () => {
    const confirmed = prepareEstimateEditorRead(read(), false).draft.settings;
    const local = { ...confirmed, title: "Titre saisi localement", discount_bp: 125 };
    const incoming = { ...confirmed, title: "Titre serveur", validite_jours: 60, discount_bp: 250 };
    const result = mergeReloadedEditorSettings(local, confirmed, incoming);
    expect(result).toMatchObject({ title: "Titre saisi localement", validite_jours: 60, discount_bp: 125 });
    expect(confirmed.validite_jours).toBe(30);
    expect(incoming.title).toBe("Titre serveur");
  });

  it("uses the new version settings when no local baseline belongs to it", () => {
    const incoming = prepareEstimateEditorRead(read(), false).draft.settings;
    expect(mergeReloadedEditorSettings({ ...incoming, title: "Ancien devis" }, null, incoming)).toBe(incoming);
  });

  it("does not treat default-equivalent settings as local changes", () => {
    const confirmed = prepareEstimateEditorRead(read(), false).draft.settings;
    const local = { ...confirmed, discount_steps: undefined };
    const incoming = { ...confirmed, discount_steps: [125] };
    expect(mergeReloadedEditorSettings(local, confirmed, incoming).discount_steps).toEqual([125]);
  });
});
