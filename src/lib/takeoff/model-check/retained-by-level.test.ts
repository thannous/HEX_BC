import { afterEach, describe, expect, it, vi } from "vitest";

import { itemRetainedByPlan, type ItemAnswerView, type ItemEntryView } from "@/lib/takeoff/item-table";
import { fixtureAnswer, fixtureItemId, fixtureItemTable, fixturePoste, fixtureReading, FIXTURE_ITEM_PROJECT, FIXTURE_MEMBER } from "@/lib/takeoff/item-table.test-fixtures";

import { loadRetainedQuantities, retainedQuantitiesOf, takeoffLocationOf } from "./retained-by-level";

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

describe("the table as read for a model comparison", () => {
  afterEach(() => vi.unstubAllGlobals());

  const projectId = FIXTURE_ITEM_PROJECT;
  const list = { revisionId: fixtureItemId(99), revision: 1, itemCount: 2 };
  const page = { projectId, list, offset: 0, limit: 1, rows: [
    { itemId: fixtureItemId(1), unit: "m", label: "Tube", sections: ["EF"], partial: true,
      quantities: [{ quantity: 11.004, location: null }, { quantity: 3, location: { key: "A|RDC", label: "A · RDC", building: "A", level: "RDC" } }] },
  ] };
  const rest = { ...page, offset: 1, rows: [{ itemId: fixtureItemId(2), observed: true }] };

  function serve(...bodies: unknown[]) {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
      Response.json({ ok: true, data: bodies.shift() }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("counts each poste once, keeps separate locations, and sends neither the file nor the model settings", async () => {
    const fetch = serve(page, rest);
    const controller = new AbortController();
    const data = await loadRetainedQuantities(projectId, controller.signal);
    expect(data).toMatchObject({ listed: true, postes: 2, unretained: 1 });
    expect(data.quantities).toEqual(page.rows[0].quantities.map((point) => ({
      ...point, itemId: fixtureItemId(1), unit: "m", label: "Tube", sections: ["EF"], partial: true,
    })));
    expect(fetch).toHaveBeenCalledTimes(2);
    controller.abort();
    for (const [i, [url, init]] of fetch.mock.calls.entries()) {
      expect(url).toBe(`/api/affaires/${projectId}/takeoff/items?retainedByLevel=1&offset=${i}`);
      expect(init).toMatchObject({ method: "GET", credentials: "same-origin", cache: "no-store" });
      expect(init.body).toBeUndefined();
      expect(init.signal?.aborted).toBe(true);
    }
  });

  it("takes ten bounded reads for ten thousand postes, including those with no measurement", async () => {
    const fetch = serve(...Array.from({ length: 10 }, (_, n) => ({
      projectId, list: { ...list, itemCount: 10_000 }, offset: n * 1000, limit: 1000,
      rows: Array.from({ length: 1000 }, (_, i) => ({ itemId: fixtureItemId(1000 * n + i), observed: i === 1 })),
    })));
    expect(await loadRetainedQuantities(projectId)).toEqual({ listed: true, postes: 10_000, unretained: 10, quantities: [] });
    expect(fetch).toHaveBeenCalledTimes(10);
  });

  it.each([null, { ...list, itemCount: 0 }])("distinguishes a missing list from an empty list (%o)", async (saved) => {
    serve({ ...page, list: saved, rows: [] });
    expect(await loadRetainedQuantities(projectId)).toEqual({ listed: Boolean(saved), postes: 0, unretained: 0, quantities: [] });
  });

  it.each([
    ["short", { rows: [] }], ["wrong project", { projectId: fixtureItemId(4) }], ["displaced", { offset: 0 }],
    ["revision changed", { list: { ...list, revisionId: fixtureItemId(88) } }],
    ["count changed", { list: { ...list, itemCount: 1 } }], ["list removed", { list: null }],
    ["duplicate poste hidden by a pending decision", { rows: [{ itemId: fixtureItemId(1), observed: false }] }],
    ["duplicate poste with a different measurement", { rows: page.rows }],
  ])("returns no partial comparison when the second page is %s", async (_, mismatch) => {
    const fetch = serve(page, { ...rest, ...mismatch });
    await expect(loadRetainedQuantities(projectId)).rejects.toThrow("liste des postes a changé");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("reads a server from before the projection, asking again for the vertical parts", async () => {
    const items = Array.from({ length: 101 }, (_, i) => fixturePoste(i + 1, "Poste " + (i + 1)));
    const full = fixtureItemTable({ items, limit: 100 });
    const tail = fixtureItemTable({ items, limit: 100, offset: 100 });
    const fetch = serve(fixtureItemTable({ items }), full, tail);
    expect(await loadRetainedQuantities(projectId)).toEqual({ listed: true, postes: 101, quantities: [], unretained: 0 });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[1][0]).toContain("verticalPart=1");
    expect(fetch.mock.calls[2][0]).toContain("offset=100");
  });

  it.each(["duplicate", "changed", "short", "wrong project", "count", "offset"])(
    "rejects a stale page even when the server predates the projection (%s)", async (defect) => {
      const items = Array.from({ length: 101 }, (_, i) => fixturePoste(i + 1, "Poste " + (i + 1)));
      const full = fixtureItemTable({ items, limit: 100 });
      const tail = fixtureItemTable({ items, limit: 100, offset: 100 });
      if (defect === "duplicate") tail.page.lines = [full.page.lines[99]];
      if (defect === "changed") tail.list = { ...full.list!, revisionId: fixtureItemId(300) };
      if (defect === "short") tail.page.lines = [];
      if (defect === "wrong project") tail.projectId = fixtureItemId(300);
      if (defect === "count") tail.page.total = 100;
      if (defect === "offset") tail.page.offset = 0;
      const fetch = serve(fixtureItemTable({ items }), full, tail);
      await expect(loadRetainedQuantities(projectId)).rejects.toThrow("liste des postes a changé");
      expect(fetch).toHaveBeenCalledTimes(3);
    },
  );

  it("never tries the legacy table after a denial or a malformed response", async () => {
    const fetch = serve({ ...page, partial: true });
    await expect(loadRetainedQuantities(projectId)).rejects.toThrow();
    fetch.mockResolvedValueOnce(Response.json({ ok: false, error: { message: "Accès refusé" } }, { status: 403 }));
    await expect(loadRetainedQuantities(projectId)).rejects.toThrow("Accès refusé");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
