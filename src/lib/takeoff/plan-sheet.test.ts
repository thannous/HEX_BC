import { describe, expect, it } from "vitest";
import { comparePlanOrder, planReadingState, planSheetLocation, planSheetOrder, type PlanAttempt } from "./plan-sheet";
import { scopePlanReading } from "./plan-reading-scope";
import { planReadingChoicesSchema } from "./plan-reading-choices";
import { confirmedPreparationFixture } from "./preparation.test-utils";

describe("plan history and scope", () => {
  it("keeps the successful request in force through two failures and a running attempt", () => {
    const attempts = (["running", "failed", "failed", "succeeded", "failed", "hand"] as const).map(
      (state, index) =>
        ({
          state,
          id: String(index),
          requestId: String(index),
          createdAt: new Date(1000 - index).toISOString(),
        }) as PlanAttempt,
    );
    const state = planReadingState(attempts);
    expect(state.effective?.id).toBe("3");
    expect(state.failures.map((a) => a.id)).toEqual(["1", "2"]);
    expect(state.running).toBe(true);
    expect(planReadingState([attempts[5]]).attempted).toBe(false);
  });
  it("orders the basement, ground and first floors and reads the zone", () => {
    const ranks = ["SS4", "SS1", "RDC", "R+1"].map((level) => planSheetOrder("Feuille Z2", level));
    const keys = ranks.map((r) => r.rank!);
    expect(new Set(keys).size).toBe(4);
    expect(keys).toEqual([...keys].sort((a, b) => a - b));
    expect(ranks[0].zone).toBe("2");
    expect(planSheetOrder("Feuille", null).rank).toBeNull();
  });
  it("identifie un seul niveau par PDF et privilégie le classement enregistré", () => {
    const saved = { building: "Aile Ouest", level: "R+2", zone: "Z12" };
    expect(planSheetLocation("RDC_Z2.pdf", [saved, saved])).toBe("Aile Ouest · R+2 · Zone 12");
    expect(planSheetLocation("RDC_Z2.pdf", [])).toBe("RDC · Zone 2");
    expect(planSheetLocation("A1.pdf", [], { level: "R+1", building: "Nord" })).toBe("Nord · R+1");
    expect(planSheetLocation("RDC Z1 Z2.pdf", [])).toBe("RDC");
    expect(planSheetLocation("RDC R+1.pdf", [])).toBeNull();
    expect(planSheetLocation("RDC Z1.pdf", [saved, { ...saved, level: "SS1" }])).toBeNull();
    expect(planSheetLocation("Annexe.pdf", [])).toBeNull();
  });
  it("narrows selected pages without changing the affaire, rejects an out-of-scope page", () => {
    const prep = confirmedPreparationFixture().preparation;
    const source = prep.sources[0];
    source.kind = "plan";
    source.document_id = "c3a11111-1111-4111-8111-111111111111";
    source.pages = [1, 3];
    source.page_count = 3;
    source.sealed_page_count = 3;
    const base = structuredClone(prep);
    const choices = planReadingChoicesSchema.parse({
      objective: "count",
      itemIds: null,
      listRevisionId: null,
      pages: { [source.document_id]: [3, 3] },
      instruction: "  Colonnes  ",
    });
    expect(choices.instruction).toBe("Colonnes");
    const result = scopePlanReading(prep, [source.document_id], choices);
    expect(result.sources.find((s) => s.document_id === source.document_id)?.pages).toEqual([3]);
    expect(result.objective).toBe("count");
    expect(prep).toEqual(base);
    expect(
      scopePlanReading(prep, [source.document_id], { ...choices, pages: { [source.document_id]: [2] } }).sources[0]
        .pages,
    ).toEqual([2]);
    expect(() =>
      scopePlanReading(prep, [source.document_id], { ...choices, pages: { [source.document_id]: [4] } }),
    ).toThrow(/absente/);
  });
});

it("classe les zones connues avant les absentes et conserve l’ordre du dossier à égalité", () => {
  const rows = ["Z2", null, "Z1", null, "Z2"].map((zone, index) => ({rank: 1, index, zone}));
  expect(rows.sort(comparePlanOrder).map((row) => row.index)).toEqual([2,0,4,1,3]);
});

it("classe la zone Z2 enregistrée avant la zone Z10 du nom de fichier", () => {
  const order = [planSheetOrder("Feuille Z10", "RDC"), planSheetOrder("Feuille", "RDC", "Z2"),
    planSheetOrder("Annexe", "RDC", "Zone 10")];
  const rows = order.map(({rank,zone},index) => ({rank: rank!, zone, index}));
  expect(rows.sort(comparePlanOrder).map((row) => row.index)).toEqual([1,0,2]);
});
