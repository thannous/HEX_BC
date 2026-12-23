import { describe, expect, it } from "vitest";

import type { TakeoffRuleResult } from "@/lib/takeoff/rules/types";
import {
  openSendDuplicates,
  orphanedSendDuplicates,
  sendCountedReadings,
  sendDuplicateScope,
  settledSendDuplicates,
  type SendDuplicateItem,
  type SendOtherLine,
} from "@/lib/takeoff/send-duplicates";

// « Compter une seule fois »: which lines one gesture may settle when a takeoff is sent. Ways it fails: a length removed
// although no line of the estimate counts it (its other copy not sent, excluded, deleted from the estimate, or held by
// another estimate than the one chosen), or removed from both copies; a pair that is no plain duplicate settled with the
// others (read differently, a group, an enlarged plan, a quantity corrected by hand); a duplicate someone accepted or a
// quantity entered changed under them; what the review decided put back with the gesture. Fictional ids and quantities only.
// Review of #1671, written before the fix: a length removed for a line of the estimate the same send replaces or removes,
// or whose quantity was changed by hand; and a line already sent left alone, unsaid, once the line it gave way to is replaced.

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
  ({ jobId: JOB, sent: new Set(sent), inEstimate: new Set(inEstimate), replaced: new Set<string>() });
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

/** A line of the takeoff already sent, 3 m measured unless told. */
const other = (n: number, overrides: Partial<SendOtherLine> = {}): SendOtherLine => ({ id: id(n), job_id: SENT_JOB, designation: `Ligne ${n}`, unit: "ml", quantity: 3,
  is_excluded: false, quantity_reductions: [], rule_results: [], ...overrides });
type Decision = Parameters<typeof sendDuplicateScope>[0]["decisions"][number];
type Decided = Omit<Decision["lines"][number], "estimate_item_id" | "expected_updated_at"> & { line: number };
/** One page of the estimate decided, its lines by number; `pairs`: the new line that feeds each. */
const decision = (lines: Decided[], pairs: Array<[number, number]> = []): Decision => ({
  document: { plan_file_id: null, content_hash: null, logical_document_id: null, file_name: "Z1.pdf" }, source_page: 1, earlier_job_ids: [SENT_JOB],
  decision: "replace", reason_code: null, note: null,
  lines: lines.map(({ line: n, ...entry }) => ({ ...entry, estimate_item_id: id(n), expected_updated_at: "2026-12-01T00:00:00Z" })),
  pairs: pairs.map(([item, target]) => ({ takeoff_item_id: id(item), estimate_item_id: id(target) })) });

describe("sendCountedReadings", () => {
  const estimate = (source_job_id: string | null, source_metadata: unknown, line = 90) =>
    ({ id: id(line), title: "Ligne", quantity: 3, unit_code: "m", description: null, source_job_id, source_metadata });
  const countedBy = (estimateLines: ReturnType<typeof estimate>[], decisions: Decision[] = []) =>
    sendCountedReadings({ sent: [id(1)], estimateLines, decisions });
  const counts = (...estimateLines: ReturnType<typeof estimate>[]) => [1, 2, 11, 12].map((n) => countedBy(estimateLines)
    .counts({ id: id(n), job_id: n < 10 ? JOB : SENT_JOB, designation: `Ligne ${n}` }));

  it("counts the lines sent and those the estimate names, whatever their quantity became", () => {
    expect(counts()).toEqual([true, false, false, false]);
    expect(counts({ ...estimate(SENT_JOB, { takeoff_item_id: id(11) }), quantity: 40 })).toEqual([true, false, true, false]);
  });

  it("counts the whole takeoff of a line that names no source, and the lines of its name when it comes from none", () => {
    expect(counts(estimate(SENT_JOB, null))).toEqual([true, false, true, true]);
    expect(counts(estimate(null, null))).toEqual([true, false, false, false]);
    expect(counts({ ...estimate(null, null), title: " ligne 12" })).toEqual([true, false, false, true]);
  });

  it("no longer counts a line this send takes out, unless another line of the estimate keeps it", () => {
    const [first, copy] = [estimate(SENT_JOB, { takeoff_item_id: id(11) }), estimate(SENT_JOB, { takeoff_item_id: id(11) }, 91)];
    const update = { take: null, action: "update" as const, item_ids: [id(11)] };
    const of = (estimateLines: ReturnType<typeof estimate>[], ...lines: Decided[]) => {
      const counted = countedBy(estimateLines, [decision(lines)]);
      return [counted.counts({ id: id(11), job_id: SENT_JOB, designation: "Ligne 11" }), [...counted.replaced]];
    };
    expect(of([first], { line: 90, ...update })).toEqual([false, [id(11)]]);
    expect(of([first, copy], { line: 90, ...update }, { line: 91, ...update })).toEqual([false, [id(11)]]);
    expect(of([first, copy], { line: 90, ...update }, { line: 91, ...update, action: "keep" })).toEqual([true, []]);
    expect(of([first, copy], { line: 90, ...update })).toEqual([true, []]);
  });
});

