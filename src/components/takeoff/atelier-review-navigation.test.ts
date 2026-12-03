import { describe, expect, it, vi } from "vitest";

import { fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading, FIXTURE_ITEM_PROJECT } from "@/lib/takeoff/item-table.test-fixtures";
import { atelierProofs, createAtelierPlanVisits, createAtelierReviewNavigation, readAtelierItemTableAddress } from "./atelier-review-navigation";
import { createTakeoffToolViewStore, waitForAtelierPlan } from "./takeoff-tool-view";

const pathname = `/dashboard/affaires/${FIXTURE_ITEM_PROJECT}/takeoff`;
const query = "revue=affaire&posteSection=Plomberie&posteGap=review";

function review(search = query, canLeavePlan = () => true) {
  const data = fixtureItemTable({ items: [fixturePoste(1, "Conduite")], readings: [fixtureReading(1, "rdc", fixtureAnswer("measured", 105))] });
  let url = new URL(`http://localhost${pathname}?${search}`);
  const visits = createAtelierPlanVisits();
  visits.update(search);
  const navigate = vi.fn((next: string) => { visits.update(next); url = new URL(`?${next}`, url); });
  const controller = (query: string) => createAtelierReviewNavigation({ projectId: FIXTURE_ITEM_PROJECT, query, data,
    location: () => url, navigate, visits, canLeavePlan });
  return { controller: controller(search), controllerAt: controller, proof: atelierProofs(data.page.lines[0])[0], navigate, url: () => url };
}

describe("Atelier proof navigation", () => {
  it("leaves the table’s accepted decision behind when filtering gaps from its open proof", () => {
    const { proof } = review();
    const source = new URLSearchParams(query);
    source.set("depuisPostes", proof.itemId);
    source.set("ligne", proof.itemId);
    source.set("lecture", proof.answerId);
    source.set("posteDecision", "accepted");
    source.set("posteFocus", proof.itemId);
    const { controller, url } = review(source.toString());
    controller.filter(true);
    const target = url().searchParams;
    expect(target.has("depuisPostes")).toBe(false);
    expect(target.has("posteDecision")).toBe(false);
    expect(readAtelierItemTableAddress(target)).toMatchObject({
      focusItemId: null, filter: { gap: "review", sections: ["Plomberie"], decisions: ["pending"] },
    });
  });

  it("keeps the filtered review as the return point and opens only a sheet from the visible answer", () => {
    const { controller, proof, navigate, url } = review();
    expect(controller.open({ ...proof, page: proof.page + 1 })).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    expect(controller.open(proof)?.query).toBe(url().searchParams.toString());
    const [back, opened] = navigate.mock.calls.map(([next]) => new URLSearchParams(next));
    expect(back.get("repere")).toBe(`${proof.answerId}:${proof.page}`);
    expect(back.has("lecture")).toBe(false);
    expect(opened.get("lecture")).toBe(proof.answerId);
    expect(opened.get("feuille")).toBe(String(proof.page));
    expect(opened.get("posteSection")).toBe("Plomberie");
    expect(opened.get("posteGap")).toBe("review");
    expect(controller.open(proof)).toBeNull();
  });

  it("refuses an interrupted opening even when the same sheet is painted by the next opening", async () => {
    const { controller, controllerAt, proof, navigate } = review();
    const store = createTakeoffToolViewStore();
    const first = controller.open(proof)!;
    const interrupted = waitForAtelierPlan(store, controller, first, proof);
    navigate(query);
    const second = controller.open(proof)!;
    expect(second.query).toBe(first.query);
    store.publish("atelier", controllerAt(second.query));
    const resumed = waitForAtelierPlan(store, controller, second, proof);
    const painted = { name: "Scellé.pdf", query: second.query, answerRevision: proof.answerRevision, painted: true, unavailable: null };
    store.publish("atelierPlan", { ...painted, visitId: first.id });
    await expect(interrupted).resolves.toBeUndefined();
    store.publish("atelierPlan", { ...painted, visitId: second.id });
    await expect(resumed).resolves.toEqual({ ...painted, visitId: second.id });
  }, 1_000);

  it("refuses remote navigation while the plan is in use, then returns to the same lot when filtering", () => {
    let busy = true;
    const { controller, proof, navigate, url } = review(`${query}&lecture=active&feuille=2`, () => !busy);
    expect(controller.open(proof, true)).toBeNull();
    expect(controller.filter(true)).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    busy = false;
    controller.filter(true);
    expect(url().searchParams.toString()).toBe(query);
  });
});
