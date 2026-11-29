import { describe, expect, it } from "vitest";

import type { WorkbookEdit } from "@/lib/catalogue/costing-workbook-edits";

import { createWorkbookView } from "./workbook-view";

const ROWS = [
  ["Référence", "Désignation", "Unité"],
  ["LST-1", "Coude fictif", "u"],
  ["LST-2", "Tube fictif", "ml"],
  ["LST-3", "Té fictif", "u"],
];
const RENAMES: WorkbookEdit[] = [{ row: 1, column: 0, value: "ID" }, { row: 1, column: 1, value: "Caractéristique" }];

describe("createWorkbookView (lot 7)", () => {
  it("computes a change once: its render is given the same rows, inspection and exclusions back", () => {
    const view = createWorkbookView();
    const own = new Set([3]);
    const hidden = new Set<number>();
    const change = view(ROWS, RENAMES, false, own, hidden);
    expect(change.rows[2]).toEqual([]);
    expect(change.excluded).toEqual(new Set([3]));
    const render = view(ROWS, RENAMES, false, own, hidden);
    expect(render.mapped).toBe(change.mapped);
    expect(render.inspection).toBe(change.inspection);
    expect(render.excluded).toBe(change.excluded);
    expect(render.rows).toBe(change.rows);
  });

  it("keeps the state on screen while a change waits for the office, and computes again for other inputs", () => {
    const view = createWorkbookView();
    const none = new Set<number>();
    const onScreen = view(ROWS, RENAMES, false, none, none);
    const corrected = [...RENAMES, { row: 2, column: 1, value: "Coude fictif corrigé" }];
    const change = view(ROWS, corrected, false, none, none);
    expect(view(ROWS, RENAMES, false, none, none).rows).toBe(onScreen.rows);
    expect(view(ROWS, corrected, false, none, none).rows).toBe(change.rows);
    expect(change.rows[1]?.[1]).toBe("Coude fictif corrigé");
    // An equal set is another choice of the office: never taken for the one before.
    expect(view(ROWS, corrected, false, new Set<number>(), none).excluded).not.toBe(change.excluded);
  });
});
