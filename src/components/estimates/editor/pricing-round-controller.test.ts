import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EstimateBatchPreview } from "@/lib/estimates/batch-contracts";
import type { EstimateItem } from "@/lib/estimates/editor-read-client";

import { createPricingRoundController, PRICING_ROUND_REFUSALS, type PricingRoundEditor } from "./pricing-round-controller";

const VERSION = "6b3f0c74-2e33-4d59-9f20-2c8e4c3a0001";
const SECTION = "6b3f0c74-2e33-4d59-9f20-2c8e4c3a0002";
const PRICED = "6b3f0c74-2e33-4d59-9f20-2c8e4c3a0003";
const MISSING = "6b3f0c74-2e33-4d59-9f20-2c8e4c3a0004";
const NOT_PRICED = "6b3f0c74-2e33-4d59-9f20-2c8e4c3a0005";
const OFFER = "6b3f0c74-2e33-4d59-9f20-2c8e4c3a0006";
const TOKEN = "2026-12-04T09:00:00.000000+00:00";

const line = (id: string, position: number, fields: Partial<EstimateItem>) => ({
  id, item_type: "line", parent_id: SECTION, position, title: `Ligne fictive ${position}`, quantity: 12, unit_code: "u", description: null,
  pricing_status: "priced", k_fo: 1.3, unit_price_ht_cents: 1_000, selected_supplier_price_id: null, was_not_priced: false, status_reason: null,
  ...fields,
}) as unknown as EstimateItem;
const offer = (price: number, extra: object = {}) => ({
  kind: "best_price" as const, supplier_price_id: OFFER, supplier_id: OFFER, supplier_name: "Négoce Alpha", supplier_reference: "ALP-50",
  adjusted_unit_price_cents: price, unit_price_cents: price, currency: "EUR", unit: "u", updated_at: "2026-11-12T08:00:00Z",
  is_stale: false, is_active: true, product_designation: "Vanne fictive", is_selected: false, catalogue_url: null, ...extra,
});
const preview = (lineId: string, after: number): EstimateBatchPreview => ({
  before_basis: "computed",
  lines: [{ item_id: lineId, before: { pu_ht_cents: null, line_total_ht_cents: null, cost_ht_cents: 0 },
    after: { pu_ht_cents: 13_520, line_total_ht_cents: 162_240, cost_ht_cents: 100_800 } }],
  total_ht_cents: { before: 439_140, after },
});

function setup() {
  const state = {
    items: [
      { id: SECTION, item_type: "section", parent_id: null, position: 1, title: "Lot fictif" } as unknown as EstimateItem,
      line(PRICED, 1, {}),
      line(MISSING, 2, { unit_price_ht_cents: null }),
      line(NOT_PRICED, 3, { pricing_status: "not_priced", was_not_priced: true, unit_price_ht_cents: null }),
    ],
    flags: { [MISSING]: ["missing_price"] } as Record<string, string[]>,
    writable: true, pending: false, token: TOKEN as string | null,
  };
  const itemOf = (id: string) => state.items.find((item) => item.id === id)!;
  const editor = {
    versionId: VERSION,
    read: () => ({ items: state.items, flags: state.flags, isV3: true, currency: "EUR", writable: state.writable, pending: state.pending, token: state.token }),
    previewItemPatch: vi.fn((id: string, patch: object) => ({ data: { ...itemOf(id), ...patch } })),
    patchItem: vi.fn(),
    retainOffer: vi.fn(() => true),
    showLine: vi.fn(() => true),
    lineUnit: () => "u",
    openPreselection: vi.fn(),
    simulate: vi.fn(async (_token: string, lineId: string) => preview(lineId, 601_380)),
    readOffers: vi.fn(async (lineId: string) => ({
      item_id: lineId, versionUpdatedAt: TOKEN, quantity: 12, unit: "u", best_supplier_price_id: OFFER, selected_supplier_price_id: null,
      alternatives: [offer(8_400)],
    })),
  } satisfies PricingRoundEditor;
  const controller = createPricingRoundController(editor as unknown as PricingRoundEditor);
  const view = () => controller.store.read()!;
  const written = () => editor.patchItem.mock.calls.length + editor.retainOffer.mock.calls.length;
  return { state, editor, controller, view, written, itemOf };
}

