import { describe, expect, it } from "vitest";

import type { TakeoffRuleResult } from "@/lib/takeoff/rules/types";
import { openSendDuplicates, settledSendDuplicates, type SendDuplicateItem } from "@/lib/takeoff/send-duplicates";

// « Compter une seule fois »: which lines one gesture may settle when a takeoff is sent. Ways it fails: a length removed
// although no line of the estimate counts it (its other copy not sent, excluded, deleted from the estimate, or held by
// another estimate than the one chosen), or removed from both copies; a pair that is no plain duplicate settled with the
// others (read differently, a group, an enlarged plan, a quantity corrected by hand); a duplicate someone accepted or a
// quantity entered changed under them; what the review decided put back with the gesture. Fictional ids and quantities only.

const JOB = "40000000-0000-4000-8000-000000000001";
const SENT_JOB = "40000000-0000-4000-8000-000000000002";
const id = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const target = (partner: number) => ({ reason: "duplicate" as const, partner_item_id: id(partner), geometry_key: "a".repeat(64) });

function line(n: number, overrides: Partial<SendDuplicateItem> = {}): SendDuplicateItem {
  return { id: id(n), designation: `Ligne ${n}`, unit: "ml", quantity: 10, updated_at: "2026-12-01T00:00:00Z", confidence: 0.9,
    evidence: "Plan", source_page: 1, is_verified: false, is_excluded: false, quantity_entry_category: null,
    metadata: {}, quantity_reductions: [], rule_results: [], rules_stale: false, ...overrides };
}

/** The controls' result of a line drawn again by another one, on `overlap` metres. */
function duplicateOf(partner: number, overlap: number, options: { job?: string; details?: object; partner?: object } = {}): TakeoffRuleResult[] {
  return [{ rule: "zone_overlap", status: "fail", code: "ZONE_OVERLAP_DUPLICATE", version: 101, acceptable: true, reason: "Doublon.",
    details: { overlap_m: overlap, duplicate_reduction_uncertain: false, reduction_target: target(partner),
      partners: [{ item_id: id(partner), job_id: options.job ?? SENT_JOB, zone: "Z1", designation: `Ligne ${partner}`, overlap_m: overlap,
        resolved: false, ...options.partner }], ...options.details } } as TakeoffRuleResult];
}

/** An estimate that holds the lines 11 and 12 of the other sheet. */
const scopeOf = (items: SendDuplicateItem[], sent = items.map((item) => item.id), inEstimate = [id(11), id(12)]) =>
  ({ jobId: JOB, sent: new Set(sent), inEstimate: new Set(inEstimate) });
const open = (items: SendDuplicateItem[], sent?: string[]) => openSendDuplicates(items, scopeOf(items, sent));

