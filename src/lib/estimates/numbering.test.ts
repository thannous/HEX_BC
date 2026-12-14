import { describe, expect, it } from "vitest";

import { computeEstimateItemNumbering, createEstimateItemNumberingSelector } from "@/lib/estimates/numbering";

describe("computeEstimateItemNumbering", () => {
  it("reuses numbering only while the ordered tree stays identical", () => {
    const select = createEstimateItemNumberingSelector();
    const rows = [
      { id: "s", parent_id: null, position: 0, item_type: "section" as const },
      { id: "b", parent_id: "s", position: 1, item_type: "line" as const },
      { id: "c", parent_id: "s", position: 1, item_type: "line" as const },
    ];
    const initial = select(rows);
    expect(select(rows.map((item) => ({ ...item, quantity: 3 })))).toBe(initial);
    rows[2].position = 0;
    expect(select(rows)).toMatchObject({ s: "01", b: "01.2", c: "01.1" });
    rows[1].parent_id = null;
    expect(select(rows)).toMatchObject({ s: "01", b: "02", c: "01.1" });
    rows[1].id = "d";
    expect(select(rows)).toEqual({ s: "01", d: "02", c: "01.1" });
    expect(select(rows.slice(1))).toEqual(computeEstimateItemNumbering(rows.slice(1)));
    expect(select([])).toEqual({});
    expect(initial).toEqual({ s: "01", b: "01.1", c: "01.2" });
  });

  it("computes hierarchical numbering for mixed section/line trees", () => {
    const numberingById = computeEstimateItemNumbering([
      { id: "section-1", parent_id: null, position: 1, item_type: "section" },
      { id: "line-1-0", parent_id: "section-1", position: 1, item_type: "line" },
      { id: "section-1-1", parent_id: "section-1", position: 2, item_type: "section" },
      { id: "line-1-1", parent_id: "section-1-1", position: 1, item_type: "line" },
      { id: "line-1-2", parent_id: "section-1-1", position: 2, item_type: "line" },
      { id: "section-1-2", parent_id: "section-1", position: 3, item_type: "section" },
      { id: "line-1-2-1", parent_id: "section-1-2", position: 1, item_type: "line" },
      { id: "section-2", parent_id: null, position: 2, item_type: "section" },
    ]);

    expect(numberingById).toMatchObject({
      "section-1": "01",
      "line-1-0": "01.1",
      "section-1-1": "01.2",
      "line-1-1": "01.2.1",
      "line-1-2": "01.2.2",
      "section-1-2": "01.3",
      "line-1-2-1": "01.3.1",
      "section-2": "02",
    });
  });

  it("treats orphan nodes as roots and keeps deterministic order", () => {
    const numberingById = computeEstimateItemNumbering([
      { id: "orphan-b", parent_id: "missing-parent", position: 1, item_type: "section" },
      { id: "root-a", parent_id: null, position: 1, item_type: "section" },
      { id: "orphan-a", parent_id: "missing-parent", position: 1, item_type: "line" },
      { id: "root-b", parent_id: null, position: 2, item_type: "section" },
    ]);

    expect(numberingById).toMatchObject({
      "root-a": "01",
      "root-b": "02",
      "orphan-a": "03",
      "orphan-b": "04",
    });
  });
});