describe("sendDuplicateScope", () => {
  /** An estimate line that holds these takeoff lines, equal lengths grouped. */
  const held = (quantity: number, ...items: number[]) => ({ quantity, unit_code: "m", description: null, source_job_id: SENT_JOB,
    source_metadata: { takeoff_item_id: id(items[0]), takeoff_length_rounding: { job_id: SENT_JOB, item_ids: items.map(id) } } });
  const counted = (estimateLines: ReturnType<typeof held>[], decisions: Decision[] = []) =>
    [...sendDuplicateScope({ jobId: JOB, sent: [], estimateLines, others: [other(11), other(12, { quantity: 2.4 })], decisions }).inEstimate];

  it("counts the lines the estimate holds as measured, rounded up once to the metre", () => {
    expect(counted([held(6, 11, 12)])).toEqual([id(11), id(12)]);
    expect(counted([held(3, 11), held(2.4, 12)])).toEqual([id(11), id(12)]);
  });

  it("counts none whose quantity was changed by hand", () => {
    expect(counted([held(2, 11), held(3, 12)])).toEqual([id(12)]);
    expect(counted([held(5, 11, 12)])).toEqual([]);
  });

  it("counts what this send leaves there: not what it updates or removes, but what it keeps, page by page", () => {
    const line = { line: 90, take: null };
    expect(counted([held(3, 11)], [decision([{ ...line, action: "update", item_ids: [id(11)] }])])).toEqual([]);
    expect(counted([held(3, 11)], [decision([{ ...line, action: "remove", item_ids: [id(11)] }])])).toEqual([]);
    expect(counted([held(3, 11)], [decision([{ ...line, action: "keep", item_ids: [id(11)] }])])).toEqual([id(11)]);
    // One line grouping two sheets, one of them read again: the other sheet's length stays.
    expect(counted([held(6, 11, 12)], [decision([{ ...line, action: "update", item_ids: [id(11)] }])])).toEqual([id(12)]);
  });

  it("does not count a line of this takeoff that feeds a quantity the estimator keeps as typed", () => {
    const longer = line(1, { rule_results: duplicateOf(2, 4, { job: JOB }) });
    const shorter = line(2, { quantity: 4, rule_results: duplicateOf(1, 4, { job: JOB }) });
    const offered = (take: "new" | "keep_mine") => openSendDuplicates([longer, shorter], sendDuplicateScope({ jobId: JOB, sent: [id(1), id(2)],
      estimateLines: [], others: [], decisions: [decision([{ line: 90, action: "update", take, item_ids: [id(11)] }], [[2, 90]])] }));
    expect(offered("new")).toHaveLength(1);
    expect(offered("keep_mine")).toEqual([]);
  });
});

