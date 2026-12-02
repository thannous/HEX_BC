import { describe, expect, it } from "vitest";

import type { AssistantMaterialCorrection, AssistantMaterialDraft } from "@/lib/assistant/workflow-contract";

import { applyMaterialCorrection, draftView, initialKeptDraft, type KeptDraft } from "./material-draft-form";

/**
 * TI-744 (corrections), as the page applies them to the draft it shows. Ways it could mislead: a correction applied to a
 * draft that changed since the member spoke (a line removed, the order changed, another draft), to a line the member is
 * typing in, or while a save is under way; half of a correction applied; a line it did not aim at, or a doubt the
 * member lifted there, changed; a figure the member did not say passed as sure.
 */
const PROJECT = "6d1f0000-0000-4000-8000-000000000001";
const CARD = "6d1f0000-0000-4000-8000-0000000000c1";
const dictated: AssistantMaterialDraft = { kind: "material", projectId: PROJECT, draft: {
  lines: [
    { productType: "Coude cuivre", quantity: 12, unit: "u", dimension: "42", check: { quantity: "found", dimension: "found" } },
    { productType: "Vanne à sphère", quantity: 6, unit: "u", dimension: "DN 50", check: { quantity: "not_found", dimension: "found" } },
    { productType: "Tube cuivre", quantity: 30, unit: "m", dimension: "42×1,5", check: { quantity: "found", dimension: "not_found" } },
  ],
  urgent: true, neededOn: "2026-12-03", technicianId: null, technicianName: null,
} };
const card = { id: CARD, projectId: PROJECT, saved: false, pending: false };
const kept = initialKeptDraft(dictated);
const seen = draftView(CARD, kept.form);
const correction = (operations: AssistantMaterialCorrection["operations"], extra: Partial<AssistantMaterialCorrection> = {}): AssistantMaterialCorrection => ({
  kind: "material_correction", projectId: PROJECT, seen, operations, ...extra,
});
const eight = { type: "modify", lineId: 1, quantity: { value: 8, check: "found" } } as const;
/** What the member sees of each line: article, quantity, struck value, unit, size and whether it waits for a check. */
const shown = (draft: KeptDraft) => draft.form.rows.map(({ id, line, quantity, was, proposed, dimensionToCheck }) => ({
  id, article: line.product_type, quantity, was, unit: line.unit, dimension: line.dimension,
  quantityDoubt: Boolean(line.quantity_doubtful) && quantity === proposed, dimensionDoubt: dimensionToCheck,
}));

