import { describe, expect, it, vi } from "vitest";
import * as labels from "./label-distance";
import * as fuzzy from "@/lib/text/fuzzy-compare";
import { createQuantityIdentityReader, quantityIdentity } from "./quantity-compatibility";
import { ruleInputsFromVector } from "./rules/inputs";

import {
  buildTakeoffDpgfComparison,
  buildTakeoffDpgfComparisonSummary,
  hasBlockingTakeoffDpgfExceptions,
} from "@/lib/takeoff/dpgf-compare";

const VERSION_ID = "11111111-1111-4111-8111-111111111111";
const JOB_ID = "22222222-2222-4222-8222-222222222222";
const DPGF_ITEM_ID = "33333333-3333-4333-8333-333333333333";
const DPGF_ITEM_ID_2 = "44444444-4444-4444-8444-444444444444";
const TAKEOFF_ITEM_ID = "55555555-5555-4555-8555-555555555555";

describe("buildTakeoffDpgfComparison", () => {
  it("only shares the text reading across lines with different surface evidence", () => {
    const read = createQuantityIdentityReader();
    const surface = { designation: "Surface habitable", quantity: 18, unit: "m²" };
    const vector = ruleInputsFromVector({ kind: "surface", network: null, material: null, dn: null, quantity: 15 });
    const details = { expected_basis: "equipped" as const };
    const lines = [
      surface,
      { ...surface, quantity: 15, metadata: { rule_inputs: vector } },
      { ...surface, quantity: 12, rule_results: [{ rule: "area_printed", details }] },
      { ...surface, quantity: 11, equipped_surface: true as const },
      { ...surface, quantity: 13 },
    ];
    const readings = lines.map(read);
    expect(readings).toEqual(lines.map(quantityIdentity));
    expect(readings.map(row => row.basis)).toEqual(["shab", "net_floor", "equipped", "equipped", "shab"]);
    expect(readings.map(row => row.model_quantity)).toEqual([18, 15, 12, 11, 13]);
  });

  it("normalizes the same raw title once across the estimate and the measuring job", () => {
    const normalize = vi.spyOn(fuzzy, "normalizeCompareText");
    try {
      const row = { quantity: 1, unit: "u", source_page: 1, source_file_name: "lot.xlsx" };
      const title = "Robinet d’arrêt";
      const result = buildTakeoffDpgfComparison({
        versionId: VERSION_ID, jobId: JOB_ID, pageSize: 200, threshold: 0.8,
        dpgfLines: [DPGF_ITEM_ID, DPGF_ITEM_ID_2].map((id, i) => ({
          ...row, estimate_item_id: id, title, description: i ? "avec purge" : null, position: i,
        })),
        takeoffLines: [{ ...row, item_id: TAKEOFF_ITEM_ID, designation: title, confidence: 1, evidence: null, metadata: {} }],
      });
      expect(result.rows.map(line => line.linked_takeoff_items.length)).toEqual([1, 0]);
      expect(normalize.mock.calls.filter(([raw]) => raw === title)).toHaveLength(1);
      expect(normalize).toHaveBeenCalledWith(title + " avec purge");
    } finally {
      normalize.mockRestore();
    }
  });

  it("settles capped ties before weaker fallback matches on a large, repeated estimate", () => {
    const row = { description: null, quantity: 1, unit: "u", source_page: 1, source_file_name: "lot.xlsx" };
    const item = { quantity: 1, unit: "u", source_file_name: "plan.pdf", source_page: 2, evidence: null, metadata: {} };
    const prefix = "Groupe A ";
    const long = "Armoire de distribution du niveau repère ";
    const titles = ["Porte 135", "Porte 130", long + "1", long + "2", ...Array<string>(196).fill("Bonde")];
    const designations = ["Porte 130", "Porte 200", long + "1", long + "2", ...titles.slice(4)];
    const result = buildTakeoffDpgfComparison({
      versionId: VERSION_ID, jobId: JOB_ID, pageSize: 200, threshold: 0.8,
      dpgfLines: titles.map((title, i) => ({ ...row, estimate_item_id: String(i).padStart(3, "0"), position: i, title: prefix + title })),
      takeoffLines: designations.map((text, i) => ({
        ...item, item_id: String(i), designation: prefix + text, confidence: i === 3 ? 0.95 : 0.8,
      })),
    });
    // The later exact door wins. The two cabinet scores are capped even
    // with an edit, so the first one gets the most confident measurement.
    expect(result.rows.slice(0, 4).map(row => row.linked_takeoff_items.map(item => item.item_id)))
      .toEqual([["1"], ["0"], ["3"], ["2"]]);
    expect(result.unused_takeoff_items).toEqual([]);
  });

  it("does not compute exact distances across unrelated lots", () => {
    const original = labels.prepareLabelDistance;
    let calls = 0;
    const spy = vi.spyOn(labels, "prepareLabelDistance").mockImplementation(pattern => {
      const distance = original(pattern);
      return (text, limit) => { calls++; return distance(text, limit); };
    });
    try {
      const indexes = Array.from({ length: 216 }, (_, i) => String(i).padStart(3, "0"));
      const result = buildTakeoffDpgfComparison({
        versionId: VERSION_ID, jobId: JOB_ID, threshold: 0.9,
        dpgfLines: indexes.map((id, i) => ({ estimate_item_id: id, title: "Plaque zinc " + id, description: null, quantity: 1,
          unit: "u", position: i, source_page: 1, source_file_name: "lot.xlsx" })),
        takeoffLines: indexes.map(id => ({ item_id: id, designation: "Tuyau droit " + id, quantity: 1, unit: "u",
          confidence: 0.9, source_file_name: "plan.pdf", source_page: 2, evidence: null, metadata: {} })),
      });
      expect(result.unused_takeoff_items).toHaveLength(indexes.length);
      expect(calls).toBe(0);
    } finally { spy.mockRestore(); }
  });

  it("orders saturated scores by confidence and IDs without consuming an ambiguous extra page", () => {
    const title = "Robinet de puisage chromé";
    const line = { title, description: null, quantity: 1, unit: "u", source_page: 1, source_file_name: "lot.xlsx" };
    const item = { designation: title, unit: "pce", source_file_name: "plan.pdf",
      confidence: 0.96, evidence: null, metadata: {} };
    const second = "66666666-6666-4666-8666-666666666666";
    const third = "77777777-7777-4777-8777-777777777777";
    const input = {
      versionId: VERSION_ID,
      jobId: JOB_ID,
      dpgfLines: [
        { ...line, estimate_item_id: DPGF_ITEM_ID_2, position: 1 },
        { ...line, estimate_item_id: DPGF_ITEM_ID, position: 2 },
      ],
      takeoffLines: [
        { ...item, item_id: TAKEOFF_ITEM_ID, quantity: 3, source_page: 1, confidence: 0.7 },
        { ...item, item_id: third, quantity: 4, source_page: 2, designation: title + "s" },
        { ...item, item_id: second, quantity: 5, source_page: 3 },
      ],
    };
    const result = buildTakeoffDpgfComparison(input);
    expect(result.rows.map(row => [row.line_id, row.linked_takeoff_items.map(i => i.item_id)])).toEqual([
      [DPGF_ITEM_ID_2, [third]],
      [DPGF_ITEM_ID, [second]],
    ]);
    expect(result.unused_takeoff_items.map(i => i.item_id)).toEqual([TAKEOFF_ITEM_ID]);
    // With just one matching title the other exact page contributes its OWN quantity.
    const single = buildTakeoffDpgfComparison({ ...input, dpgfLines: input.dpgfLines.slice(0, 1) });
    expect(single.rows[0].takeoff_quantity).toBe(8);
    expect(single.unused_takeoff_items.map(i => i.item_id)).toEqual([third]);
  });

  it("uses the current priority after a saturated match consumes a group's first item", () => {
    const title = "Armoire électrique de distribution du niveau repère ";
    const row = { description: null, quantity: 1, unit: "u", source_page: 1, source_file_name: "lot.xlsx" };
    const item = { quantity: 1, unit: "u", source_file_name: "plan.pdf", source_page: 2, evidence: null, metadata: {} };
    const result = buildTakeoffDpgfComparison({
      versionId: VERSION_ID,
      jobId: JOB_ID,
      dpgfLines: ["b", "c", "a"].map((id, i) =>
        ({ ...row, position: i, estimate_item_id: id, title: title + id })),
      takeoffLines: [
        { ...item, item_id: "third", designation: title + "a", confidence: 0.4 },
        { ...item, item_id: "second", designation: title + "c", confidence: 0.9 },
        { ...item, item_id: "first", designation: title + "a", confidence: 0.99 },
      ],
    });
    // The second row in ID order still has two groups to consider. The one
    // whose former head had 0.99 now has only its 0.4 item left.
    expect(result.rows.map(row => [row.line_id, row.linked_takeoff_items.map(item => item.item_id)])).toEqual([
      ["b", ["second"]], ["c", ["third"]], ["a", ["first"]],
    ]);
  });

  it("keeps a weaker fallback available when a later DPGF ID takes the highest score", () => {
    const row = { description: null, quantity: 1, unit: "u", source_page: 1, source_file_name: "lot.xlsx" };
    const item = { quantity: 1, unit: "u", source_file_name: "plan.pdf", source_page: 2,
      evidence: null, metadata: {}, confidence: 0.92 };
    const result = buildTakeoffDpgfComparison({
      versionId: VERSION_ID, jobId: JOB_ID, threshold: 0.6,
      dpgfLines: [
        { ...row, estimate_item_id: "a", title: "Porte 135", position: 0 },
        { ...row, estimate_item_id: "b", title: "Porte 130", position: 1 },
      ],
      takeoffLines: [
        { ...item, item_id: "target", designation: "Porte 130" },
        { ...item, item_id: "other", designation: "Porte 200" },
      ],
    });
    expect(result.rows.map(row => row.linked_takeoff_items.map(item => item.item_id))).toEqual([["other"], ["target"]]);
  });

  it("separates identically named surfaces and different network readings", () => {
    const line = { description: null, quantity: 2, source_page: 1, source_file_name: "lot.xlsx" };
    const item = { quantity: 1, source_page: 1, source_file_name: "plan.pdf", metadata: {} };
    const response = buildTakeoffDpgfComparison({
      versionId: VERSION_ID,
      jobId: JOB_ID,
      threshold: 0.5,
      dpgfLines: [
        { ...line, estimate_item_id: DPGF_ITEM_ID, position: 1, title: "Sol net", unit: "m2" },
        { ...line, estimate_item_id: DPGF_ITEM_ID_2, position: 2, title: "ECS cuivre DN 20", unit: "ml" },
      ],
      takeoffLines: [
        { ...item, item_id: "a", designation: "Sol net", unit: "m²", confidence: 1, evidence: null, equipped_surface: true },
        { ...item, item_id: "b", designation: "Sol net", unit: "m²", confidence: 0.6, evidence: null },
        { ...item, item_id: "c", designation: "Cuivre DN 20", unit: "ml", confidence: 1, evidence: "EF" },
        { ...item, item_id: "d", designation: "Cuivre DN 20", unit: "ml", confidence: 0.6, evidence: "ECS" },
        { ...item, item_id: "e", designation: "ECS cuivre DN 32", unit: "ml", confidence: 1, evidence: null },
      ],
    });
    expect(response.rows.map(row => row.linked_takeoff_items.map(i => i.item_id))).toEqual([["b"], ["d"]]);
    expect(response.unused_takeoff_items.map(i => i.item_id)).toEqual(["a", "c", "e"]);
  });

  it("marks a significant gap when quantities diverge despite an auto match", () => {
    const response = buildTakeoffDpgfComparison({
      versionId: VERSION_ID,
      jobId: JOB_ID,
      threshold: 0.6,
      dpgfLines: [
        {
          estimate_item_id: DPGF_ITEM_ID,
          title: "Faux plafond acoustique",
          description: null,
          quantity: 100,
          unit: "m2",
          source_page: 12,
          source_file_name: "dpgf.xlsx",
          position: 1,
        },
      ],
      takeoffLines: [
        {
          item_id: TAKEOFF_ITEM_ID,
          designation: "Faux plafond acoustique",
          quantity: 72,
          unit: "m2",
          source_page: 5,
          source_file_name: "plans.pdf",
          confidence: 0.92,
          evidence: "Zone plafonds",
          metadata: {},
        },
      ],
    });

    expect(response.summary).toMatchObject({
      significant_gaps: 1,
      total_lines: 1,
      unused_takeoff_items: 0,
    });
    expect(response.manual_link_candidates).toHaveLength(1);
    expect(response.rows[0]).toMatchObject({
      review_status: "significant_gap",
      matched_by: "auto",
      delta_absolute: 28,
      delta_percent: 28,
    });
    expect(response.rows[0]?.proofs.some((proof) => proof.kind === "fact")).toBe(true);
  });

  it("attribue l'item de metre a la ligne DPGF la mieux notee, pas a la premiere lue", () => {
    const response = buildTakeoffDpgfComparison({
      versionId: VERSION_ID,
      jobId: JOB_ID,
      threshold: 0.6,
      dpgfLines: [
        {
          // Ligne generique, lue en premier : capturait l'item avec l'ancien
          // rapprochement glouton.
          estimate_item_id: DPGF_ITEM_ID,
          title: "Cloison BA13",
          description: null,
          quantity: 10,
          unit: "m2",
          source_page: 1,
          source_file_name: "dpgf.xlsx",
          position: 1,
        },
        {
          // Correspondance exacte, lue ensuite : doit remporter l'item.
          estimate_item_id: DPGF_ITEM_ID_2,
          title: "Cloison BA13 ep.72mm",
          description: null,
          quantity: 10,
          unit: "m2",
          source_page: 1,
          source_file_name: "dpgf.xlsx",
          position: 2,
        },
      ],
      takeoffLines: [
        {
          item_id: TAKEOFF_ITEM_ID,
          designation: "Cloison BA13 ep.72mm",
          quantity: 10,
          unit: "m2",
          source_page: 3,
          source_file_name: "plans.pdf",
          confidence: 0.9,
          evidence: "Zone cloisons",
          metadata: {},
        },
      ],
    });

    const genericRow = response.rows.find((row) => row.line_id === DPGF_ITEM_ID);
    const exactRow = response.rows.find((row) => row.line_id === DPGF_ITEM_ID_2);

    expect(exactRow?.matched_by).toBe("auto");
    expect(exactRow?.linked_takeoff_items).toHaveLength(1);
    expect(genericRow?.linked_takeoff_items).toHaveLength(0);
    expect(response.summary.unused_takeoff_items).toBe(0);

    // Garde-fou du garde-fou : seule, la ligne generique capte bien l'item.
    // Cela prouve que son score depasse le seuil et qu'elle etait donc en
    // concurrence reelle — sans quoi le test ci-dessus ne prouverait rien de
    // l'ancien comportement glouton.
    const genericAlone = buildTakeoffDpgfComparison({
      versionId: VERSION_ID,
      jobId: JOB_ID,
      threshold: 0.6,
      dpgfLines: [
        {
          estimate_item_id: DPGF_ITEM_ID,
          title: "Cloison BA13",
          description: null,
          quantity: 10,
          unit: "m2",
          source_page: 1,
          source_file_name: "dpgf.xlsx",
          position: 1,
        },
      ],
      takeoffLines: [
        {
          item_id: TAKEOFF_ITEM_ID,
          designation: "Cloison BA13 ep.72mm",
          quantity: 10,
          unit: "m2",
          source_page: 3,
          source_file_name: "plans.pdf",
          confidence: 0.9,
          evidence: "Zone cloisons",
          metadata: {},
        },
      ],
    });
    expect(genericAlone.rows[0]?.linked_takeoff_items).toHaveLength(1);
  });
});

