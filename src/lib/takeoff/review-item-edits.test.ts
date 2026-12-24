import { describe, expect, it } from "vitest";

import { afterReviewSave, editReviewItem, reviewPatch, sourcePageSaved, validateReviewItem, VALIDATION_AFTER_INCLUSION_HELD,
  type ReviewItem } from "@/lib/takeoff/review-item-edits";
import { PROPOSED_EXTENT } from "@/lib/takeoff/vectors/alternatives";

const signed = { id: "weld", designation: "Soudure", unit: "u", quantity: 2, source_page: 1,
  is_verified: true, verified_by: "A", verified_at: "signed-at", is_excluded: false, exclusion_reason: null,
  evidence: "Fiche atelier", _dirty: false, _saving: false, _error: null } as ReviewItem;

describe("decisions while an earlier patch is in flight", () => {
  it("keeps B's explicit withdrawal when a quantity is changed and restored during its save", () => {
    const sent = editReviewItem(signed, { is_verified: false });
    const changed = editReviewItem({ ...sent, _saving: true }, { quantity: 3 });
    const restored = editReviewItem(changed, { quantity: 2 });
    expect(restored.is_verified).toBe(false);
    const result = afterReviewSave({ ...signed, is_verified: false, verified_by: null, verified_at: null }, sent, restored);
    expect(result.is_verified).toBe(false);
    expect(reviewPatch(result)).toEqual({});
  });

  it("keeps a second explicit V for the changed quantity after an earlier V was sent", () => {
    const unsigned = { ...signed, is_verified: false, verified_by: null, verified_at: null };
    const sent = editReviewItem(unsigned, { is_verified: true });
    const changed = editReviewItem({ ...sent, _saving: true }, { quantity: 3 });
    const rechecked = editReviewItem(changed, { is_verified: true });
    const result = afterReviewSave(signed, sent, rechecked);
    expect(reviewPatch(result)).toEqual({ quantity: 3, is_verified: true });
  });

  it("keeps an in-flight edit but never signs an exclusion B had not seen", () => {
    const sent = { ...signed, is_verified: false, verified_at: null, verified_by: null };
    const corrected = editReviewItem(sent, { quantity: 3 });
    const verified = editReviewItem(corrected, { is_verified: true });
    const saved = { ...sent, is_excluded: true, exclusion_reason: "Autre zone" };
    const result = afterReviewSave(saved, sent, verified);
    expect(result.is_verified).toBe(false);
    expect(reviewPatch(result)).toEqual({ quantity: 3 });
  });

  it("requires a fresh decision when the previous save discovers a new failed rule", () => {
    const sent = { ...signed, is_verified: false, verified_at: null, verified_by: null };
    const checked = editReviewItem(sent, { is_verified: true });
    const result = afterReviewSave({ ...sent, rule_results: [{ rule: "dn_network", status: "fail",
      code: "DN_NETWORK_DN_MISSING", reason: "DN manquant", acceptable: true, version: 1 }] }, sent, checked);
    expect(result.is_verified).toBe(false);
    expect(reviewPatch(result)).toEqual({});
  });
});

describe("a saved change of a line's source page (TI-682 lot D: the pages already in the estimate are read again)", () => {
  it("is one when the save stores the corrected page", () => {
    const sent = editReviewItem(signed, { source_page: 2 });
    expect(sourcePageSaved({ ...signed, source_page: 2 }, sent)).toBe(true);
  });

  it("is one when the save clears the page", () => {
    const sent = editReviewItem(signed, { source_page: null });
    expect(sourcePageSaved({ ...signed, source_page: null }, sent)).toBe(true);
  });

  it("is none for a save of another field, a page edited back before the save, or a line not sent", () => {
    expect(sourcePageSaved({ ...signed, quantity: 3 }, editReviewItem(signed, { quantity: 3 }))).toBe(false);
    const restored = editReviewItem(editReviewItem(signed, { source_page: 2 }), { source_page: 1 });
    expect(sourcePageSaved(signed, restored)).toBe(false);
    expect(sourcePageSaved({ ...signed, source_page: 2 }, undefined)).toBe(false);
  });
});

