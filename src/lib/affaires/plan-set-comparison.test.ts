import { describe, expect, it } from "vitest";

import { comparisonEstimateLines } from "./plan-comparison-estimate-lines";
import {
  comparisonAmounts, comparisonDraftError, comparisonTotals, planComparisonDraftSchema, planComparisonSelectionSchema, suggestPlanPairs,
  type ComparisonDraft, type ComparisonEstimateLine, type ComparisonFile, type ComparisonRow,
} from "./plan-set-comparison";

const id = (n: number) => `7cb10000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sheet = (n: number, name: string, hash: string): ComparisonFile => ({
  id: id(n), name, hash, setId: id(n < 10 ? 90 : 91), pages: 1,
});
const before = [sheet(1, "PLB-01_A.pdf", "aa"), sheet(2, "PLB-02_A.pdf", "bb")];
const after = [sheet(11, "PLB-01_B.pdf", "cc")];
const pipe: ComparisonEstimateLine = { id: id(50), title: "Tube", unit: "m", priceCents: 4500, quantity: 24 };
const proof = { before: { fileId: id(1), page: 1 }, after: { fileId: id(11), page: 1 }, anchors: null };

it("demande deux fichiers distincts pour un seul jeu et conserve la sélection historique entre jeux", () => {
  const selection = { estimateId: id(50), referenceId: id(90), revisedId: id(91) };
  expect(planComparisonSelectionSchema.parse(selection)).toEqual(selection);
  const sameSet = { ...selection, revisedId: id(90) };
  expect(planComparisonSelectionSchema.safeParse(sameSet).success).toBe(false);
  expect(planComparisonSelectionSchema.safeParse({ ...sameSet, referenceFileId: id(1), revisedFileId: id(1) }).success).toBe(false);
  expect(planComparisonSelectionSchema.safeParse({ ...sameSet, referenceFileId: id(1), revisedFileId: id(2) }).success).toBe(true);
});
const row: ComparisonRow = { kind: "existing", id: pipe.id, quantity: 32, decision: "retained", proof };

describe("comparison of plan sets", () => {
  it("suggests the unique indexed plan and never equates an absent sheet to a removal", () => {
    expect(suggestPlanPairs(before, after)).toEqual([{ beforeId: id(1), afterId: id(11) }]);
    expect(suggestPlanPairs(before, [...after, sheet(12, "PLB-01_C.pdf", "dd")])).toEqual([]);
    expect(suggestPlanPairs(before, [sheet(11, "Nouveau nom.pdf", "aa")])).toEqual([{ beforeId: id(1), afterId: id(11) }]);
  });

  it("compares free names across revisions and numbered sheets with unnumbered aliases in either direction", () => {
    const originals = [sheet(1, "Élévation façade - révision A.pdf", ""), sheet(2, "P-8_A.pdf", ""), sheet(3, "P-9.pdf", "")];
    const revisions = [sheet(13, "P_9_B.pdf", ""), sheet(12, "P_8.pdf", ""), sheet(11, "Elevation facade - indice B.pdf", "")];
    expect(suggestPlanPairs(originals, revisions)).toEqual([
      { beforeId: id(1), afterId: id(11) }, { beforeId: id(2), afterId: id(12) }, { beforeId: id(3), afterId: id(13) },
    ]);
    expect(suggestPlanPairs([sheet(4, "----.pdf", "")], [sheet(14, "___.pdf", "")])).toEqual([]);
  });

  it("matches the same numbered drawing when its revision changes the normalized filename", () => {
    const originals = [sheet(1, "TIL-EXE-PLB-R1-NIV-0108-A01.pdf", "old")];
    const revisions = [sheet(11, "TIL-EXE-PLB-R1-NIV-0108-B02.pdf", "new")];
    expect(suggestPlanPairs(originals, revisions)).toEqual([{ beforeId: id(1), afterId: id(11) }]);
  });

  it("keeps every collision unresolved, including another sheet claiming one member by hash", () => {
    const originals = [sheet(1, "P-8_A.pdf", "old"), sheet(2, "Renommé.pdf", "same")];
    const revisions = [sheet(11, "P_8_B.pdf", "same"), sheet(12, "P_8.pdf", "other")];
    expect(suggestPlanPairs(originals, revisions)).toEqual([]);
    expect(suggestPlanPairs(originals, revisions.slice(0, 1))).toEqual([]);
    expect(suggestPlanPairs([originals[0]], [sheet(11, "P_8_B.pdf", "old"), sheet(12, "Autre.pdf", "old")])).toEqual([]);
    expect(suggestPlanPairs([originals[0]], [sheet(11, "P_8_B.pdf", "other"), sheet(12, "Autre.pdf", "old")]))
      .toEqual([{ beforeId: id(1), afterId: id(12) }]);
  });

  it("prices each quantity with the sold unit price and totals only retained and priced rows", () => {
    const valve = { ...pipe, id: id(51), quantity: 6, priceCents: 12000 };
    const lines = new Map([[pipe.id, pipe], [valve.id, valve]]);
    expect(comparisonTotals([
      row, { ...row, id: valve.id, quantity: 4 },
      { kind: "new", id: id(52), title: "Disconnecteur", unit: "u", proof, quantity: 1, decision: "retained" },
    ], lines)).toEqual({ plus: 36000, minus: -24000, net: 12000, review: 0, unpriced: 1 });
    expect(comparisonAmounts({ ...row, quantity: 0.1 }, { ...pipe, priceCents: 5, quantity: 0.2 })).toEqual({
      before: 0.2, delta: -0.1, impact: 0,
    });
  });

  it("uses an ouvrage's sold gross per unit and counts its nested components only once", () => {
    type Item = Parameters<typeof comparisonEstimateLines>[0][number];
    const component: Item = { id: id(63), parent_id: id(62), position: 0, item_type: "line", title: "Robinet",
      description: "u", unit_code: "EA", quantity: 6, pricing_status: "priced", source_metadata: {},
      pu_ht_cents: 5000, line_total_ht_cents: 10000, snapshot_pu_ht_cents: 5500, snapshot_gross_ht_cents: 33000 };
    const ouvrage: Item = { ...component, id: id(61), parent_id: null, item_type: "section", title: "Bloc sanitaire",
      source_metadata: { kit_metier: true, ouvrage_quantity: 3, ouvrage_unit: "bloc" } };
    const nested = { ...ouvrage, id: id(62), parent_id: ouvrage.id };
    const included = { ...component, id: id(64), pricing_status: "included" as const, snapshot_gross_ht_cents: 0 };
    const legacy = comparisonEstimateLines([ouvrage, nested, component, included], false);
    expect(legacy).toEqual([expect.objectContaining({ id: ouvrage.id, unit: "bloc", quantity: 3, referenceGrossCents: 10000 })]);
    expect(comparisonAmounts({ ...row, id: ouvrage.id, quantity: 0 }, legacy[0]).impact).toBe(-10000);
    expect(comparisonAmounts({ ...row, id: ouvrage.id, quantity: 998_000_000.500 }, {
      ...legacy[0], quantity: 998_000_000.001, referenceGrossCents: 1_000_000_000,
    }).impact).toBe(0);
    const [sold] = comparisonEstimateLines([ouvrage, nested, component, included], true);
    expect(comparisonAmounts({ ...row, id: sold.id, quantity: 2 }, sold).impact).toBe(-11000);
    expect(comparisonEstimateLines([ouvrage, nested, { ...component, pricing_status: "not_priced" }], true)[0].referenceGrossCents)
      .toBeUndefined();
  });

  it("requires a confirmed reference and two in-scope pages for a poste of the accepted estimate", () => {
    const draft = { partial: true, referenceConfirmed: true, pairings: [], rows: [row] };
    expect(comparisonDraftError(draft, before, after, [pipe])).toBeNull();
    expect(comparisonDraftError({ ...draft, referenceConfirmed: false }, before, after, [pipe])).toMatch(/Confirmez/);
    expect(comparisonDraftError({ ...draft, rows: [{ ...row, proof: { ...proof, before: null } }] }, before, after, [pipe])).toMatch(/chacun/);
    expect(comparisonDraftError({ ...draft, rows: [{ ...row, proof: { ...proof, after: { fileId: id(88), page: 1 } } }] }, before, after, [pipe])).toMatch(/justificative/);
    expect(planComparisonDraftSchema.safeParse({ ...draft, rows: [{ ...row, quantity: -1 }] }).success).toBe(false);
  });

  it("refuse les preuves et appariements incohérents pour deux indices déjà choisis", () => {
    const draft = { partial: true, referenceConfirmed: true, pairings: [], rows: [row] };
    const check = (changed: ComparisonDraft) => comparisonDraftError(changed, before.slice(0, 1), after, [pipe], true);
    expect(check(draft)).toBeNull();
    expect(check({ ...draft, pairings: [{ beforeId: before[0].id, afterId: null }] })).toMatch(/associés/);
    expect(check({ ...draft, rows: [{ kind: "new", title: "Tube neuf", unit: "m", quantity: 1, id: id(66),
      decision: "pending", proof: { ...proof, before: null } }] })).toMatch(/deux pages/);
    expect(check({ ...draft, rows: [{ ...row, proof: { ...proof, after: { fileId: after[0].id, page: 999 } } }] }))
      .toMatch(/justificative/);
    expect(check({ ...draft, rows: [{ ...row, proof: { ...proof, anchors: [
      { x: 0.1, y: 0.2 }, { x: 0.3, y: 0.4 }, { x: 0.1, y: 0.2 }, { x: 0.4, y: 0.5 },
    ] } }] })).toMatch(/distincts/);
  });
});
