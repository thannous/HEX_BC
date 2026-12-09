import { describe, expect, it } from "vitest";

import { itemRetainedByPlan, type ItemAnswerView, type ItemEntryView } from "@/lib/takeoff/item-table";
import { fixtureAnswer, fixtureItemId, fixtureItemTable, fixturePoste, fixtureReading, FIXTURE_MEMBER } from "@/lib/takeoff/item-table.test-fixtures";

import { retainedQuantitiesOf, takeoffLocationOf } from "./retained-by-level";

const accepted = { kind: "accepted" as const, revision: 1, actorId: FIXTURE_MEMBER, at: "2026-11-22T09:00:00.000Z" };
const FACETS = [{ value: "A|RDC", label: "A · RDC" }, { value: "A|R+1", label: "A · R+1" }];

/** A measured answer whose positive rows are verified, in metres: what an acceptance retains. */
function measured(...parts: number[]): ItemAnswerView {
  const answer = fixtureAnswer("measured", parts.reduce((total, part) => total + part, 0));
  return { ...answer, quantity: { quantity: answer.quantity!.quantity, unit: "ml" }, observations: parts.map((quantity, index) => ({
    observationId: `${answer.answerId}-${index}`, role: "contribution" as const, quantity, unit: "ml", page: 1, evidence: "tracé",
    confidence: 0.9, method: "trace", takeoffItemId: "44444444-4444-4444-8444-444444444444",
    row: { quantity, unit: "ml", isVerified: true, isExcluded: false } })) };
}

function entry(item: number, quantity: number): ItemEntryView {
  return { itemId: fixtureItemId(item), scope: "affaire", planKey: null, revision: 1, quantity, unit: "ml", category: "site_survey",
    note: null, included: true, actorId: FIXTURE_MEMBER, at: "2026-11-22T09:00:00.000Z", previous: null };
}

describe("itemRetainedByPlan", () => {
  it("splits a line's retained total plan by plan, by its own rule", () => {
    const table = fixtureItemTable({
      items: [fixturePoste(1, "Chute EUH PVC Ø100", { expectedUnit: "ml" }), fixturePoste(2, "Collecteur EUH PVC Ø100", { expectedUnit: "ml" })],
      readings: [
        fixtureReading(1, "plan-rdc", measured(10.25, 2), accepted),
        fixtureReading(1, "plan-r1", measured(7.1), accepted),
        // Not accepted: it counts nothing in what is retained, nor in a plan's part.
        fixtureReading(2, "plan-rdc", measured(4)),
        fixtureReading(2, "plan-r1", measured(3), accepted),
      ],
    });
    // The table shows the lines still to decide first: each is found by its poste.
    const line = (item: number) => table.page.lines.find(({ itemId }) => itemId === fixtureItemId(item))!;
    const [chute, collecteur] = [line(1), line(2)];

    expect(chute.retained).toMatchObject({ quantity: 19.35, unit: "ml" });
    expect(itemRetainedByPlan(chute)).toEqual([
      { planKey: "plan-rdc", location: "A · RDC", unit: "ml", quantity: 12.25 },
      { planKey: "plan-r1", location: "A · R+1", unit: "ml", quantity: 7.1 },
    ]);
    expect(itemRetainedByPlan(collecteur)).toEqual([{ planKey: "plan-r1", location: "A · R+1", unit: "ml", quantity: 3 }]);
  });

  it("splits nothing when an entry stands for the whole affaire", () => {
    const table = fixtureItemTable({ items: [fixturePoste(1, "Chute EUH PVC Ø100", { expectedUnit: "ml" })],
      readings: [fixtureReading(1, "plan-rdc", measured(10), accepted)], entries: [entry(1, 25)] });
    const [line] = table.page.lines;

    expect(line.retained).toMatchObject({ quantity: 25, source: "entered" });
    expect(itemRetainedByPlan(line)).toBeNull();
    expect(retainedQuantitiesOf([line], FACETS)).toEqual([{ itemId: fixtureItemId(1), label: "Chute EUH PVC Ø100", unit: "ml",
      quantity: 25, partial: false, location: null, sections: ["Plomberie", "Appareils sanitaires"] }]);
  });
});