// Written before the fix: « Valider cet item » on an excluded line signed it and left it excluded; « Réintégrer » then
// withdrew the signature with the inclusion (a content edit), so the line came back included and never validated. One
// request cannot carry both on a line the rules read (the inclusion leaves its rules stale and V is refused).
describe("a line validated while it is excluded", () => {
  const excluded = { ...signed, is_verified: false, verified_by: null, verified_at: null, is_excluded: true,
    exclusion_reason: "Comptage à vérifier sur le plan.", rule_results: [], rules_stale: false } as ReviewItem;
  const included = { ...excluded, is_excluded: false, exclusion_reason: null };

  it("is included by the validation, which is shown at once", () => {
    expect(validateReviewItem(excluded)).toMatchObject({ is_excluded: false, exclusion_reason: null, is_verified: true, _dirty: true });
  });

  it("sends the inclusion alone, then the validation once the inclusion is saved", () => {
    const validated = validateReviewItem(excluded);
    expect(reviewPatch(validated)).toEqual({ is_excluded: false, exclusion_reason: null });
    const result = afterReviewSave(included, validated, { ...validated, _saving: true });
    expect(result).toMatchObject({ is_excluded: false, is_verified: true, _dirty: true, _saving: false });
    expect(reviewPatch(result)).toEqual({ is_verified: true });
    const signedNow = { ...included, is_verified: true, verified_by: "A", verified_at: "signed-at" };
    expect(afterReviewSave(signedNow, result, { ...result, _saving: true })).toMatchObject({ is_verified: true, _dirty: false });
  });

  const dnMissing = { rule: "dn_network", status: "fail", code: "DN_NETWORK_DN_MISSING", reason: "DN manquant",
    acceptable: true, version: 1 };
  const overlap = { rule: "zone_overlap", status: "fail", code: "ZONE_OVERLAP_DUPLICATE", reason: "Zone déjà comptée",
    acceptable: true, version: 1, details: { partners: ["other"], partner_count: 1 } };
  const area = (key: string, status = "pass") => ({ rule: "area_printed", status, code: "AREA_PRINTED", reason: "Surface",
    acceptable: true, version: 4, details: { quantity_context_key: key } });

  it("is validated under its plain name when a card proposes it: the server writes the same one with the inclusion", () => {
    const validated = validateReviewItem({ ...excluded, designation: `EU PVC Ø 100 · ${PROPOSED_EXTENT}` });
    expect(reviewPatch(validated)).toEqual({ designation: "EU PVC Ø 100", is_excluded: false, exclusion_reason: null });
    const result = afterReviewSave({ ...included, designation: "EU PVC Ø 100" }, validated, { ...validated, _saving: true });
    expect([result._error, reviewPatch(result)]).toEqual([null, { is_verified: true }]);
  });

  it("stays to validate, and says so, when the saved inclusion leaves its rules stale or shows a failure the member had not seen", () => {
    const validated = validateReviewItem(excluded);
    for (const saved of [{ ...included, rules_stale: true }, { ...included, rule_results: [dnMissing] },
      { ...included, rule_results: [overlap] }]) {
      const result = afterReviewSave(saved as ReviewItem, validated, { ...validated, _saving: true });
      expect(result).toMatchObject({ is_excluded: false, is_verified: false, _dirty: false, _error: VALIDATION_AFTER_INCLUSION_HELD });
      expect(reviewPatch(result)).toEqual({});
      // The next « Valider cet item » clears the notice and sends the validation alone.
      expect(validateReviewItem(result)).toMatchObject({ is_verified: true, _dirty: true, _error: null });
    }
  });

  // An included surface reads another quantity context than an excluded one (areaQuantityGroupKey): the key of
  // area_printed always changes with the inclusion, and withheld every validation of a surface line.
  it("is validated when only the context of a rule that passes changed with the inclusion", () => {
    const surface = { ...excluded, unit: "m2", rule_results: [area("excluded")] } as ReviewItem;
    const validated = validateReviewItem(surface);
    const saved = { ...surface, is_excluded: false, exclusion_reason: null, rule_results: [area("line")] } as ReviewItem;
    expect(reviewPatch(afterReviewSave(saved, validated, { ...validated, _saving: true }))).toEqual({ is_verified: true });
    const failing = { ...saved, rule_results: [{ ...area("line", "fail"), acceptable: false }] } as ReviewItem;
    expect(afterReviewSave(failing, validated, { ...validated, _saving: true }))
      .toMatchObject({ is_verified: false, _error: VALIDATION_AFTER_INCLUSION_HELD });
  });

  // An excluded surface is already read against its included neighbours (roomOverlaps): the overlap the member saw is
  // the same once the line is included, and the context of the area that passes is no failure of its own.
  it("is validated when a failure the member saw stays the same and only the context of a rule that passes changed", () => {
    const rooms = (...ids: string[]) => ({ rule: "room_overlap", status: "fail", code: "ROOM_OVERLAP", reason: "Pièces superposées",
      acceptable: true, version: 1, details: { overlapping_item_ids: ids, overlap_count: ids.length } });
    const surface = { ...excluded, unit: "m2", rule_results: [area("excluded"), rooms("other")] } as ReviewItem;
    const validated = validateReviewItem(surface);
    expect(validated.is_excluded).toBe(false);
    const saved = { ...surface, is_excluded: false, exclusion_reason: null, rule_results: [area("line"), rooms("other")] } as ReviewItem;
    expect(reviewPatch(afterReviewSave(saved, validated, { ...validated, _saving: true }))).toEqual({ is_verified: true });
    // A partner the member had not seen still withholds it.
    const another = { ...saved, rule_results: [area("line"), rooms("other", "new")] } as ReviewItem;
    expect(afterReviewSave(another, validated, { ...validated, _saving: true }))
      .toMatchObject({ is_verified: false, _error: VALIDATION_AFTER_INCLUSION_HELD });
  });

  it("stays excluded when its validation would be refused: the validation is sent as it is", () => {
    for (const refused of [{ ...excluded, rules_stale: true },
      { ...excluded, rule_results: [{ ...dnMissing, acceptable: false }] }]) {
      const validated = validateReviewItem(refused as ReviewItem);
      expect(validated.is_excluded).toBe(true);
      expect(reviewPatch(validated)).toEqual({ is_verified: true });
    }
  });

  // A level C job validates a line on its localized proof (evidence and page), whatever its rules say.
  it("stays excluded on a level C job when it has no localized proof, and is included when it has one", () => {
    const unlocated = { ...excluded, evidence: null, source_page: null } as ReviewItem;
    expect(reviewPatch(validateReviewItem(unlocated, true))).toEqual({ is_verified: true });
    expect(validateReviewItem(unlocated, true).is_excluded).toBe(true);
    expect(reviewPatch(validateReviewItem(unlocated))).toEqual({ is_excluded: false, exclusion_reason: null });
    expect(reviewPatch(validateReviewItem(excluded, true))).toEqual({ is_excluded: false, exclusion_reason: null });
  });

  it("is included and not validated when its content is edited while the inclusion is saved", () => {
    const validated = validateReviewItem(excluded);
    const edited = editReviewItem({ ...validated, _saving: true }, { quantity: 3 });
    const result = afterReviewSave(included, validated, edited);
    expect(result).toMatchObject({ is_verified: false, _error: null });
    expect(reviewPatch(result)).toEqual({ quantity: 3 });
  });

  it("is included and not validated when the validation is withdrawn while the inclusion is saved", () => {
    const validated = validateReviewItem(excluded);
    const withdrawn = editReviewItem({ ...validated, _saving: true }, { is_verified: false });
    const result = afterReviewSave(included, validated, withdrawn);
    expect(result).toMatchObject({ is_excluded: false, is_verified: false, _dirty: false, _error: null });
  });

  it("is sent the same way when the line is included, then validated before the inclusion is saved", () => {
    const reintegrated = editReviewItem(excluded, { is_excluded: false, exclusion_reason: null });
    const validated = validateReviewItem(reintegrated);
    expect(reviewPatch(validated)).toEqual({ is_excluded: false, exclusion_reason: null });
    expect(reviewPatch(afterReviewSave(included, validated, { ...validated, _saving: true }))).toEqual({ is_verified: true });
  });

  it("is not validated when it is excluded again while the inclusion is saved", () => {
    const validated = validateReviewItem(excluded);
    const excludedAgain = editReviewItem({ ...validated, _saving: true }, { is_excluded: true, exclusion_reason: "Hors lot" });
    const result = afterReviewSave(included, validated, excludedAgain);
    expect(result.is_verified).toBe(false);
    expect(reviewPatch(result)).toEqual({ is_excluded: true, exclusion_reason: "Hors lot" });
  });

  it("validates an included line as before, in one request", () => {
    expect(reviewPatch(validateReviewItem(included))).toEqual({ is_verified: true });
  });
});
