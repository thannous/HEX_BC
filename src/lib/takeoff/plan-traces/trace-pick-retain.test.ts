import { beforeEach, describe, expect, it, vi } from "vitest";

import { TakeoffApiError } from "@/lib/takeoff/client-http";

import { retainTracePick } from "./trace-pick-retain";

const table = vi.hoisted(() => ({ select: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/takeoff/item-table-client", () => ({ fetchFrozenItemSelection: table.select, sendItemReviewCommand: table.send }));

// A fictional poste with an uncertain answer on plan « plan-rdc », and an entry there at the revision given.
const PROJECT = "e0000000-0000-4000-8000-000000000001";
const ITEM = "d0000000-0000-4000-8000-000000000001";
const ANSWER = "a0000000-0000-4000-8000-000000000001";
const selection = (entry: { quantity: number; revision: number } | null) => ({ count: 1, missing: [], eligible: {}, items: [{
  itemId: ITEM, label: "Réseau EF fictif", eligible: ["enter_quantity"], wholeEntry: null,
  target: { itemId: ITEM, entryRevision: 0, answers: [{ answerId: ANSWER, decisionRevision: 0, entryRevision: entry?.revision ?? 0 }] },
  entryPlans: [{ key: "plan-rdc", name: "Plan fictif", answerId: ANSWER, eligible: true,
    entry: entry ? { quantity: entry.quantity, unit: "m", category: "documented_calculation", at: "2026-12-09T10:00:00Z",
      revision: entry.revision, note: null, author: "Camille Martin" } : null }],
}] });
const traces = { plan_content_sha256: "c".repeat(64), pages: [{ page: 1, revision: 3 }],
  totals: [{ item_id: ITEM, measure: "length" as const, total: 12 }] };
const input = { itemId: ITEM, planKey: "plan-rdc", quantity: 12, unit: "m", note: "Calcul fictif.", seenRevision: 0, traces };

beforeEach(() => {
  table.select.mockReset();
  table.send.mockReset().mockResolvedValue({ outcome: "applied", applied: [{ itemId: ITEM, label: "Réseau EF fictif", answers: 1 }], skipped: [] });
});

describe("retainTracePick", () => {
  it("writes under the entry's revision shown and the tracés the total was read from", async () => {
    table.select.mockResolvedValue(selection(null));
    expect(await retainTracePick(PROJECT, input)).toEqual({ kind: "applied" });
    expect(table.send).toHaveBeenCalledWith(PROJECT, expect.objectContaining({ gesture: "enter_quantity", traces_seen: traces,
      scope: { kind: "plan", planKey: "plan-rdc" }, values: [{ item_id: ITEM, quantity: 12, unit: "m" }],
      targets: [expect.objectContaining({ entryRevision: 0 })] }));
  });

  it("writes nothing over an entry saved since it was shown: it gives that entry back to be offered", async () => {
    table.select.mockResolvedValue(selection({ quantity: 18, revision: 4 }));
    expect(await retainTracePick(PROJECT, input)).toEqual({ kind: "entryChanged",
      facts: { refusal: null, entry: { quantity: 18, unit: "m" }, revision: 4, answerId: ANSWER } });
    expect(table.send).not.toHaveBeenCalled();
  });

  it("writes nothing on an answer other than the one shown when the total was offered: it gives that answer back", async () => {
    // A newer copy of the plan read meanwhile: the poste's answer on « plan-rdc » is another, its entry still none (0).
    const NEWER = "a0000000-0000-4000-8000-000000000002";
    const now = selection(null);
    now.items[0]!.target.answers[0]!.answerId = NEWER;
    now.items[0]!.entryPlans[0]!.answerId = NEWER;
    table.select.mockResolvedValue(now);
    expect(await retainTracePick(PROJECT, { ...input, seenAnswerId: ANSWER })).toEqual({ kind: "answerChanged",
      facts: { refusal: null, entry: null, revision: 0, answerId: NEWER } });
    expect(table.send).not.toHaveBeenCalled();
    // The same answer, in another case: written.
    table.select.mockResolvedValue(selection(null));
    expect(await retainTracePick(PROJECT, { ...input, seenAnswerId: ANSWER.toUpperCase() })).toEqual({ kind: "applied" });
  });

  it("reads the entry again when the database finds it changed between the read and the write", async () => {
    table.select.mockResolvedValueOnce(selection(null)).mockResolvedValueOnce(selection({ quantity: 18, revision: 4 }));
    table.send.mockRejectedValue(new TakeoffApiError("Des postes de la sélection ont changé (fictif).", 409, null, "TAKEOFF_ITEM_REVIEW_STALE"));
    expect(await retainTracePick(PROJECT, input)).toMatchObject({ kind: "entryChanged", facts: { revision: 4 } });
  });

  it("says the tracés changed when the server refuses the total for them", async () => {
    table.select.mockResolvedValue(selection(null));
    table.send.mockRejectedValue(new TakeoffApiError("Les tracés ont changé (fictif).", 409, null, "TAKEOFF_ITEM_REVIEW_TRACES_CHANGED"));
    expect(await retainTracePick(PROJECT, input)).toEqual({ kind: "tracesChanged" });
  });
});
