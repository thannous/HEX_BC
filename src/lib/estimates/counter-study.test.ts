import { describe, expect, it } from "vitest";
import {
  groupRows,
  parseStudyFile,
  simulate,
  studyRows,
  summarize,
  unitPrice,
  type StudyEstimate,
  type StudyFile,
} from "./counter-study";

const base: StudyEstimate["items"][number] = {
  id: "old",
  position: 2,
  item_type: "line",
  parent_id: "floor",
  pricing_status: "priced",
  title: "EU Ø40",
  quantity: 3,
  unit_code: "ml",
  pu_ht_cents: 500,
  line_total_ht_cents: 1500,
};
const estimate: StudyEstimate = {
  id: "estimate",
  name: "Exemple",
  revision: 2,
  currency: "EUR",
  total: 1400,
  items: [
    base,
    { ...base, id: "floor", parent_id: null, item_type: "section", title: "R+5" },
    { ...base, id: "empty", item_type: "section", title: "EP", position: 5 },
    {
      ...base,
      id: "missing",
      title: "Retour ECS",
      quantity: 1.005,
      position: 1,
      pu_ht_cents: 0,
      line_total_ht_cents: 0,
    },
    {
      ...base,
      id: "memo",
      title: "Déjà compris",
      position: 3,
      pricing_status: "included",
      pu_ht_cents: 0,
      line_total_ht_cents: 0,
    },
    {
      ...base,
      id: "wait",
      position: 4,
      pricing_status: "not_priced",
      pu_ht_cents: null,
      line_total_ht_cents: null,
    },
  ],
};
const context = { source: "Plan A", level: "R+5", network: "Eaux usées" };
const add = {
  ...context,
  kind: "add" as const,
  key: "sup",
  lineId: "old",
  title: "Prolongement",
  unit: "ml",
  quantity: 1.25,
  price: 500,
  references: ["pl-2"],
};
const file: StudyFile = {
  title: "Relevé",
  currency: "EUR",
  versionId: "estimate",
  revision: 2,
  lines: [
    { id: "old", ...context, references: ["PL-1"] },
    { id: "missing", ...context, price: 100, approved: true },
  ],
  records: [
    add,
    ...(["check", "sold", "excluded"] as const).map((kind) => ({
      ...context,
      kind,
      key: kind,
      title: kind,
      quantity: 10,
      unit: "u",
    })),
  ],
};