describe("openSendDuplicates", () => {
  it("shortens the line of the shared length, and sets aside a line drawn whole on the other sheet", () => {
    expect(open([line(1, { rule_results: duplicateOf(11, 3) }), line(2, { quantity: 4, rule_results: duplicateOf(12, 4) }), line(3)])).toEqual([
      { item_id: id(1), designation: "Ligne 1", unit: "ml", quantity: 10, keeps: 7, other: "« Ligne 11 » (Z1)", target: target(11),
        exclusion_reason: null },
      { item_id: id(2), designation: "Ligne 2", unit: "ml", quantity: 4, keeps: null, other: "« Ligne 12 » (Z1)", target: target(12),
        exclusion_reason: "Entièrement en double : tronçon déjà compté par « Ligne 12 » (Z1)." },
    ]);
  });

  it("removes nothing for a line the estimate does not hold: read but not sent yet, or deleted from it since", () => {
    expect(open([line(1, { rule_results: duplicateOf(13, 3) })])).toEqual([]);
  });

  it("settles a pair of this takeoff once, on the longer line, and only while both are sent", () => {
    const longer = line(1, { rule_results: duplicateOf(2, 4, { job: JOB }) });
    const shorter = line(2, { quantity: 4, rule_results: duplicateOf(1, 4, { job: JOB }) });
    expect(open([shorter, longer]).map((entry) => [entry.item_id, entry.keeps])).toEqual([[id(1), 6]]);
    expect(open([shorter, longer], [id(1)])).toEqual([]);
    expect(open([{ ...shorter, is_verified: true }, longer])).toEqual([]);
  });

  it("leaves to the review what is no plain duplicate, and what someone decided", () => {
    const pair = duplicateOf(11, 3);
    expect(open([
      line(1, { rule_results: duplicateOf(11, 3, { partner: { differs: ["dn"] } }) }),
      line(2, { rule_results: duplicateOf(11, 3, { partner: { plan: "enlarged" } }) }),
      line(3, { rule_results: duplicateOf(11, 3, { details: { group_size: 3 } }) }),
      line(4, { rule_results: duplicateOf(11, 3, { details: { duplicate_reduction_uncertain: true } }) }),
      line(5, { rule_results: pair, rules_stale: true }),
      line(6, { rule_results: pair, is_verified: true }),
      line(7, { rule_results: pair, is_excluded: true }),
      line(8, { rule_results: pair, quantity_entry_category: "entered" }),
    ])).toEqual([]);
  });
});

describe("settledSendDuplicates", () => {
  const taken = (partner: number, removed_mm: number, at_send: "reduced" | "set_aside") => ({ ...target(partner), removed_mm, at_send });
  const coverage = { reason: "coverage", detail_page_id: id(90), geometry_key: "b".repeat(64), removed_mm: 1500 };
  const settled = (items: SendDuplicateItem[], scope: ReturnType<typeof scopeOf> | null = scopeOf(items)) =>
    settledSendDuplicates(items, scope).map((entry) => [entry.item_id, entry.quantity, entry.restores, entry.counted]);

  it("gives back what the gesture took, and nothing the review decided", () => {
    expect(settled([
      line(1, { quantity: 5.5, quantity_reductions: [taken(11, 3000, "reduced"), coverage] }),
      line(2, { is_excluded: true, quantity_reductions: [taken(12, 10_000, "set_aside")] }),
      // Decided one by one at the review: a line excluded, a reduction, a line the gesture reduced excluded after it.
      line(3, { is_excluded: true }),
      line(4, { quantity: 7, quantity_reductions: [{ ...target(11), removed_mm: 3000 }] }),
      line(5, { is_excluded: true, quantity: 7, quantity_reductions: [taken(11, 3000, "reduced")] }),
      line(6),
    ])).toEqual([[id(1), 5.5, 8.5, true], [id(2), 10, null, true]]);
  });

  it("says when the estimate chosen does not count the other line, whether it was reduced or set aside", () => {
    const items = [line(1, { quantity: 7, quantity_reductions: [taken(11, 3000, "reduced")] }),
      line(2, { is_excluded: true, quantity_reductions: [taken(12, 10_000, "set_aside")] })];
    expect(settled(items, scopeOf(items, [id(1)], [id(12)]))).toEqual([[id(1), 7, 10, false], [id(2), 10, null, true]]);
    expect(settled(items, scopeOf(items, [id(1)], []))).toEqual([[id(1), 7, 10, false], [id(2), 10, null, false]]);
    // No estimate chosen yet: nothing is said of it.
    expect(settled(items, null)).toEqual([[id(1), 7, 10, true], [id(2), 10, null, true]]);
  });

  it("counts a line of this takeoff only while it is sent", () => {
    const longer = line(1, { quantity: 6, quantity_reductions: [taken(2, 4000, "reduced")] });
    expect(settled([longer, line(2)])).toEqual([[id(1), 6, 10, true]]);
    expect(settled([longer, line(2, { is_excluded: true })], scopeOf([longer]))).toEqual([[id(1), 6, 10, false]]);
  });
});