describe("orphanedSendDuplicates", () => {
  const gave = { ...target(11), removed_mm: 1000, at_send: "reduced" };
  const partner = (n: number, overlap_m: number, zone: string | null = "Z1") => ({ item_id: id(n), job_id: n < 10 ? JOB : SENT_JOB, zone,
    designation: `Ligne ${n}`, overlap_m, resolved: false });
  const drawnBy = (...partners: ReturnType<typeof partner>[]): TakeoffRuleResult[] => [{ ...duplicateOf(11, 1)[0], details: { partners } }];
  /** The line 21 gave 1 m to the line 11, which this send replaces by its line 1. */
  const orphans = (gone: SendOtherLine, scope = {}) => orphanedSendDuplicates([gone, other(22, { job_id: SENT_JOB })],
    { jobId: JOB, sent: new Set([id(1)]), inEstimate: new Set([id(21), id(22)]), replaced: new Set([id(11)]), ...scope });

  it("names a line sent that gave its length to a line this send replaces, once nothing draws it", () => {
    const reduced = other(21, { quantity: 2, quantity_reductions: [gave], rule_results: drawnBy(partner(11, 1)) });
    expect(orphans(reduced)).toEqual([{ item_id: id(21), designation: "Ligne 21", unit: "ml", length: 1, other: "« Ligne 11 » (Z1)" }]);
    // Reduced one by one at the review: the same length is lost. Set aside whole at the send: so is the line.
    expect(orphans({ ...reduced, quantity_reductions: [{ ...gave, at_send: undefined }] })).toMatchObject([{ length: 1 }]);
    const aside = other(21, { is_excluded: true, quantity_reductions: [{ ...gave, removed_mm: 3000, at_send: "set_aside" }],
      rule_results: drawnBy(partner(11, 3)) });
    expect(orphans(aside, { inEstimate: new Set([id(22)]) })).toMatchObject([{ length: 3 }]);
    // The new reading draws a part of it: the rest is missing.
    expect(orphans({ ...reduced, rule_results: drawnBy(partner(11, 1), partner(1, 0.4)) })).toMatchObject([{ length: 0.6 }]);
  });

  it("says nothing while the length is counted, or when the line itself left the estimate", () => {
    const reduced = other(21, { quantity: 2, quantity_reductions: [gave], rule_results: drawnBy(partner(11, 1), partner(1, 1)) });
    expect(orphans(reduced)).toEqual([]);
    const alone = { ...reduced, rule_results: drawnBy(partner(11, 1)) };
    expect(orphans(alone, { replaced: new Set() })).toEqual([]);
    expect(orphans(alone, { inEstimate: new Set() })).toEqual([]);
    expect(orphans({ ...alone, is_excluded: true })).toEqual([]);
  });

  // Second review of #1671: the sheet that counted the band revised twice, and a third sheet along the same run.
  it("follows the sheet that counts the length through its readings, and no other sheet", () => {
    const reduced = (...partners: ReturnType<typeof partner>[]) =>
      other(21, { quantity: 2, quantity_reductions: [gave], rule_results: drawnBy(partner(11, 1), ...partners) });
    // The line named left the estimate with a first revision, line 12; this send replaces that one.
    const again = { replaced: new Set([id(12)]) };
    expect(orphans(reduced(partner(12, 1)), again)).toMatchObject([{ length: 1 }]);
    expect(orphans(reduced(partner(12, 1), partner(1, 1)), again)).toEqual([]);
    // Another sheet of the estimate, met at the other end of the run, counts its own band only.
    const inEstimate = new Set([id(21), id(22), id(31)]);
    expect(orphans(reduced(partner(31, 1, "Z3")), { inEstimate })).toMatchObject([{ length: 1 }]);
    // That other sheet replaced: the revision that counts the length is still there.
    expect(orphans(reduced(partner(12, 1), partner(31, 1, "Z3")), { inEstimate: new Set([id(21), id(12)]), replaced: new Set([id(31)]) })).toEqual([]);
    // A length given to each end: the one still counted does not hide the other.
    const both = { ...reduced(partner(31, 1, "Z3")), quantity_reductions: [gave, { ...gave, partner_item_id: id(31) }] };
    expect(orphans(both, { inEstimate })).toMatchObject([{ length: 1, other: "« Ligne 11 » (Z1)" }]);
    // Sheets without a name: the new reading is known by the send alone.
    const unnamed = (...partners: ReturnType<typeof partner>[]) => ({ ...reduced(), rule_results: drawnBy(partner(11, 1, null), ...partners) });
    expect(orphans(unnamed())).toMatchObject([{ length: 1 }]);
    expect(orphans(unnamed(partner(1, 1, null)))).toEqual([]);
  });

  it("says nothing of a line set aside once its own sheet is read again, nor of a few centimetres", () => {
    const aside = other(21, { is_excluded: true, quantity_reductions: [{ ...gave, removed_mm: 1500, at_send: "set_aside" }],
      rule_results: drawnBy(partner(11, 1.5)) });
    expect(orphans(aside)).toMatchObject([{ length: 1.5 }]);
    expect(orphans(aside, { inEstimate: new Set([id(41)]) })).toEqual([]);
    expect(orphans(other(21, { quantity: 2, quantity_reductions: [gave], rule_results: drawnBy(partner(11, 1), partner(1, 0.97)) }))).toEqual([]);
  });
});
