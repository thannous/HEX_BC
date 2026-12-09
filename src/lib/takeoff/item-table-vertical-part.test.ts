import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildItemLines,
  checkItemReviewTargets,
  freezeItemSelection,
  itemPlansRetained,
  type ItemAnswerView,
  type ItemEntryView,
  type ItemReadingInput,
  type ItemTablePoste,
  type ItemTableRow,
  type ItemVerticalPart,
} from "./item-table";

// The poste's total with its vertical part (lot 2c): plan parts plus the vertical part in the affaire's scope, plan parts
// alone in a plan's scope. The vectors are the pgTAP suite's (the acceptance's gap check runs the same arithmetic under
// lock), read in its file.
const PGTAP = path.join(process.cwd(), "supabase/tests/database/takeoff-item-vertical-part-total.test.sql");

type Vector = {
  /** The poste's unit: « ml » when absent, none when empty. */
  position: number; label: string; scope: "affaire" | "plan"; expected?: string; reference: number;
  plans: Array<{ quantity: number | null; unit: string; decision: "none" | "accepted" | "set_aside" }>;
  vertical: { quantity: number; unit: string }; whole: { quantity: number; unit: string; included: boolean } | null;
  complete: boolean; retained: number | null; prospect: number | null; review: boolean | null; sql: boolean;
};

function vectors(): Vector[] {
  const sql = fs.readFileSync(PGTAP, "utf8");
  const start = sql.indexOf("$vectors$[") + "$vectors$".length;
  return JSON.parse(sql.slice(start, sql.indexOf("]$vectors$", start) + 1)) as Vector[];
}

const at = "2026-12-09T08:00:00.000Z";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export function verticalPart(extra: Partial<ItemVerticalPart> = {}): ItemVerticalPart {
  return { id: id(900), revision: 1, active: true, measure: "length", quantity: 2, unit: "ml", scope: { kind: "all" },
    lines: [{ nature: "EU", materialKey: "pvc", diameterKey: "ø:100", material: "PVC", diameter: "Ø100" }], verticals: 4,
    leftOut: 0, registerRevision: 3, stackRevision: 2, listRevision: 1, setBy: id(1), setAt: at, ...extra };
}

function reading(index: number, plan: Vector["plans"][number]): ItemReadingInput {
  const base = { itemId: "poste", planKey: `plan-${index}`, planName: `Plan ${index}`, location: null, entry: null, sent: false,
    attempt: null };
  if (plan.quantity === null) return { ...base, unit: "queued", reading: "in_flight", answer: null, decision: null, decisionRevision: 0 };
  const accepted = plan.decision === "accepted";
  const answer: ItemAnswerView = { answerId: id(100 + index), revision: "digest", jobId: "job", outcome: "measured",
    quantity: { quantity: plan.quantity, unit: plan.unit }, reasonCode: null, reasonText: null, searchedPages: [1],
    unreadablePages: [], candidate: null, anomalies: [], readAt: at,
    observations: [{ observationId: `obs-${index}`, role: "contribution", quantity: plan.quantity, unit: plan.unit, page: 1,
      evidence: "repères", confidence: 0.9, method: "symbol_count", takeoffItemId: `row-${index}`,
      row: { quantity: plan.quantity, unit: plan.unit, isVerified: accepted, isExcluded: false } }] };
  const decision = plan.decision === "none" ? null : plan.decision === "accepted"
    ? { kind: "accepted" as const, revision: 1, actorId: id(1), at }
    : { kind: "set_aside" as const, revision: 1, reason: "duplicate" as const, note: null, actorId: id(1), at };
  return { ...base, unit: "succeeded", reading: "answered", answer, decision, decisionRevision: decision?.revision ?? 0 };
}

