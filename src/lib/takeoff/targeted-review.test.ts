import { describe, expect, it } from "vitest";

import type { ApplyGuardItem } from "@/lib/takeoff/guards";
import type { TakeoffRuleResult } from "@/lib/takeoff/rules/types";
import { acceptanceOf, duplicateExclusionReason, targetedReviewLines, zoneCoverageGuidance, zoneOverlapGuidance } from "@/lib/takeoff/targeted-review";
import { TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS } from "@/lib/takeoff/hypothesis";
import { AIR_DUCT_CATEGORY, AIR_DUCT_EVIDENCE_PATCH_ERROR, AIR_DUCT_EXCLUSION_REASON } from "@/lib/takeoff/vectors/alternatives";

// TI-664 L5c, what the targeted review offers on a line. Ways it fails, written before the code:
// - F1: it lists a line the apply guard neither blocks nor finds uncertain, or misses one it does (an excluded line, a
//   verified line whose failure V settles, a level B line's confidence, a stale line, a non-observable line verified);
// - F5: it offers V on a line V cannot settle (a quantity to enter, results to compute again), or on a level C line
//   without its localized proof, which the server refuses;
// - F10: in a group of three lines or more it offers a reduction, which never settles a group, or offers to remove a
//   line that other lines do not draw entirely (its own length would leave the takeoff);
// - F11: the pair's reduction is wrong: subtracted twice, negative, or off the stored thousandth;
// - review of L5c: guidance read from results to compute again (a skipped or failed recomputation): « Retirer 1,00 m »
//   offered again after the length was removed, « Retirer la ligne » on a line whose partner was just excluded, V
//   accepting a failure the user has not seen; a reduction computed from a quantity above the measured length.

type Line = ApplyGuardItem & { quantity: number; metadata: Record<string, unknown>; exclusion_reason?: string | null };

