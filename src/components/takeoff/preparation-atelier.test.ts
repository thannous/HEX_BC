import { describe, expect, it, vi } from "vitest";
import { fixtureAnswer, fixtureItemId, fixtureItemTable, fixturePoste, fixtureReading, FIXTURE_ITEM_PROJECT } from "@/lib/takeoff/item-table.test-fixtures";
import { atelierProofs, createAtelierPlanVisits, createAtelierReviewNavigation } from "./atelier-review-navigation";
import { preparationAtelierHref, preparationReturnHref } from "./preparation-atelier";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/takeoff/item-table-client", () => ({ fetchItemTable: read }));

const projectId = FIXTURE_ITEM_PROJECT;
const fileId = fixtureItemId(30);
const planSetId = fixtureItemId(31);
const planKey = "plan-rdc";
function fixture() {
  const hand = fixtureAnswer("uncertain", null, { reasonCode: "HAND_MEASURE", searchedPages: [1, 3] });
  const marked = fixtureAnswer("measured", 1);
  const items = [fixturePoste(1, "Vannes"), fixturePoste(2, "Compteurs")];
  const table = fixtureItemTable({ items, scope: { kind: "plan", planKey },
    readings: [fixtureReading(1, planKey, hand), fixtureReading(2, planKey, marked)] });
  read.mockReset().mockResolvedValue(table);
  const start = { projectId, fileId, planSetId, planKey, jobId: hand.jobId, measure: true, page: 3,
    previous: new URLSearchParams(), signal: new AbortController().signal };
  return { table, hand, marked, start };
}

describe("preparation and the same workshop", () => {
  it("opens the previewed, attested hand sheet without inventing evidence and returns from counting", async () => {
    const { table, start, hand } = fixture();
    const url = new URL(await preparationAtelierHref(start), "http://localhost");
    expect(url.searchParams.get("feuille")).toBe("3");
    expect(url.searchParams.get("mesurer")).toBe("1");
    expect(url.searchParams.get("lecture")).toBe(hand.answerId);
    expect(atelierProofs(table.page.lines[0])).toEqual([]);
    const manual = atelierProofs(table.page.lines[0], planKey, true, 3);
    expect(manual.map(sheet => sheet.page)).toEqual([3]);
    url.searchParams.set("comptage", "1");
    const navigate = vi.fn();
    const controller = createAtelierReviewNavigation({ projectId, query: url.searchParams.toString(), data: table, navigate,
      location: () => url, visits: createAtelierPlanVisits(), canLeavePlan: () => true });
    controller.open(manual[0]);
    expect(navigate).toHaveBeenCalledOnce();
    expect(new URLSearchParams(navigate.mock.calls[0][0]).has("comptage")).toBe(false);
    expect(hand.observations).toEqual([]);
  });

  it("keeps the selected poste, reading, page and marker on return, and carries no launch or tool command", async () => {
    const { start, marked } = fixture();
    const previous = new URLSearchParams({ depuisPreparation: fileId, launchPlanSet: planSetId, ligne: fixtureItemId(2),
      lecture: marked.answerId, feuille: "1", preuve: "point-2", outil: "piece", launch: "1", mesurer: "1" });
    const back = new URL(preparationReturnHref(projectId, previous, "trace-2")!, "http://localhost");
    expect(back.searchParams.get("metrePlan")).toBe(fileId);
    expect(back.searchParams.get("metreOptions")).toBe("1");
    const href = await preparationAtelierHref({ ...start, previous: back.searchParams, measure: false, page: 1 });
    const params = new URL(href, back).searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ postePlan: planKey, ligne: fixtureItemId(2), lecture: marked.answerId,
      feuille: "1", repere: `${marked.answerId}:1`, preuve: "point-2", objetAtelier: "trace-2", reprendreAtelier: "1" });
    for (const key of ["mesurer", "outil", "launch"]) expect(params.has(key)).toBe(false);
    expect(preparationReturnHref(projectId, new URLSearchParams("depuisPreparation=bad"))).toBeNull();
  });

  it("resumes a count on an in-scope sheet without an observation, only for the same reading and sheet", async () => {
    const { start, marked } = fixture();
    const previous = new URLSearchParams({ metrePlan: fileId, ligne: fixtureItemId(2), lecture: marked.answerId,
      feuille: "2", comptage: "1", mesurer: "1", outil: "piece" });
    const resume = async (page: number) => new URL(await preparationAtelierHref({ ...start, previous, page, measure: false }),
      "http://localhost").searchParams;
    expect(marked.observations.map(o => o.page)).toEqual([1]);
    const second = await resume(2);
    expect(Object.fromEntries(second)).toMatchObject({ feuille: "2", comptage: "1", reprendreAtelier: "1",
      ligne: fixtureItemId(2), lecture: marked.answerId });
    expect(second.has("mesurer")).toBe(false);
    expect(second.has("outil")).toBe(false);
    expect((await resume(1)).has("comptage")).toBe(false);
    previous.set("feuille", "3");
    expect((await resume(3)).has("reprendreAtelier")).toBe(false);
    previous.set("feuille", "2");
    previous.delete("comptage");
    expect((await resume(2)).has("reprendreAtelier")).toBe(false);
  });

  it("never revives a stale marker or switches to another analysis", async () => {
    const { start } = fixture();
    const previous = new URLSearchParams({ metrePlan: fileId, ligne: fixtureItemId(2), lecture: "old", feuille: "1", preuve: "old" });
    const href = await preparationAtelierHref({ ...start, previous, measure: false, page: 1 });
    expect(href).not.toContain("old");
    const other = await preparationAtelierHref({ ...start, jobId: fixtureItemId(42) });
    expect(other).toBe(`/dashboard/affaires/${projectId}/takeoff/${fixtureItemId(42)}/review`);
  });
});