describe("a correction the page applies to its draft", () => {
  it("changes only the line it aims at, keeps what the member did elsewhere, and says what changed", () => {
    // The member lifted the doubt on the tube's size, and typed another quantity for the elbows.
    const handled: KeptDraft = { ...kept, form: { ...kept.form, rows: kept.form.rows.map((row) =>
      row.id === 2 ? { ...row, dimensionToCheck: false } : row.id === 0 ? { ...row, quantity: "14" } : row) } };
    const before = shown(handled);
    const { kept: after, applied } = applyMaterialCorrection(handled, correction([eight]), card);
    expect(applied).toBe(true);
    expect(shown(after)).toEqual([before[0], { ...before[1], quantity: "8", was: "6", quantityDoubt: false }, before[2]]);
    expect(after.correction).toEqual({ message: "Correction appliquée — ligne 2 : quantité 8.", modified: [1], added: [], applied: true });
    expect(after.form.urgent).toBe(true);
    expect(after.corrections).toBe(1);
  });

  it("adds a line after the others with a new identity, removes the one aimed at, and changes the request's fields", () => {
    const { kept: after } = applyMaterialCorrection(kept, correction([
      { type: "add", line: { productType: "Té cuivre", quantity: 4, unit: "u", dimension: "42", check: { quantity: "found", dimension: "found" } } },
      { type: "remove", lineId: 1 },
    ], { urgent: false, neededOn: "2026-12-04", technicianId: "6d1f0000-0000-4000-8000-000000000002" }), card);
    expect(shown(after).map(({ id, article, quantity }) => [id, article, quantity])).toEqual([
      [0, "Coude cuivre", "12"], [2, "Tube cuivre", "30"], [3, "Té cuivre", "4"],
    ]);
    expect(after.nextId).toBe(4);
    expect(after.form).toMatchObject({ urgent: false, neededOn: "2026-12-04", technicianId: "6d1f0000-0000-4000-8000-000000000002" });
    expect(after.correction).toEqual({
      message: "Correction appliquée — ligne ajoutée : Té cuivre · ligne 2 retirée : Vanne à sphère · urgent : non · nécessaire le : 04/12/2026 · technicien changé.",
      modified: [], added: [3], applied: true,
    });
  });

  it("keeps to check a value the server did not find in what was said, and drops a size said away", () => {
    const { kept: after } = applyMaterialCorrection(kept, correction([
      { type: "modify", lineId: 0, quantity: { value: 8, check: "not_found" }, dimension: { value: "DN 40", check: "not_found" } },
      { type: "modify", lineId: 2, dimension: { value: null, check: null } },
    ]), card);
    expect(shown(after)[0]).toMatchObject({ quantity: "8", was: "12", quantityDoubt: true, dimension: "DN 40", dimensionDoubt: true });
    expect(shown(after)[2]).toMatchObject({ dimension: undefined, dimensionDoubt: false });
    expect(after.correction?.message).toContain("à vérifier");
  });

  it("applies nothing to a draft that changed since the question left, and says so on the card", () => {
    const removed: KeptDraft = { ...kept, form: { ...kept.form, rows: kept.form.rows.filter(({ id }) => id !== 0) } };
    const reordered: KeptDraft = { ...kept, form: { ...kept.form, rows: [kept.form.rows[1], kept.form.rows[0], kept.form.rows[2]] } };
    const renamed: KeptDraft = { ...kept, form: { ...kept.form, rows: kept.form.rows.map((row) =>
      row.id === 1 ? { ...row, line: { ...row.line, product_type: "Vanne papillon" } } : row) } };
    const cases: Array<[string, KeptDraft, typeof card, string]> = [
      ["a line removed by hand", removed, card, "le brouillon a changé depuis la demande"],
      ["the order changed", reordered, card, "le brouillon a changé depuis la demande"],
      ["an article retyped", renamed, card, "le brouillon a changé depuis la demande"],
      ["another draft since", kept, { ...card, id: "6d1f0000-0000-4000-8000-0000000000c2" }, "un brouillon remplacé"],
      ["another affaire's draft", kept, { ...card, projectId: "6d1f0000-0000-4000-8000-000000000009" }, "un brouillon remplacé"],
      ["a draft saved", kept, { ...card, saved: true }, "déjà enregistré"],
      ["a save waiting", kept, { ...card, pending: true }, "un enregistrement de ce brouillon est en cours ou attend"],
      ["a save under way on this card", { ...kept, attempt: { id: CARD, projectId: PROJECT, technicianId: null, neededOn: null, urgent: false, lines: [] } }, card,
        "un enregistrement de ce brouillon est en cours ou attend"],
    ];
    for (const [why, draft, target, reason] of cases) {
      const { kept: after, applied } = applyMaterialCorrection(draft, correction([eight]), target);
      expect({ why, applied, rows: after.form, said: after.correction?.message.startsWith("Rien n’a changé : ") && after.correction.message.includes(reason) })
        .toEqual({ why, applied: false, rows: draft.form, said: true });
    }
  });

  it("applies none of a correction one of whose lines the member is editing, nor one aiming at a line twice", () => {
    const editing = { ...kept, current: 1 };
    const refused = applyMaterialCorrection(editing, correction([{ type: "remove", lineId: 2 }, eight]), card);
    expect(refused.applied).toBe(false);
    expect(refused.kept.form).toBe(editing.form);
    expect(refused.kept.current).toBe(1);
    expect(refused.kept.correction?.message).toBe("Rien n’a changé : la ligne 2 est ouverte en modification. Refermez-la, puis redites la correction.");
    // Adding a line leaves the line being edited open as it is.
    const added = applyMaterialCorrection(editing, correction([
      { type: "add", line: { productType: "Té", quantity: 1, unit: null, dimension: null, check: { quantity: "found", dimension: "none" } } },
    ]), card);
    expect(added).toMatchObject({ applied: true, kept: { current: 1 } });

    const twice = applyMaterialCorrection(kept, correction([eight, { type: "remove", lineId: 1 }]), card);
    expect(twice.kept.correction?.message).toBe("Rien n’a changé : la correction vise deux fois la ligne 2.");
    expect(twice.kept.form).toBe(kept.form);
  });

  it("refuses a correction past fifty lines, and applies two corrections in a row in their order", () => {
    const add = { type: "add", line: { productType: "Té", quantity: 1, unit: null, dimension: null, check: { quantity: "found", dimension: "none" } } } as const;
    const full = applyMaterialCorrection(kept, correction(Array.from({ length: 20 }, () => add)), card).kept;
    const fuller = applyMaterialCorrection(full, { ...correction(Array.from({ length: 20 }, () => add)), seen: draftView(CARD, full.form) }, card).kept;
    expect(fuller.form.rows).toHaveLength(43);
    const past = applyMaterialCorrection(fuller, { ...correction(Array.from({ length: 8 }, () => add)), seen: draftView(CARD, fuller.form) }, card);
    expect(past.applied).toBe(false);
    expect(past.kept.correction?.message).toBe("Rien n’a changé : une demande compte au plus 50 lignes.");

    // Asked from the same view, the second correction after a quantity change applies on top; after a removal, nothing.
    const first = applyMaterialCorrection(kept, correction([eight]), card).kept;
    const nine = applyMaterialCorrection(first, correction([{ ...eight, quantity: { value: 9, check: "found" } }]), card);
    expect(shown(nine.kept)[1]).toMatchObject({ quantity: "9", was: "8" });
    const gone = applyMaterialCorrection(first, correction([{ type: "remove", lineId: 0 }]), card).kept;
    expect(applyMaterialCorrection(gone, correction([eight]), card).applied).toBe(false);
  });
});