describe("hasBlockingTakeoffDpgfExceptions", () => {
  const baseSummary = {
    reliable_matches: 0,
    to_confirm: 0,
    significant_gaps: 0,
    forced_manual: 0,
    lines_without_proof: 0,
    unused_takeoff_items: 0,
    total_lines: 0,
  };

  it("does not block orphan takeoff items when the target has no DPGF lines", () => {
    expect(
      hasBlockingTakeoffDpgfExceptions({
        ...baseSummary,
        unused_takeoff_items: 6,
      })
    ).toBe(false);
  });

  it("recommends review without blocking orphan quantities with DPGF targets", () => {
    expect(
      hasBlockingTakeoffDpgfExceptions({
        ...baseSummary,
        total_lines: 3,
        unused_takeoff_items: 1,
      })
    ).toBe(false);
  });

  it("keeps confirmations and significant gaps non blocking", () => {
    expect(
      hasBlockingTakeoffDpgfExceptions({
        ...baseSummary,
        total_lines: 2,
        to_confirm: 1,
      })
    ).toBe(false);
    expect(
      hasBlockingTakeoffDpgfExceptions({
        ...baseSummary,
        total_lines: 2,
        significant_gaps: 1,
      })
    ).toBe(false);
  });

  it("does not count a recorded manual decision as unresolved", () => {
    const summary = buildTakeoffDpgfComparisonSummary({
      rows: [
        {
          review_status: "forced_manual",
          proofs: [{ type: "dpgf", label: "DPGF", value: "10 m2" }],
          applied_decision: {
            decision: "keep_dpgf",
            reason: "Quantité DPGF confirmee",
            source: "current",
            carried_over_from_version_id: null,
            carried_over_from_version_number: null,
          },
        } as never,
      ],
      unusedTakeoffItems: [],
    });

    expect(summary.forced_manual).toBe(0);
    expect(summary.lines_without_proof).toBe(0);
    expect(hasBlockingTakeoffDpgfExceptions(summary)).toBe(false);
  });
});
