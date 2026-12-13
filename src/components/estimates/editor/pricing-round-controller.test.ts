import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EstimateBatchPreview } from "@/lib/estimates/batch-contracts";
import type { EstimateItem } from "@/lib/estimates/editor-read-client";

import { PRICING_ROUND_ENGINE_REFUSALS } from "@/lib/assistant/pricing-round-contract";

import { pricingReceipt } from "./pricing-receipt";
import { createPricingRoundController, PRICING_ROUND_REFUSALS, PRICING_ROUND_SUPERSEDED, type PricingRoundEditor } from "./pricing-round-controller";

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
    writable: true, pending: false, token: TOKEN as string | null, isV3: true,
  };
  const itemOf = (id: string) => state.items.find((item) => item.id === id)!;
  const editor = {
    versionId: VERSION,
    read: () => ({ items: state.items, flags: state.flags, isV3: state.isV3, currency: "EUR", writable: state.writable, pending: state.pending, token: state.token }),
    previewItemPatch: vi.fn((id: string, patch: object) => ({ data: { ...itemOf(id), ...patch } })),
    patchItem: vi.fn(),
    retainOffer: vi.fn(() => true),
    showLine: vi.fn<(lineId: string, options: { focus: boolean }) => boolean>(() => true),
    showLinesToPrice: vi.fn<(options: { focus: boolean }) => void>(),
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

  it("refuses a wrong section and distinguishes identical titles in two lots, including ancestors", () => {
    const { state, controller, itemOf, editor } = setup();
    itemOf(MISSING).title = itemOf(NOT_PRICED).title = "Robinet";
    state.items.push({ ...state.items[0], id: "lot2", title: "Électricité" },
      { ...state.items[0], parent_id: "lot2", id: "group", title: "Étage" });
    itemOf(NOT_PRICED).parent_id = "group";
    expect(controller.findLine("Robinet", TOKEN, "simulate")).toMatch(/Plusieurs/);
    expect(controller.findLine("Robinet", TOKEN, "simulate", undefined, "electricite")).toMatchObject({ id: NOT_PRICED });
    expect(controller.findLine("Robinet", TOKEN, "menu", MISSING, "Étage")).toMatch(/Aucune/);
    expect(controller.findLine("Robinet", TOKEN, "menu", undefined, "Chauffage")).toMatch(/ce lot/);
    expect(editor.showLine).not.toHaveBeenCalled();
    expect(controller.blocksNavigation()).toBe(false);
    state.pending = true;
    expect(controller.blocksNavigation()).toBe(true);
  });

  it("targets a unique line, reads once, reports engine totals, and refuses a changed winner", async () => {
    const { editor, controller, view, written, itemOf } = setup();
    itemOf(MISSING).title = "Vanne sphère DN 50";
    expect(controller.findLine("vannes sphere DN50", TOKEN, "simulate")).toEqual({
      id: MISSING, title: "Vanne sphère DN 50", revision: TOKEN,
    });
    expect(controller.findLine("DN 5", TOKEN, "simulate")).toMatch(/Aucune ligne/);
    expect(controller.findLine(null, TOKEN, "simulate")).toMatch(/Plusieurs lignes/);
    expect(controller.findLine("Vanne", "2026-12-04T09:00:00.000001Z", "simulate")).toBe(PRICING_ROUND_REFUSALS.changed);
    expect(await controller.prepare(MISSING, { type: "cheapest" })).toBeNull();
    expect(editor.readOffers).toHaveBeenCalledOnce();
    expect(written()).toBe(0);
    const shown = view().proposal!;
    expect(controller.findLine("Vanne", TOKEN, "simulate")).toMatch(/Terminez/);
    const receipt = pricingReceipt(shown, true);
    expect(receipt).toMatchObject({ enregistre: false, etat: "confirmation_attendue", ligne: MISSING, revision: TOKEN,
      apres: { revient_ligne_ht: expect.stringMatching(/^1.008,00/), vente_ligne_ht: expect.stringMatching(/^1.622,40/),
        total_devis_ht: expect.stringMatching(/^6.013,80/) } });
    expect(pricingReceipt(shown, false)).toMatchObject({ carte_visible: false, etat: "simulation_non_visible" });
    editor.readOffers.mockResolvedValueOnce({ item_id: MISSING, versionUpdatedAt: TOKEN, quantity: 12, unit: "u",
      best_supplier_price_id: NOT_PRICED, selected_supplier_price_id: null,
      alternatives: [offer(8_400), offer(8_399, { supplier_price_id: NOT_PRICED })] });
    expect(await controller.apply(shown.id)).toBe(PRICING_ROUND_REFUSALS.offerChanged);
    expect(written()).toBe(0);
  });

  it("drops a simulation on abort or revocation before a card can be shown", async () => {
    for (const abort of [true, false]) {
      const { editor, controller, view, written, state } = setup();
      const request = new AbortController();
      editor.simulate.mockImplementationOnce(async () => {
        if (abort) request.abort();
        else state.writable = false;
        return preview(MISSING, 601_380);
      });
      expect(await controller.prepare(MISSING, { type: "cheapest" }, request.signal)).not.toBeNull();
      expect(view().proposal).toBeNull();
      expect(written()).toBe(0);
    }
  });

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
    expect(editor.showLine.mock.calls).toEqual([[MISSING, { focus: true }], [NOT_PRICED, { focus: true }]]);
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
    expect(view()).toMatchObject({ readOnly: true, step: "line", lineId: MISSING });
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

  // PR 973, Codex review: the chip during « Appliquer » would hide the card while the old proposal still writes.
  it("refuses a new round while a proposal is being applied, and hides no preparation a new round replaced", async () => {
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
    controller.start();
    expect(view()).toMatchObject({ step: "line", lineId: MISSING, busy: "applying", proposal: { id },
      notice: { tone: "refusal", text: PRICING_ROUND_REFUSALS.applying } });
    release();
    expect(await applying).toBeNull();
    expect(written()).toBe(1);

    let simulated!: (value: EstimateBatchPreview) => void;
    editor.simulate.mockImplementationOnce(() => new Promise((resolve) => { simulated = resolve; }));
    const replaced = controller.prepare(NOT_PRICED, { type: "k_fo", kFo: 1.15 });
    await vi.waitFor(() => expect(editor.simulate).toHaveBeenCalledTimes(3));
    controller.start();
    simulated(preview(NOT_PRICED, 1));
    expect(await replaced).toBe(PRICING_ROUND_SUPERSEDED);
    expect(view()).toMatchObject({ step: "preselection", proposal: null, busy: null });
  });

  // PR 973, Codex review 2: « Ligne suivante » past the last line, then the answer of a question asked before it.
  it("refuses a late answer on the last line once the round finished, and restarts on a new question", async () => {
    const { controller, view, editor } = setup();
    controller.start();
    controller.next();
    controller.next();
    expect(view().lineId).toBe(NOT_PRICED);
    controller.next();
    expect(view().step).toBe("done");
    expect(await controller.prepare(NOT_PRICED, { type: "k_fo", kFo: 1.15 })).toBe(PRICING_ROUND_REFUSALS.lineLeft);
    expect(view()).toMatchObject({ step: "done", proposal: null });
    expect(editor.simulate).not.toHaveBeenCalled();
    controller.asked();
    expect(await controller.prepare(NOT_PRICED, { type: "k_fo", kFo: 1.15 })).toBeNull();
    expect(view()).toMatchObject({ step: "line", lineId: NOT_PRICED, proposal: { lineId: NOT_PRICED } });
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

  // Review 1, findings 1 and 15: engines 1 and 2 have no pricing status, so the write would not carry it.
  it("prepares no status on engines 1 and 2, and no proposal whose write would leave out a field of its change", async () => {
    const { controller, state, editor, itemOf } = setup();
    state.isV3 = false;
    expect(await controller.prepare(MISSING, { type: "status", status: "included", reason: null })).toBe(PRICING_ROUND_ENGINE_REFUSALS.status);
    expect(editor.simulate).not.toHaveBeenCalled();
    state.isV3 = true;
    // A write that does not carry the status (a payload without it) is refused before anything is shown.
    editor.previewItemPatch.mockImplementation((id: string, patch: object) => {
      const data: Record<string, unknown> = { ...itemOf(id), ...patch };
      delete data.pricing_status;
      return { data: data as unknown as EstimateItem };
    });
    expect(await controller.prepare(NOT_PRICED, { type: "status", status: "included", reason: "included_elsewhere" }))
      .toBe(PRICING_ROUND_REFUSALS.notWritten);
    expect(editor.simulate).not.toHaveBeenCalled();
  });

  // Review 1, finding 3: the true reason, the grid changing a v1 K FO.
  it("keeps the K FO to engine 3 and says the grid changes it elsewhere", async () => {
    const { controller, state } = setup();
    state.isV3 = false;
    expect(await controller.prepare(MISSING, { type: "k_fo", kFo: 1.2 })).toBe(PRICING_ROUND_ENGINE_REFUSALS.kFo);
  });

  // Review 1, finding 2: an older v3 line keeps a provision; the grid shows the effective K FO, and so does the card.
  it("compares and shows the effective K FO of an older v3 line", async () => {
    const { controller, view, itemOf } = setup();
    Object.assign(itemOf(MISSING), { k_fo: 1, fo_provision: 1.15 });
    expect(await controller.prepare(MISSING, { type: "k_fo", kFo: 1.15 })).toBe(PRICING_ROUND_REFUSALS.sameKFo);
    Object.assign(itemOf(MISSING), { k_fo: 1.2, fo_provision: 1.15 });
    expect(await controller.prepare(MISSING, { type: "k_fo", kFo: 1.2 })).toBeNull();
    expect(view().proposal).toMatchObject({ change: "K FO 1,38 → 1,2" });
  });

  // Review 1, finding 5: a move asked by an answer shows the line without taking the keyboard from the chatbox.
  it("shows a line without moving the focus when an answer moves the round, and with it on the member's click", async () => {
    const { controller, editor, state } = setup();
    await controller.run({ type: "next" });
    expect(editor.showLinesToPrice).toHaveBeenLastCalledWith({ focus: false });
    await controller.run({ type: "next" });
    expect(editor.showLine).toHaveBeenLastCalledWith(MISSING, { focus: false });
    controller.next();
    expect(editor.showLine).toHaveBeenLastCalledWith(NOT_PRICED, { focus: true });
    await controller.run({ type: "prepare", lineId: NOT_PRICED, change: { type: "status", status: "included", reason: "included_elsewhere" } });
    expect(editor.showLine).toHaveBeenLastCalledWith(NOT_PRICED, { focus: true });
    // A request that prepares nothing moves nothing: refused before the round shows its line.
    const moves = editor.showLine.mock.calls.length;
    state.pending = true;
    expect(await controller.run({ type: "prepare", lineId: MISSING, change: { type: "k_fo", kFo: 1.2 } })).toBe(PRICING_ROUND_REFUSALS.pending);
    expect(editor.showLine.mock.calls.length).toBe(moves);
  });

  // Review 1, decision 1 (finding 17): the round filters the grid on « Lignes à chiffrer » as the chip does.
  it("filters the grid on the lines to price when it starts, with the focus only on the member's click", () => {
    const { controller, editor } = setup();
    controller.start();
    expect(editor.showLinesToPrice).toHaveBeenCalledExactlyOnceWith({ focus: true });
  });

  // Review 1, findings 6 and 16: a request of an answer on the line the round left after the question is refused.
  it("prepares nothing on the line an answer's move left, and keeps the member's own choice of another line", async () => {
    const { controller, view, editor } = setup();
    controller.next();
    controller.next();
    expect(view().lineId).toBe(MISSING);
    await controller.run({ type: "next" });
    expect(view().lineId).toBe(NOT_PRICED);
    expect(await controller.run({ type: "prepare", lineId: MISSING, change: { type: "k_fo", kFo: 1.2 } })).toBe(PRICING_ROUND_REFUSALS.lineLeft);
    expect(view().lineId).toBe(NOT_PRICED);
    expect(editor.simulate).not.toHaveBeenCalled();
    // The refusal answered that request; the member's next question on that line is prepared.
    expect(await controller.run({ type: "prepare", lineId: MISSING, change: { type: "k_fo", kFo: 1.2 } })).toBeNull();
    expect(view()).toMatchObject({ lineId: MISSING, proposal: { change: "K FO 1,3 → 1,2" } });
  });

  // Review 1, finding 20: a line to price asked outside the queue takes its place in the grid's order.
  it("puts a line to price asked outside the round at its place in the grid, and goes on from there", async () => {
    const { controller, view, state } = setup();
    controller.next();
    controller.next();
    state.flags[PRICED] = ["missing_price"];
    expect(await controller.prepare(PRICED, { type: "k_fo", kFo: 1.2 })).toBeNull();
    expect(view()).toMatchObject({ lineId: PRICED, position: 1, total: 3 });
    controller.next();
    expect(view()).toMatchObject({ step: "line", lineId: MISSING, position: 2, total: 3 });
  });

  // Review 1, finding 7: a preparation another request replaced says so, and shows nothing.
  it("says a preparation another request replaced, rather than a proposal shown", async () => {
    const { controller, view, editor } = setup();
    let release!: (value: EstimateBatchPreview) => void;
    editor.simulate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const replaced = controller.prepare(MISSING, { type: "k_fo", kFo: 1.15 });
    await vi.waitFor(() => expect(editor.simulate).toHaveBeenCalledOnce());
    controller.next();
    release(preview(MISSING, 1));
    expect(await replaced).toBe(PRICING_ROUND_SUPERSEDED);
    expect(view().proposal).toBeNull();
  });

  // Review 1, finding 19 (M1): a line priced between the preselection and « Ligne suivante » leaves the round.
  it("skips a line priced since the round started", () => {
    const { controller, view, state } = setup();
    controller.next();
    expect(view().step).toBe("preselection");
    delete state.flags[MISSING];
    controller.next();
    expect(view()).toMatchObject({ step: "line", lineId: NOT_PRICED });
  });

  // Review 1, finding 19 (M3): the version may change while the offer is read again at « Appliquer ».
  it("refuses « Appliquer » when the version changed while the offer was read again", async () => {
    const { controller, view, editor, state, written } = setup();
    await controller.prepare(MISSING, { type: "offer", offerId: OFFER });
    editor.readOffers.mockImplementationOnce(async (lineId: string) => {
      state.token = "2026-12-04T09:05:00.000000+00:00";
      return { item_id: lineId, versionUpdatedAt: TOKEN, quantity: 12, unit: "u", best_supplier_price_id: OFFER,
        selected_supplier_price_id: null, alternatives: [offer(8_400)] };
    });
    expect(await controller.apply(view().proposal!.id)).toBe(PRICING_ROUND_REFUSALS.changed);
    expect(written()).toBe(0);
  });

  // Review 1, finding 19 (M7): a keystroke on the line during the simulation leaves the proposal unshown.
  it("shows no proposal when the line changed during its simulation", async () => {
    const { controller, view, editor, itemOf } = setup();
    editor.simulate.mockImplementationOnce(async (_token: string, lineId: string) => {
      Object.assign(itemOf(lineId), { quantity: 15 });
      return preview(lineId, 601_380);
    });
    expect(await controller.prepare(MISSING, { type: "k_fo", kFo: 1.15 })).toBe(PRICING_ROUND_REFUSALS.changed);
    expect(view().proposal).toBeNull();
  });

  // Test plan, cases 12 and 13 (point 15): another tab saved since the simulation; only the server sees it. The click
  // simulates again with the version token and the page's lock before the line changes.
  it("checks the server again at « Appliquer » and refuses a version another tab saved, or amounts that moved", async () => {
    for (const server of [
      () => Promise.reject(new Error("Le devis a changé. Rechargez avant de réessayer.")),
      async () => preview(MISSING, 601_400),
    ]) {
      const { controller, view, editor, written } = setup();
      await controller.prepare(MISSING, { type: "k_fo", kFo: 1.15 });
      const shown = view().proposal!;
      editor.simulate.mockImplementationOnce(server);
      expect(await controller.apply(shown.id)).toBe(PRICING_ROUND_REFUSALS.changed);
      expect(editor.simulate).toHaveBeenLastCalledWith(TOKEN, MISSING, JSON.parse(shown.data));
      expect(written()).toBe(0);
      expect(view()).toMatchObject({ proposal: null, notice: { tone: "refusal", text: PRICING_ROUND_REFUSALS.changed } });
    }
  });
});
