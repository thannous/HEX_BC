import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useEstimateEditorLineNormalization } from "@/hooks/useEstimateEditorLineNormalization";
import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import type { EditorEstimateItem } from "@/lib/estimates/editor-items";
import { parseEstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import { prepareEstimateEditorRead } from "@/lib/estimates/editor-read-snapshot";
import { computeEstimateV3Breakdown } from "@/lib/estimates/engine-v3";
import { buildEstimateV3ItemUpdatePayload } from "@/lib/estimates/v3-editor";
import { buildEstimateV3Input } from "@/lib/estimates/v3-persistence";
import { createEstimateEditorResponseFixture } from "@/test/fixtures/estimate-editor-response";

// PU imposé, revue 2 : une ligne qui quitte « Chiffrée » perd son PU imposé en base (derive_estimate_item_v3_columns).
// L'éditeur suit la même règle : après un passage par « Inclus » puis un retour, annulé ou à la main, le PU et le
// total affichés sont ceux que la base garde. Le parcours rejoue ce que fait patchItem (ligne normalisée, charge v3
// mise en file, enregistrement accepté) ; la base applique sa règle à chaque enregistrement. Valeurs fictives :
// Q 12,5 ml, PR 57,08 € × K FO 1,25 × c_FO 1,30 = PU calculé 92,76 € ; PU imposé 85,00 €.

const SOLD = { quantity: 12.5, unit_code: "ml", unit_price_ht_cents: 5708, k_fo: 1.25, k_fo_manual: true, fo_provision: 1,
  h_mo: 0, h_mo_per_unit: 0, h_mo_majoration: 1, k_mo: 1, labor_role_id: null, tax_rate_bp: 2000, pricing_status: "priced",
  imposed_pu_ht_cents: 8500, pu_ht_cents: 8500 };

/** PU and total of a line as the v3 engine shows them (the grid's PU cell and line total). */
function shown(line: Partial<EditorEstimateItem>) {
  const breakdown = computeEstimateV3Breakdown(buildEstimateV3Input({
    version: { sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.2, discount_amount_cents: null, discount_bp: 0,
      rounding_mode: "none", rounding_step_cents: 1, contractor_role: "principal", tax_rate_bp: 2000 },
    lines: [line as never], laborRatesById: new Map(), laborSplitEnabled: false,
  }));
  return { pu: breakdown.lines[0].pu_ht_cents, total: breakdown.lines[0].gross_ht_cents };
}

function editor() {
  const fixture = createEstimateEditorResponseFixture();
  const response = { ...fixture, version: { ...fixture.version, calc_engine_version: 3 },
    items: fixture.items.map((item) => item.item_type === "line" ? { ...item, ...SOLD } : item) };
  const read = prepareEstimateEditorRead(parseEstimateEditorData(response, response.version.id), false);
  const document = new EstimateEditorDocument({ actorId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    tenantId: read.confirmed.version.tenant_id, versionId: read.confirmed.version.id });
  document.acceptRead(read);
  const id = read.confirmed.items.find((item) => item.item_type === "line")!.id;
  const { result } = renderHook(() => useEstimateEditorLineNormalization({
    laborRateById: new Map(), laborRateAtelierById: new Map(), laborRateChantierById: new Map(), isLaborSplitEnabled: false,
    isV3: true, calcEngineVersion: 1, settings: null, editorDocument: document,
    getItemsSnapshot: () => document.getSnapshot().items as EditorEstimateItem[], foProvisionBySupplyTypeId: new Map(),
  }));
  // The database row, which applies its own rule on every save.
  let stored = { ...document.getSnapshot().confirmedItems.find((item) => item.id === id)! } as Record<string, unknown>;
  const line = () => document.getSnapshot().items.find((item) => item.id === id)! as EditorEstimateItem;
  /** patchItem: the normalized line is shown, its v3 write is queued, saved, and the database applies its rule. */
  const write = (item: EditorEstimateItem, payload = buildEstimateV3ItemUpdatePayload(item)) => {
    document.setDraftItems((items) => items.map((candidate) => candidate.id === id ? item : candidate));
    document.enqueueItem(id, payload);
    const capture = document.captureSave();
    for (const entry of capture.entries) stored = { ...stored, ...entry.updates };
    if (stored.pricing_status !== "priced") stored = { ...stored, imposed_pu_ht_cents: null };
    document.acceptSave(capture);
  };
  const patch = (changes: Partial<EditorEstimateItem>) => write(result.current.normalizePatchedItem({ ...line(), ...changes }));
  return { line, stored: () => stored, patch, write, normalize: result.current.normalizePatchedItem };
}

describe("an imposed PU when its line leaves « Chiffrée » and comes back", () => {
  it("shows the computed PU once the line is priced again by hand, as the database does", () => {
    const { line, stored, patch } = editor();
    expect(shown(line())).toEqual({ pu: 8500, total: 106250 });
    patch({ pricing_status: "included" });
    expect(line().imposed_pu_ht_cents ?? null).toBeNull();
    patch({ pricing_status: "priced" });
    expect(shown(stored())).toEqual({ pu: 9276, total: 115950 });
    expect(shown(line())).toEqual(shown(stored()));
  });

  it("shows what the database holds after an undo of the status change", () => {
    const { line, stored, patch, write, normalize } = editor();
    const before = line();
    patch({ pricing_status: "included" });
    // Undo (patchItem's history command): the line before the change, normalized, and its whole v3 write.
    write(normalize(before));
    expect(shown(line())).toEqual(shown(stored()));
    expect(shown(line())).toEqual({ pu: 8500, total: 106250 });
  });

  it("resends the imposed PU an undo restores after a write that carried the status only", () => {
    const { line, stored, write, normalize } = editor();
    const before = line();
    // The status alone leaves « Chiffrée »: the line expected in the database has dropped its PU, as the base has.
    write(normalize({ ...before, pricing_status: "included" }), { pricing_status: "included" } as never);
    expect(stored().imposed_pu_ht_cents).toBeNull();
    write(normalize(before));
    expect(stored().imposed_pu_ht_cents).toBe(8500);
    expect(shown(line())).toEqual(shown(stored()));
  });
});