describe("retainedQuantitiesOf", () => {
  it("gives each poste's retained quantity by location, the building and level read from the location's key", () => {
    const table = fixtureItemTable({ items: [fixturePoste(1, "Chute EUH PVC Ø100", { expectedUnit: "ml" }),
      fixturePoste(2, "Lavabo", { expectedUnit: "u" })],
    readings: [fixtureReading(1, "plan-rdc", measured(10), accepted), fixtureReading(1, "plan-r1", measured(4)),
      fixtureReading(2, "plan-rdc", "running")] });

    expect(retainedQuantitiesOf(table.page.lines, FACETS)).toEqual([{ itemId: fixtureItemId(1), label: "Chute EUH PVC Ø100", unit: "ml",
      quantity: 10, partial: true, location: { key: "A|RDC", building: "A", level: "RDC", label: "A · RDC" },
      sections: ["Plomberie", "Appareils sanitaires"] }]);
  });

  // Codex review of #1184: a vertical part belongs to no plan; it is « not located » beside the plans' locations, which
  // keep what they retain.
  it("keeps each plan's location when a vertical part is counted, the part not located", () => {
    const part = { id: "66666666-6666-4666-8666-000000000001", revision: 1, active: true, measure: "length" as const, quantity: 6.4,
      unit: "ml", scope: { kind: "all" as const }, lines: [{ nature: "EU", materialKey: "pvc", diameterKey: "ø:100", material: "PVC",
        diameter: "Ø100" }], verticals: 2, leftOut: 0, registerRevision: 1, stackRevision: 1, listRevision: 1, setBy: FIXTURE_MEMBER,
      setAt: "2026-12-09T08:00:00.000Z" };
    const table = fixtureItemTable({ items: [fixturePoste(1, "Chute EUH PVC Ø100", { expectedUnit: "ml" })],
      readings: [fixtureReading(1, "plan-rdc", measured(10.25, 2), accepted), fixtureReading(1, "plan-r1", measured(7.1), accepted)],
      verticalParts: { [fixtureItemId(1)]: part } });
    const [line] = table.page.lines;
    const base = { itemId: fixtureItemId(1), label: "Chute EUH PVC Ø100", unit: "ml", partial: false,
      sections: ["Plomberie", "Appareils sanitaires"] };

    expect(line.retained).toMatchObject({ quantity: 25.75, unit: "ml" });
    expect(itemRetainedByPlan(line)).toEqual([
      { planKey: "plan-rdc", location: "A · RDC", unit: "ml", quantity: 12.25 },
      { planKey: "plan-r1", location: "A · R+1", unit: "ml", quantity: 7.1 },
    ]);
    expect(retainedQuantitiesOf([line], FACETS)).toEqual([
      { ...base, quantity: 12.25, location: { key: "A|RDC", building: "A", level: "RDC", label: "A · RDC" } },
      { ...base, quantity: 7.1, location: { key: "A|R+1", building: "A", level: "R+1", label: "A · R+1" } },
      { ...base, quantity: 6.4, location: null },
    ]);
    // A part alone: no plan quantity, the part not located.
    const alone = fixtureItemTable({ items: [fixturePoste(1, "Chute EUH PVC Ø100", { expectedUnit: "ml" })], readings: [],
      verticalParts: { [fixtureItemId(1)]: part } }).page.lines[0];
    expect(itemRetainedByPlan(alone)).toEqual([]);
    expect(retainedQuantitiesOf([alone], FACETS)).toEqual([{ ...base, quantity: 6.4, location: null }]);
  });

  it("reads a location without facet from its label", () => {
    expect(takeoffLocationOf("B · SS4", [])).toEqual({ key: "B|SS4", building: "B", level: "SS4", label: "B · SS4" });
    expect(takeoffLocationOf("SS4", [])).toEqual({ key: "|SS4", building: null, level: "SS4", label: "SS4" });
    expect(takeoffLocationOf("SS4", [{ value: "|SS4", label: "SS4" }])).toEqual({ key: "|SS4", building: null, level: "SS4",
      label: "SS4" });
  });
});