function rowOf(vector: Vector, part: ItemVerticalPart | null = verticalPart(vector.vertical)): ItemTableRow {
  const item: ItemTablePoste = { id: "poste", position: 0, label: "Chute EU",
    expectedUnit: vector.expected === undefined ? "ml" : vector.expected || null, sectionPath: [],
    referenceQuantity: vector.reference, dpgfReference: "1.1", origin: "dpgf" };
  const readings = vector.plans.map((plan, index) => reading(index, plan));
  const answered = readings.filter(({ reading }) => reading === "answered").length;
  const inFlight = readings.length - answered;
  const entry: ItemEntryView | null = vector.whole && vector.scope === "affaire" ? { itemId: "poste", scope: "affaire", planKey: null,
    revision: 1, quantity: vector.whole.quantity, unit: vector.whole.unit, category: vector.whole.included ? "site_survey" : "hypothesis",
    note: vector.whole.included ? null : "Hypothèse fictive de toute l’affaire.", included: vector.whole.included, actorId: id(1), at,
    previous: null } : null;
  const state = !readings.length ? "to_measure" : inFlight ? "reading" : "measured";
  return { item, state, decision: entry ? "entered" : "pending", readings, entry,
    coverage: { expected: readings.length, answered, inFlight, ended: 0 }, verticalPart: part };
}

const lineOf = (vector: Vector, part?: ItemVerticalPart | null) =>
  buildItemLines([rowOf(vector, part)], { plans: [], scope: vector.scope === "plan" ? { kind: "plan", planKey: "plan-0" } : { kind: "affaire" } })[0];

describe("the poste's total with its vertical part, on the pgTAP suite's vectors", () => {
  const all = vectors();
  it("reads every vector of the SQL file, in order", () => {
    expect(all.map(({ position }) => position)).toEqual(all.map((_, index) => index + 1));
    expect(all.length).toBeGreaterThanOrEqual(17);
  });

  it.each(all)("vector $position: $label", (vector) => {
    const line = lineOf(vector);
    expect(line.retained?.quantity ?? null).toBe(vector.retained);
    if (vector.prospect !== null && vector.review !== null) expect(line.gap?.quantity).toBeCloseTo(vector.prospect - vector.reference, 6);
    if (vector.review === null) expect(line.gap).toBeNull();
    else {
      expect(line.gap?.requiresReview).toBe(vector.review);
      expect(line.gap?.quantity).toBeCloseTo(vector.prospect! - vector.reference, 6);
    }
    if (vector.position <= 4) {
      expect(line.eligibility.accept_measured.eligible).toBe(!vector.review);
    }
  });
});