describe("counter-study", () => {
  it("distinguishes a fully discounted priced line from a zero quantity and a missing price", () => {
    const discounted = {
      ...estimate,
      total: 0,
      items: estimate.items.map((row) => (row.id === base.id ? { ...row, line_total_ht_cents: 0 } : row)),
    };
    const rows = studyRows(discounted, parseStudyFile(file, discounted));
    expect(rows.find((row) => row.id === base.id)).toMatchObject({ kind: "priced", price: 500, base: 0 });
    expect(summarize(rows, new Map())).toMatchObject({ priced: 1, missing: 2, delta: 726, open: 1, base: 0 });
    const zeroQuantity = { ...base, parent_id: null, quantity: 0, line_total_ht_cents: 0 };
    expect(studyRows({ ...estimate, items: [zeroQuantity] })[0].kind).toBe("check");
  });

  it("counts the saved line, not the parent, and keeps previously sold and unresolved work outside the scenario", () => {
    const snapshot = structuredClone(estimate);
    const rows = studyRows(estimate, parseStudyFile(file, estimate));
    expect(rows[0]).toMatchObject({ section: "01.1", id: "missing" });
    expect(summarize(rows, new Map())).toMatchObject({
      base: 1500,
      priced: 1,
      delta: 726,
      approved: 101,
      pending: 1,
      open: 1,
      adds: 1,
      missing: 2,
      empty: 1,
      sold: 1,
    });
    expect(
      summarize(
        rows,
        new Map([
          ["missing", "1,50"],
          ["record:sup", ""],
        ]),
      ),
    ).toMatchObject({ base: 1500, delta: 151, approved: 0, pending: 2, unpriced: new Map([["ml", 1.25]]) });
    expect(rows.find((r) => r.id === "memo")?.kind).toBe("memo");
    for (const axis of ["level", "network"] as const) {
      const groups = groupRows(rows, axis, new Map());
      expect(groups.reduce((sum, g) => sum + g.base, 0)).toBe(1500);
      expect(groups.reduce((sum, g) => sum + g.delta, 0)).toBe(726);
    }
    expect(estimate).toEqual(snapshot);
  });
  it("suggests the parent floor and the most specific network without allocating ranges twice", () => {
    const rows = studyRows(estimate);
    expect(rows[0]).toMatchObject({ level: "R+5", network: "Retour ECS" });
    const floors = ["SS1 à SS3", "R+11", "SS2", "R+2", "RDC", "Sous le R+2", "R+10 · Toiture"];
    const other = studyRows({
      ...estimate,
      items: floors.map((title) => ({ ...base, title, id: title, parent_id: null })),
    });
    expect(groupRows(other, "level", new Map()).map((x) => x.label)).toEqual([
      "SS2",
      "RDC",
      "R+2",
      "R+10",
      "R+11",
      "Multi-niveaux",
    ]);
  });
  it.each([
    ["Calorifuge mousse ep 19 mm", "Eau froide"],
    ["Calorifuge EF Ep. 25 mm", "Eau froide"],
    ["CALORIFUGE EP 19 MM", "Eau froide"],
    ["Électrovanne EV 230 V", "Eau froide"],
    ["Vanne papillon VP DN50", "Eau froide"],
    ["Descente EP DN 100", "Eaux pluviales"],
    ["Collecteur EP 100", "Eaux pluviales"],
    ["Calorifuge EP Ø100 ep 19 mm", "Eaux pluviales"],
    ["Attente eaux vannes", "Eaux vannes"],
    ["Collecteur EU / EV", "Réseaux mixtes"],
  ])("reads a two-letter code only where it names a network: %s", (title, network) => {
    const section = { ...base, id: "section", parent_id: null, item_type: "section" as const, title: "Eau froide" };
    const items = [section, { ...base, parent_id: "section", title }];
    expect(studyRows({ ...estimate, items })[0].network).toBe(network);
  });
  it("rejects orphaned trees instead of reporting a false total", () => {
    expect(() => studyRows({ ...estimate, items: [base] })).toThrow(/incomplète/);
  });
  it("accepts decimal commas and never projects invalid or non-billable amounts", () => {
    const rows = studyRows(estimate, file);
    expect(unitPrice({ price: null }, "22,3")).toBe(2230);
    for (const input of ["0", "-1", "12,345", "1e4", "", "9999999999"]) expect(simulate(rows[0], input)).toBeNull();
    expect(simulate({ ...rows[0], quantity: 1e9 }, "500")).toBeNull();
    for (const row of rows.filter((r) => r.kind !== "add" && r.kind !== "missing"))
      expect(simulate(row, "10")).toBeNull();
  });
  it.each([
    { currency: "GBP" },
    { revision: 3 },
    { versionId: "other" },
    { lines: [...file.lines, file.lines[0]] },
    { lines: [{ ...file.lines[1], id: "old" }] },
    { lines: [{ ...file.lines[0], id: "floor" }] },
    { records: [add, add] },
    { records: [{ ...add, key: "pL-1" }] },
    { records: [{ ...add, references: ["PL-1"] }] },
    { records: [{ ...add, unit: "u" }] },
    { records: [{ ...add, quantity: 0 }] },
    { records: [{ ...add, lineId: "missing" }] },
    { records: [{ ...add, kind: "sold" }] },
    { records: [{ ...add, reviewed: true }] },
    {
      plans: [
        {
          name: "local",
          image: "data:image/png;base64,QQ==",
          traces: [
            {
              key: "pl-1",
              length: 1,
              points: [
                [0, 0],
                [1, 1],
              ],
            },
          ],
        },
      ],
    },
    { records: [{ ...add, kind: "excluded", lineId: undefined }] },
    { plans: [{ name: "remote", image: "https://example.invalid/a.png", traces: [] }] },
  ])("refuses a stale or unsafe import %#", (override) => {
    expect(() => parseStudyFile({ ...file, ...override }, estimate)).toThrow();
  });
});