describe("the pricing round", () => {
  beforeEach(() => vi.clearAllMocks());

  it("offers the supplier preselection first, then the « Prix manquant » and « Non chiffrée » lines in the grid's order", () => {
    const { controller, view, editor } = setup();
    controller.next();
    expect(view()).toMatchObject({ step: "preselection", total: 2, lineId: null });
    controller.openPreselection();
    expect(editor.openPreselection).toHaveBeenCalledOnce();
    controller.next();
    expect(view()).toMatchObject({ step: "line", lineId: MISSING, position: 1, total: 2 });
    controller.next();
    expect(view()).toMatchObject({ step: "line", lineId: NOT_PRICED, position: 2 });
    expect(editor.showLine.mock.calls).toEqual([[MISSING], [NOT_PRICED]]);
    controller.next();
    expect(view()).toMatchObject({ step: "done", lineId: null });
  });

  it("writes nothing before « Appliquer », then writes exactly the write it simulated, once", async () => {
    const { controller, view, editor, written } = setup();
    expect(await controller.prepare(MISSING, { type: "k_fo", kFo: 1.15 })).toBeNull();
    const shown = view().proposal!;
    expect(shown).toMatchObject({ lineId: MISSING, token: TOKEN, change: "K FO 1,3 → 1,15",
      before: { cost: 0, line: null, total: 439_140 }, after: { cost: 100_800, line: 162_240, total: 601_380 } });
    // The engine simulated the write the editor sends for that patch: nothing else, and nothing written yet.
    expect(editor.simulate).toHaveBeenCalledExactlyOnceWith(TOKEN, MISSING, editor.previewItemPatch(MISSING, { k_fo: 1.15 }).data);
    expect(written()).toBe(0);

    expect(await controller.apply(shown.id)).toBeNull();
    expect(editor.patchItem).toHaveBeenCalledExactlyOnceWith(MISSING, { k_fo: 1.15 });
    expect(JSON.stringify(editor.previewItemPatch(MISSING, editor.patchItem.mock.calls[0][1]).data)).toBe(shown.data);
    expect(view()).toMatchObject({ proposal: null, notice: { tone: "applied" } });
    expect(await controller.apply(shown.id)).toBe(PRICING_ROUND_REFUSALS.stale);
    expect(written()).toBe(1);
  });

  it("refuses a proposal gone stale: another version, a change of the line, a change not saved", async () => {
    for (const change of [
      (state: ReturnType<typeof setup>["state"]) => { state.token = "2026-12-04T09:05:00.000000+00:00"; },
      (state: ReturnType<typeof setup>["state"], itemOf: (id: string) => EstimateItem) => { Object.assign(itemOf(MISSING), { quantity: 14 }); },
      // A K FO typed since: the write would be the same, the « before » shown would not.
      (state: ReturnType<typeof setup>["state"], itemOf: (id: string) => EstimateItem) => { Object.assign(itemOf(MISSING), { k_fo: 1.4 }); },
      (state: ReturnType<typeof setup>["state"]) => { state.pending = true; },
    ]) {
      const { controller, view, state, itemOf, written } = setup();
      await controller.prepare(MISSING, { type: "k_fo", kFo: 1.15 });
      change(state, itemOf);
      expect(await controller.apply(view().proposal!.id)).not.toBeNull();
      expect(written()).toBe(0);
      expect(view().proposal).toBeNull();
    }
  });

  it("reads the offer again at « Appliquer » and refuses one that changed or is no longer proposable", async () => {
    const changed = [offer(8_900), offer(8_400, { updated_at: "2026-12-03T08:00:00Z" }), offer(8_400, { valid_to: "2020-01-01" })];
    for (const alternative of changed) {
      const { controller, view, editor, written } = setup();
      expect(await controller.prepare(MISSING, { type: "offer", offerId: OFFER })).toBeNull();
      expect(view().proposal).toMatchObject({ offer: { supplier: "Négoce Alpha", reference: "ALP-50", stale: false } });
      editor.readOffers.mockResolvedValueOnce({ item_id: MISSING, versionUpdatedAt: TOKEN, quantity: 12, unit: "u",
        best_supplier_price_id: OFFER, selected_supplier_price_id: null, alternatives: [alternative] });
      expect(await controller.apply(view().proposal!.id)).toBe(PRICING_ROUND_REFUSALS.offerChanged);
      expect(written()).toBe(0);
    }
    const { controller, view, editor } = setup();
    await controller.prepare(MISSING, { type: "offer", offerId: OFFER });
    const { patch } = view().proposal!;
    expect(await controller.apply(view().proposal!.id)).toBeNull();
    // « Retenir cette offre » with its suggestion tracking, with the patch simulated (its FO origin included).
    expect(editor.retainOffer).toHaveBeenCalledExactlyOnceWith(MISSING, patch);
    expect(editor.patchItem).not.toHaveBeenCalled();
  });

  it("prepares nothing for a member who may not write, and nothing on an estimate that is not a draft any more", async () => {
    const { controller, view, state, editor, written } = setup();
    state.writable = false;
    controller.next();
    expect(view()).toMatchObject({ readOnly: true, canPreselect: false, step: "line", lineId: MISSING });
    expect(await controller.prepare(MISSING, { type: "k_fo", kFo: 1.15 })).toBe(PRICING_ROUND_REFUSALS.readOnly);
    expect(editor.simulate).not.toHaveBeenCalled();
    // An estimate issued after the simulation: « Appliquer » writes nothing.
    state.writable = true;
    await controller.prepare(MISSING, { type: "k_fo", kFo: 1.15 });
    state.writable = false;
    expect(await controller.apply(view().proposal!.id)).toBe(PRICING_ROUND_REFUSALS.readOnly);
    expect(written()).toBe(0);
  });

  it("applies one proposal at a time, and replaces none being applied", async () => {
    const { controller, view, editor, written } = setup();
    await controller.prepare(MISSING, { type: "offer", offerId: OFFER });
    let release!: () => void;
    editor.readOffers.mockImplementationOnce(async (lineId: string) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { item_id: lineId, versionUpdatedAt: TOKEN, quantity: 12, unit: "u", best_supplier_price_id: OFFER,
        selected_supplier_price_id: null, alternatives: [offer(8_400)] };
    });
    const id = view().proposal!.id;
    const applying = controller.apply(id);
    expect(await controller.apply(id)).toBe(PRICING_ROUND_REFUSALS.applying);
    expect(await controller.prepare(MISSING, { type: "k_fo", kFo: 1.15 })).toBe(PRICING_ROUND_REFUSALS.applying);
    release();
    expect(await applying).toBeNull();
    expect(written()).toBe(1);
  });

  it("shows only the latest simulation, and none the engine refused", async () => {
    const { controller, view, editor } = setup();
    let first!: (value: EstimateBatchPreview) => void;
    editor.simulate.mockImplementationOnce(() => new Promise((resolve) => { first = resolve; }));
    const older = controller.prepare(MISSING, { type: "k_fo", kFo: 1.15 });
    await vi.waitFor(() => expect(editor.simulate).toHaveBeenCalledOnce());
    await controller.prepare(MISSING, { type: "k_fo", kFo: 1.2 });
    first(preview(MISSING, 1));
    await older;
    expect(view().proposal).toMatchObject({ change: "K FO 1,3 → 1,2", after: { total: 601_380 } });

    editor.simulate.mockRejectedValueOnce(new Error("Le moteur refuse ce K FO."));
    expect(await controller.prepare(MISSING, { type: "k_fo", kFo: 1.25 })).toContain("Le moteur refuse ce K FO.");
    expect(view().proposal).toBeNull();
  });

  it("sends a status and its reason in one patch, and asks the reason a « Non chiffrée » line needs", async () => {
    const { controller, view, editor } = setup();
    expect(await controller.prepare(NOT_PRICED, { type: "status", status: "included", reason: null })).toContain("demande un motif");
    expect(editor.simulate).not.toHaveBeenCalled();
    await controller.prepare(NOT_PRICED, { type: "status", status: "included", reason: "included_elsewhere" });
    expect(view().proposal).toMatchObject({ lineId: NOT_PRICED, patch: { pricing_status: "included", status_reason: { code: "included_elsewhere", note: null } } });
    await controller.apply(view().proposal!.id);
    expect(editor.patchItem).toHaveBeenCalledExactlyOnceWith(NOT_PRICED,
      { pricing_status: "included", status_reason: { code: "included_elsewhere", note: null } });
  });

  it("prepares nothing on a line outside the round", async () => {
    const { controller, editor } = setup();
    expect(await controller.prepare(PRICED, { type: "k_fo", kFo: 1.15 })).toBe(PRICING_ROUND_REFUSALS.otherLine);
    expect(editor.simulate).not.toHaveBeenCalled();
  });
});