describe("the vertical part on a line", () => {
  const base: Vector = { position: 0, label: "", scope: "affaire", reference: 12, plans: [{ quantity: 10, unit: "ml", decision: "accepted" }],
    vertical: { quantity: 2, unit: "ml" }, whole: null, complete: true, retained: 12, prospect: 12, review: false, sql: false };

  it("says the part is counted, and names it in the retained source", () => {
    const line = lineOf(base);
    expect(line.verticalPart).toMatchObject({ quantity: 2, status: "counted" });
    expect(line.retained).toEqual({ quantity: 12, unit: "ml", source: "mixed", partial: false });
  });

  it("counts a part alone as entered, complete when no plan was asked", () => {
    const line = lineOf({ ...base, plans: [] });
    expect(line.retained).toEqual({ quantity: 2, unit: "ml", source: "entered", partial: false });
  });

  it("says why a part is not counted: a whole-affaire total, every answer set aside, another unit, withdrawn", () => {
    expect(lineOf({ ...base, whole: { quantity: 15, unit: "ml", included: true } }).verticalPart?.status).toBe("whole_entry");
    expect(lineOf({ ...base, whole: { quantity: 15, unit: "ml", included: false } }).verticalPart?.status).toBe("whole_entry");
    expect(lineOf({ ...base, plans: [{ quantity: 10, unit: "ml", decision: "set_aside" }] }).verticalPart?.status).toBe("set_aside");
    // The part in the poste's unit, the plans in another: no total.
    expect(lineOf({ ...base, plans: [{ quantity: 10, unit: "u", decision: "accepted" }] })).toMatchObject({ retained: null,
      verticalPart: { status: "unit_conflict" }, reasons: expect.arrayContaining(["unit_conflict"]) });
    const withdrawn = lineOf(base, verticalPart({ active: false, revision: 3 }));
    expect(withdrawn.verticalPart).toMatchObject({ status: "withdrawn", revision: 3 });
    expect(withdrawn.retained?.quantity).toBe(10);
  });

  // Codex review of #1184: an undecided plan measure in another unit is the acceptance's conflict; the part, which the
  // retained total holds, is counted, and no plan quantity is said retained.
  it("counts the part a retained total holds, though an undecided plan measure is in another unit", () => {
    const line = lineOf({ ...base, plans: [{ quantity: 10, unit: "u", decision: "none" }] });
    expect(line.retained).toEqual({ quantity: 2, unit: "ml", source: "entered", partial: true });
    expect(line.verticalPart?.status).toBe("counted");
    expect(line.reasons).toContain("unit_conflict");
    expect(itemPlansRetained(line)).toBeNull();
  });

  it("counts nothing of a part left in another unit than the poste's: it says the unit changed, no unit conflict", () => {
    // The poste was in « ml » when the part was added; it is in « m » now (a new list), its plan measured in « m ».
    const changed = lineOf({ ...base, expected: "m", plans: [{ quantity: 10, unit: "m", decision: "accepted" }] });
    expect(changed.verticalPart?.status).toBe("unit_changed");
    expect(changed.retained).toEqual({ quantity: 10, unit: "m", source: "measured", partial: false });
    expect(changed.reasons).not.toContain("unit_conflict");
    expect(changed.gap).toMatchObject({ quantity: -2, requiresReview: true });
    // A part in a unit the poste does not have, the plans in the poste's unit: the part is not counted either.
    expect(lineOf({ ...base, vertical: { quantity: 2, unit: "u" } })).toMatchObject({ retained: { quantity: 10 },
      verticalPart: { status: "unit_changed" } });
    // A poste without a unit counts no part, even alone.
    expect(lineOf({ ...base, expected: "", plans: [] })).toMatchObject({ retained: null, verticalPart: { status: "unit_changed" } });
  });

  it("says the total is partial when the part counted leaves tronçons out, the gap unchanged", () => {
    const whole = lineOf(base);
    const leftOut = lineOf(base, verticalPart({ leftOut: 3 }));
    expect(leftOut.retained).toEqual({ quantity: 12, unit: "ml", source: "mixed", partial: true });
    expect(leftOut.gap).toEqual(whole.gap);
    expect(leftOut.eligibility).toEqual(whole.eligibility);
    // A part that does not count makes nothing partial.
    expect(lineOf(base, verticalPart({ leftOut: 3, active: false })).retained?.partial).toBe(false);
  });

  it("is not on a line in a plan's scope: it belongs to no plan", () => {
    const line = lineOf({ ...base, scope: "plan" });
    expect(line.verticalPart).toBeUndefined();
    expect(line.targets.verticalRevision).toBeUndefined();
    expect(line.retained?.quantity).toBe(10);
  });

  it("freezes the part's revision with the selection, and a selection without it (an old tab) is stale", () => {
    const line = lineOf(base, verticalPart({ revision: 4 }));
    expect(line.targets.verticalRevision).toBe(4);
    expect(freezeItemSelection([line]).items[0].target.verticalRevision).toBe(4);
    expect(checkItemReviewTargets([line], [line.targets], "accept_measured").stale).toEqual([]);
    const oldTab = { ...line.targets };
    delete oldTab.verticalRevision;
    expect(checkItemReviewTargets([line], [oldTab], "enter_quantity").stale).toEqual([{ itemId: "poste", label: "Chute EU" }]);
    expect(checkItemReviewTargets([line], [{ ...line.targets, verticalRevision: 3 }], "set_aside").stale).toHaveLength(1);
    // A poste that never held a part: absent on both sides.
    const without = lineOf(base, null);
    expect(without.targets.verticalRevision).toBeUndefined();
    expect(checkItemReviewTargets([without], [without.targets], "accept_measured").stale).toEqual([]);
  });
});
