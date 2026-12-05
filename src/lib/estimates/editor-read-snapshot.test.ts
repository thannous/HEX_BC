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

  describe("a tiered engine 1 draft", () => {
    // Two lines of 500 cost reach the 1 000 threshold: the draft applies 1.1, whatever its fixed multiplier (1.5).
    const tiered = (stored: number) => {
      const data = discountedHistoricalRead();
      data.version = { ...data.version, margin_mode: "tiered", margin_multiplier: 1.5, discount_bp: 0, tax_rate_bp: 0 };
      const tier = (n: number, threshold_cents: number, multiplier: number) => ({ id: `0000000${n}-0000-4000-8000-000000000000`,
        tenant_id: data.version.tenant_id, created_at: data.version.updated_at, updated_at: data.version.updated_at,
        threshold_cents, multiplier, position: n });
      data.marginTiers = [tier(1, 0, 1.3), tier(2, 1000, 1.1)];
      data.items = data.items.map((item) => ({ ...item, unit_price_ht_cents: 500, tax_rate_bp: 0,
        pu_ht_cents: stored, line_total_ht_cents: stored, line_tax_cents: 0, line_total_ttc_cents: stored }));
      return prepareEstimateEditorRead(data, false);
    };

    it("opens lines stored at the applied tier without a corrective write", () => {
      const prepared = tiered(550);
      expect(prepared.normalizationUpdates).toEqual([]);
      expect(prepared.draft.items.map((item) => item.line_total_ht_cents)).toEqual([550, 550]);
    });

    it("corrects lines stored at another multiplier to the applied tier", () => {
      expect(tiered(750).normalizationUpdates.map(({ updates }) => updates.line_total_ht_cents)).toEqual([550, 550]);
    });
  });

  it("opens a subcontractor draft's lines, stored without tax, without a corrective write", () => {
    const data = discountedHistoricalRead();
    data.version = { ...data.version, contractor_role: "subcontractor", discount_bp: 0, tax_rate_bp: 2000 };
    data.items = data.items.map((item) => ({ ...item, tax_rate_bp: 2000,
      pu_ht_cents: 3, line_total_ht_cents: 3, line_tax_cents: 0, line_total_ttc_cents: 3 }));
    const prepared = prepareEstimateEditorRead(data, false);
    expect(prepared.normalizationUpdates).toEqual([]);
    expect(prepared.draft.items.map((item) => item.line_tax_cents)).toEqual([0, 0]);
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