let next = 0;
function line(overrides: Partial<Line> = {}): Line {
  next += 1;
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, "0")}`,
    designation: `Ligne ${next}`, confidence: 0.9, evidence: "Plan R+1", source_page: 1, is_verified: false, is_excluded: false,
    quantity: 5, metadata: {}, rule_results: [], rules_stale: false, ...overrides,
  };
}

function rule(overrides: Partial<TakeoffRuleResult>): TakeoffRuleResult {
  return { rule: "dn_network", status: "fail", code: "DN_NETWORK_NETWORK_MISSING", version: 1, acceptable: true,
    reason: "Réseau non lu.", ...overrides } as TakeoffRuleResult;
}

const duplicate = (details: TakeoffRuleResult["details"]) => rule({ rule: "zone_overlap", code: "ZONE_OVERLAP_DUPLICATE", version: 101,
  reason: "Tronçon compté aussi sur une autre page.", details });
const partner = (overrides: Record<string, unknown> = {}) => ({ item_id: "11111111-1111-4111-8111-111111111111",
  job_id: "22222222-2222-4222-8222-222222222222", zone: "Z2", designation: "EF Inox 316L DN 22", overlap_m: 1, resolved: false, ...overrides });

// TI-684, coverage by the overview (written before the code). Ways the guidance fails: it offers to remove the uncovered
// length while a duplicate of the line is open (the rule spends a reduction on duplicates first: the button would
// settle nothing), from results to compute again, or down to nothing; it reads a settled coverage as a failure.
describe("zoneCoverageGuidance", () => {
  const uncovered = (uncovered_m: number, owed_m?: number) => rule({ rule: "zone_coverage", code: "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN", version: 101,
    reason: "Tronçon du plan d’ensemble que le plan agrandi ne dessine pas.", details: { level: "R+1", uncovered_m, ...(owed_m ? { owed_m } : {}) } });

  it("offers to remove the length the enlarged plan does not draw, and lists the line", () => {
    const item = line({ quantity: 9, metadata: { rule_inputs: undefined }, rule_results: [uncovered(4)] });
    expect(zoneCoverageGuidance(item)).toEqual({ stale: false, uncovered_m: 4, duplicate_open: false, reduce_to: 5, whole: false });
    expect(targetedReviewLines([item], 0.5, "C").lines.map((entry) => entry.rule_failures.map((failure) => failure.code)))
      .toEqual([["ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN"]]);
    expect(acceptanceOf(item, "B")).toMatchObject({ enabled: true });
  });

  it("offers no reduction while a duplicate is open, on results to compute again, or down to nothing", () => {
    const open = duplicate({ overlap_m: 1, partner_count: 1, partners: [partner()] });
    const withDuplicate = line({ quantity: 9, rule_results: [open, uncovered(4, 1)] });
    expect(zoneCoverageGuidance(withDuplicate)).toEqual({ stale: false, uncovered_m: 4, duplicate_open: true, reduce_to: null, whole: false });
    // The open duplicate is another line's to remove (a copy on an overview that yields): the rule takes nothing of this
    // line's reduction for it, removing the length settles the coverage.
    expect(zoneCoverageGuidance(line({ quantity: 9, rule_results: [open, uncovered(4)] })))
      .toEqual({ stale: false, uncovered_m: 4, duplicate_open: false, reduce_to: 5, whole: false });
    // A pair settled within its centimetres leaves the rule a rest to take: no duplicate is open, the reduction is offered.
    expect(zoneCoverageGuidance(line({ quantity: 9, rule_results: [uncovered(4, 0.02)] }))).toMatchObject({ duplicate_open: false, reduce_to: 5 });
    expect(zoneCoverageGuidance(line({ quantity: 9, rule_results: [uncovered(4)], rules_stale: true })))
      .toEqual({ stale: true, uncovered_m: 4, duplicate_open: false, reduce_to: null, whole: false });
    expect(zoneCoverageGuidance(line({ quantity: 4, rule_results: [uncovered(4)] }))).toMatchObject({ reduce_to: null, whole: true });
  });

  it("reads nothing on a line whose coverage passes or was never read", () => {
    expect(zoneCoverageGuidance(line())).toBeNull();
    expect(zoneCoverageGuidance(line({ rule_results: [rule({ rule: "zone_coverage", status: "pass", code: "ZONE_COVERAGE_RESOLVED", version: 101 })] }))).toBeNull();
  });
});

describe("targetedReviewLines", () => {
  it("lists automatic vector overlaps while respecting a reviewer dismissal", () => {
    const candidate = line({ is_excluded: true, metadata: { vector: { kind: "network" } },
      exclusion_reason: "Lecture vectorielle : à comparer à la lecture du plan, non appliquée par défaut.",
      rule_results: [duplicate({ overlap_m: 1, partner_count: 1, partners: [partner()] })] });
    const dismissed = { ...candidate, id: "00000000-0000-4000-8000-000000000999", exclusion_reason: "Hors périmètre vérifié." };
    const review = targetedReviewLines([candidate, dismissed], 0.5, "C");
    expect(review.lines.map(entry => entry.item.id)).toEqual([candidate.id]);
    expect(review.guard.passed).toBe(true);
    expect(candidate.is_excluded).toBe(true);
    expect(acceptanceOf(candidate, "C").enabled).toBe(false);
    expect(zoneOverlapGuidance(candidate)).toMatchObject({ kind: "candidate", overlap_m: 1, reduce_to: null });
  });

  // TI-682 D11: an hypothesis arrives excluded; it stays in the list until someone decides it. Ways it fails: the
  // weld to enter leaves the list with its exclusion and nobody enters it; V is offered on a line still excluded; a
  // line its reviewer excluded, or a vector measure left out, comes back in the list.
  it("keeps an hypothesis nobody decided in the list, and never one somebody excluded", () => {
    const toEnter = rule({ rule: "non_observable", code: "NON_OBSERVABLE_TO_ENTER", acceptable: false });
    const weld = line({ rule_results: [toEnter], is_excluded: true, exclusion_reason: TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.non_observable });
    const estimate = line({ is_excluded: true, exclusion_reason: TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.estimated });
    const excludedByReviewer = line({ rule_results: [toEnter], is_excluded: true, exclusion_reason: "Hors lot." });
    const vector = line({ is_excluded: true, metadata: { vector: { kind: "network" } },
      exclusion_reason: "Lecture vectorielle : à comparer à la lecture du plan, non appliquée par défaut." });
    const clean = line();

    const review = targetedReviewLines([weld, estimate, excludedByReviewer, vector, clean], 0.5, "C");
    expect(review.lines.map((entry) => [entry.item.id, entry.tier, entry.reasons, entry.rule_failures.map((failure) => failure.code)])).toEqual([
      [weld.id, "uncertain", ["rule_failed"], ["NON_OBSERVABLE_TO_ENTER"]],
      [estimate.id, "uncertain", [], []],
    ]);
    expect(review.guard.passed).toBe(true);
    expect(acceptanceOf(weld, "C")).toEqual({ enabled: false, reason: expect.stringContaining("Hypothèse non présélectionnée") });
    expect(acceptanceOf(estimate, "C")).toEqual({ enabled: false, reason: expect.stringContaining("Hypothèse non présélectionnée") });
  });

  it("lists an hypothesis its reviewer included as any other line", () => {
    const toEnter = rule({ rule: "non_observable", code: "NON_OBSERVABLE_TO_ENTER", acceptable: false });
    const includedWeld = line({ rule_results: [toEnter] });
    const includedEstimate = line({ metadata: { quantity_nature: "estimated" } });
    const review = targetedReviewLines([includedWeld, includedEstimate], 0.5, "C");
    expect(review.lines.map((entry) => entry.item.id)).toEqual([includedWeld.id]);
  });

  it("lists exactly the guard's rejected then uncertain lines", () => {
    const rejected = line({ rule_results: [rule({})] });
    const uncertain = line({ confidence: 0.6 });
    const excluded = line({ rule_results: [rule({})], is_excluded: true });
    const settledByV = line({ rule_results: [rule({})], is_verified: true });
    const toEnter = line({ rule_results: [rule({ rule: "non_observable", code: "NON_OBSERVABLE_TO_ENTER", acceptable: false })], is_verified: true });
    const stale = line({ rules_stale: true });
    const clean = line();
    const lowNoProof = line({ confidence: 0.3, evidence: null });
    const items = [uncertain, rejected, excluded, settledByV, toEnter, stale, clean, lowNoProof];

    const review = targetedReviewLines(items, 0.5, "C");
    expect(review.lines.map((entry) => [entry.item.id, entry.tier])).toEqual([
      [stale.id, "rejected"], [lowNoProof.id, "rejected"], [uncertain.id, "uncertain"],
      [rejected.id, "uncertain"],
    ]);
    expect(review.lines.find((entry) => entry.item.id === toEnter.id)).toBeUndefined();
    expect(review.lines.find((entry) => entry.item.id === lowNoProof.id)?.reasons).toEqual(["missing_evidence"]);
    expect(review.guard.passed).toBe(false);
  });

  // A doubt of the drawing check opens its line, which is most often one that nobody chose yet. Ways it fails: the line is not listed and
  // another one takes the focus; every line that is only proposed comes with it; a line somebody excluded comes back.
  it("lists the line opened from a doubt, included or only proposed, and no other for it", () => {
    const vector = { is_excluded: true, metadata: { vector: { kind: "network" } }, exclusion_reason: "Lecture vectorielle : à comparer à la lecture du plan, non appliquée par défaut." };
    const [uncertain, proposed, other, clean, excluded] = [line({ confidence: 0.6 }), line(vector), line(vector), line(), line({ is_excluded: true, exclusion_reason: "Hors lot." })];
    const listed = (openedId?: string) => targetedReviewLines([uncertain, proposed, other, clean, excluded], 0.5, "C", [], openedId).lines.map(({ item, tier }) => [item.id, tier]);
    expect(listed()).toEqual([[uncertain.id, "uncertain"]]);
    for (const { id } of [proposed, clean]) expect(listed(id)).toEqual([[uncertain.id, "uncertain"], [id, "uncertain"]]);
    for (const { id } of [uncertain, excluded]) expect(listed(id)).toEqual(listed());
  });
});

describe("acceptanceOf", () => {
  it("lets V settle an acceptable failure or an uncertain line", () => {
    expect(acceptanceOf(line({ rule_results: [rule({})] }), "C")).toEqual({ enabled: true, reason: null });
    expect(acceptanceOf(line({ confidence: 0.6 }), "C")).toEqual({ enabled: true, reason: null });
  });

  it("never offers V for a quantity to enter, nor for results to compute again", () => {
    const toEnter = acceptanceOf(line({ rule_results: [rule({ rule: "non_observable", code: "NON_OBSERVABLE_TO_ENTER", acceptable: false })] }), "B");
    expect(toEnter.enabled).toBe(false);
    expect(toEnter.reason).toMatch(/saisi/);
    const stale = acceptanceOf(line({ rules_stale: true }), "B");
    expect(stale.enabled).toBe(false);
    expect(stale.reason).toMatch(/recalcul/);
  });

  // TI-686 H17: V on a line that also has a quantity to enter is refused by the server (TAKEOFF_RULE_NOT_ACCEPTABLE): the
  // review never offers it, and says to enter the quantity first.
  it("never offers V on a line that also has a quantity to enter, even for its acceptable failures", () => {
    const both = acceptanceOf(line({ rule_results: [rule({}), rule({ rule: "non_observable", code: "NON_OBSERVABLE_TO_ENTER",
      acceptable: false })] }), "B");
    expect(both.enabled).toBe(false);
    expect(both.reason).toBe("Une quantité à saisir ne s’accepte pas : saisissez-la (Q, puis Entrée).");
  });

  it("refuses V on a level C line without its localized proof, as the server does", () => {
    const noProof = acceptanceOf(line({ rule_results: [rule({})], evidence: "  " }), "C");
    expect(noProof).toEqual({ enabled: false, reason: "Ajoutez une preuve avant de valider cet item." });
    expect(acceptanceOf(line({ rule_results: [rule({})], evidence: null }), "B").enabled).toBe(true);
  });

  it("never offers V on results to compute again, even with an acceptable failure", () => {
    const stale = acceptanceOf(line({ rules_stale: true, rule_results: [rule({})] }), "B");
    expect(stale.enabled).toBe(false);
    expect(stale.reason).toMatch(/recalcul/);
  });

  it("does not accept a line already verified again", () => {
    expect(acceptanceOf(line({ is_verified: true, rule_results: [rule({ rule: "non_observable", code: "NON_OBSERVABLE_TO_ENTER", acceptable: false })] }), "C").enabled)
      .toBe(false);
  });

  // TI-686: the only way past a blocked material is the admin override at apply time, with a coded reason and a written
  // justification per line (D10); the forced line then enters the estimate as an internal provision. No reserve or
  // variant exists yet (the reserve is TI-682's): the reason must not promise one.
  it("names the admin override with a coded reason and a written justification as the only way past a blocked material", () => {
    const blocked = acceptanceOf(line({ rule_results: [rule({ code: "DN_NETWORK_MATERIAL_BLOCKED", acceptable: false,
      reason: "Multicouche en gaz : interdit." })] }), "B");
    expect(blocked.enabled).toBe(false);
    expect(blocked.reason).toBe("Matériau bloqué : corrigez la ligne. Sinon, seul un administrateur peut forcer l’application, "
      + "avec un motif codé et une justification écrite ; la ligne entre alors au devis comme provision interne.");
    expect(blocked.reason).not.toMatch(/réserve|variante/);
  });
});

describe("zoneOverlapGuidance", () => {
  it("removes the length a pair still counts twice from this line", () => {
    const guidance = zoneOverlapGuidance(line({ quantity: 5, rule_results: [duplicate({ overlap_m: 1, partners: [partner()] })] }));
    expect(guidance).toMatchObject({ kind: "pair", overlap_m: 1, reduce_to: 4, remove_line: false, partners: [partner()] });
  });

  it("rounds the reduction to the stored thousandth and never below it", () => {
    expect(zoneOverlapGuidance(line({ quantity: 5.0004, rule_results: [duplicate({ overlap_m: 1.0001, partners: [partner()] })] })))
      .toMatchObject({ reduce_to: 4 });
    expect(zoneOverlapGuidance(line({ quantity: 1, rule_results: [duplicate({ overlap_m: 1, partners: [partner()] })] })))
      .toMatchObject({ kind: "pair", reduce_to: null, remove_line: true });
    expect(zoneOverlapGuidance(line({ quantity: 0.8, rule_results: [duplicate({ overlap_m: 1, partners: [partner()] })] })))
      .toMatchObject({ reduce_to: null, remove_line: true });
  });

  it("never offers a reduction in a group: it removes a line entirely drawn by the others, or leaves V", () => {
    const measured = { rule_inputs: { version: 1, source: "vector", kind: "network", network: "EF", material: "inox", dn: "DN 22",
      non_observable: null, model_quantity: 3 } };
    const entire = zoneOverlapGuidance(line({ quantity: 3, metadata: measured,
      rule_results: [duplicate({ overlap_m: 2.995, group_size: 3, partners: [partner(), partner({ zone: "Z3", overlap_m: 2 })] })] }));
    expect(entire).toMatchObject({ kind: "group", group_size: 3, reduce_to: null, remove_line: true });
    // Reduced by hand to the shared length: the group still decides on the measured line, never on its quantity.
    const partial = zoneOverlapGuidance(line({ quantity: 1, metadata: measured,
      rule_results: [duplicate({ overlap_m: 1, group_size: 4, partners: [partner()] })] }));
    expect(partial).toMatchObject({ kind: "group", group_size: 4, reduce_to: null, remove_line: false, own_m: 2 });
  });

  it("offers no guided decision on results to compute again", () => {
    const pair = zoneOverlapGuidance(line({ quantity: 5, rules_stale: true, rule_results: [duplicate({ overlap_m: 1, partners: [partner()] })] }));
    expect(pair).toMatchObject({ kind: "pair", stale: true, reduce_to: null, remove_line: false });
    const entire = zoneOverlapGuidance(line({ quantity: 1, rules_stale: true, rule_results: [duplicate({ overlap_m: 1, partners: [partner()] })] }));
    expect(entire).toMatchObject({ stale: true, reduce_to: null, remove_line: false });
  });

  it("only guides whole-line exclusion for a stored quantity after the pair has been checked", () => {
    const guidance = (uncertain?: boolean) => zoneOverlapGuidance({ ...line({ quantity: 1,
      rule_results: [duplicate({ overlap_m: 1, partners: [partner()], duplicate_reduction_uncertain: uncertain })] }), quantity_reductions: [] });
    expect([guidance()?.remove_line, guidance(true)?.remove_line, guidance(false)?.remove_line]).toEqual([false, false, true]);
  });

  it("removes the length counted twice from the measured line when its quantity is above it", () => {
    const measured = { rule_inputs: { version: 1, source: "vector", kind: "network", network: "EF", material: "inox", dn: "DN 22",
      non_observable: null, model_quantity: 10 } };
    expect(zoneOverlapGuidance(line({ quantity: 12, metadata: measured, rule_results: [duplicate({ overlap_m: 3, partners: [partner()] })] })))
      .toMatchObject({ kind: "pair", reduce_to: 7 });
  });

  it("reads a pair settled, registered nowhere, or no duplicate at all", () => {
    expect(zoneOverlapGuidance(line({ rule_results: [rule({ rule: "zone_overlap", status: "pass", code: "ZONE_OVERLAP_RESOLVED",
      details: { partners: [partner({ resolved: true })] } })] }))).toMatchObject({ kind: "resolved", partners: [partner({ resolved: true })] });
    expect(zoneOverlapGuidance(line({ rule_results: [rule({ rule: "zone_overlap", code: "ZONE_OVERLAP_UNREGISTERED", details: { level: "R+1" } })] })))
      .toMatchObject({ kind: "unregistered", reduce_to: null, remove_line: false });
    expect(zoneOverlapGuidance(line({ rule_results: [rule({})] }))).toBeNull();
  });

  // TI-684: the reason is stored with the exclusion. « Entièrement en double » is false of a copy read differently: the
  // rule cannot tell which of the two readings is the wrong one.
  it("proposes an exclusion reason that never calls a copy read differently a plain duplicate", () => {
    const entire = (partners: Array<ReturnType<typeof partner>>) => zoneOverlapGuidance(line({ quantity: 1,
      rule_results: [duplicate({ overlap_m: 1, partners })] })) as NonNullable<ReturnType<typeof zoneOverlapGuidance>>;
    expect(duplicateExclusionReason(entire([partner()]))).toBe("Entièrement en double : tronçon déjà compté par « EF Inox 316L DN 22 » (Z2).");
    expect(duplicateExclusionReason(entire([partner({ designation: "EF Inox 316L DN 28", differs: ["dn"] })])))
      .toBe("Tronçon déjà compté par « EF Inox 316L DN 28 » (Z2), lu autrement (diamètre) : la lecture de cette ligne est écartée.");
    expect(duplicateExclusionReason(entire([partner({ designation: "ECS Inox 316L DN 28", differs: ["network", "dn"] })])))
      .toMatch(/lu autrement \(réseau, diamètre\)/);
  });

  // TI-684, enlarged plans (written before the code): an overview's line that yields to two enlarged plans is no group.
  it("offers an overview's line the reduction by what the enlarged plans draw of it, or its removal, and says why", () => {
    const zones = [partner({ item_id: "z1", zone: "Z1", overlap_m: 30, plan: "enlarged" }), partner({ item_id: "z2", zone: "Z2", overlap_m: 30, plan: "enlarged" })];
    const yielding = (quantity: number, overlap_m: number) => zoneOverlapGuidance(line({ quantity,
      rule_results: [duplicate({ overlap_m, partners: zones })] })) as NonNullable<ReturnType<typeof zoneOverlapGuidance>>;
    expect(yielding(70, 60)).toMatchObject({ kind: "pair", overlap_m: 60, reduce_to: 10, remove_line: false, group_size: null });
    const entire = yielding(60, 60);
    expect(entire).toMatchObject({ kind: "pair", reduce_to: null, remove_line: true });
    expect(duplicateExclusionReason(entire))
      .toBe("Entièrement en double : tronçon déjà compté par le plan agrandi, « EF Inox 316L DN 22 » (Z1), « EF Inox 316L DN 22 » (Z2).");
    expect(duplicateExclusionReason({ ...entire, partners: [partner({ designation: "EF Inox 316L DN 28", differs: ["dn"], plan: "enlarged" })] }))
      .toBe("Tronçon déjà compté par le plan agrandi, « EF Inox 316L DN 28 » (Z2), lu autrement (diamètre) : la lecture de cette ligne est écartée.");
  });

  it("offers the enlarged plan's line no correction of its own while only the overview's copy is open", () => {
    const overviewCopy = [partner({ overlap_m: 3, plan: "overview" })];
    expect(zoneOverlapGuidance(line({ quantity: 5, rule_results: [duplicate({ overlap_m: 3, partners: overviewCopy })] })))
      .toMatchObject({ kind: "pair", overlap_m: 3, reduce_to: null, remove_line: false });
    expect(zoneOverlapGuidance(line({ quantity: 3, rule_results: [duplicate({ overlap_m: 3, partners: overviewCopy })] })))
      .toMatchObject({ kind: "pair", reduce_to: null, remove_line: false });
    // With a peer still open, the pair with the peer is the line's to settle as before.
    expect(zoneOverlapGuidance(line({ quantity: 5, rule_results: [duplicate({ overlap_m: 1, partners: [partner({ overlap_m: 1 }), ...overviewCopy] })] })))
      .toMatchObject({ kind: "pair", overlap_m: 1, reduce_to: 4, remove_line: false });
  });
});

describe("an air duct's length in the targeted review (air ducts, lot 1)", () => {
  it("is never accepted, and says why", () => {
    const duct = line({ is_excluded: true, exclusion_reason: AIR_DUCT_EXCLUSION_REASON, is_verified: false,
      metadata: { category: AIR_DUCT_CATEGORY, vector: { schema_version: 1, kind: "network", key: "k" } } });
    expect(acceptanceOf(duct, "C")).toEqual({ enabled: false, reason: AIR_DUCT_EVIDENCE_PATCH_ERROR });
  });
});
