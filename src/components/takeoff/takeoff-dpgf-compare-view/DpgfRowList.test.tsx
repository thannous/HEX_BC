import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DpgfRowList } from "@/components/takeoff/takeoff-dpgf-compare-view/DpgfRowList";
import type { TakeoffDpgfComparisonRow } from "@/lib/takeoff/types";

// The independent review of the redrawn DPGF comparison: each row of the list had lost its risk (« level · score/100 »),
// the origin of its link and the first cause of its risk, so the lines at high risk were found only by opening them one
// by one. Written before the fix. Fictional lines.

function row(position: number, overrides: Partial<TakeoffDpgfComparisonRow> = {}): TakeoffDpgfComparisonRow {
  const id = `33333333-3333-4333-8333-${String(position).padStart(12, "0")}`;
  return {
    line_id: id, line_label: `Ligne fictive ${position}`,
    dpgf: { estimate_item_id: id, title: `Ligne fictive ${position}`, description: null, quantity: 12, unit: "u", source_page: 1,
      source_file_name: "dpgf-fictif.xlsx", position },
    linked_takeoff_items: [], dpgf_quantity: 12, takeoff_quantity: 12, quantity_unit: "u", matching_score: 0.9, confidence_score: 0.9,
    review_status: "reliable_match", proofs: [], suggested_decision: "keep_takeoff", applied_decision: null, delta_absolute: 0,
    delta_percent: 0, is_exception: false, manual_link_count: 0, matched_by: "auto",
    risk: { score: 12, severity: "info", causes: [], status: null },
    ...overrides,
  };
}

afterEach(() => cleanup());

describe("DpgfRowList", () => {
  it("says each row's risk, its link's origin and its first cause, so the rows at high risk are found by reading", () => {
    const critical = new Set([4, 11, 17]);
    const rows = Array.from({ length: 20 }, (_, index) => index + 1).map((position) => critical.has(position)
      ? row(position, { matched_by: position === 11 ? "manual" : "auto",
        risk: { score: 80 + position, severity: "critical", causes: [`Écart de quantité fictif sur la ligne ${position}`], status: "to_process" } })
      : row(position));
    render(<DpgfRowList filteredRows={rows} total={rows.length} selectedRowId={null} onSelectRow={vi.fn()} />);

    const atRisk = screen.getAllByRole("row").filter((line) => within(line).queryByText("Critique") !== null);
    expect(atRisk.map((line) => within(line).getByRole("button").textContent)).toEqual(["Ligne fictive 4", "Ligne fictive 11", "Ligne fictive 17"]);
    const eleventh = atRisk[1];
    expect(eleventh).toHaveTextContent(/Critique\s*· 91\/100/);
    expect(within(eleventh).getByText("Lien manuel")).toBeVisible();
    expect(within(eleventh).getByText("Écart de quantité fictif sur la ligne 11")).toBeVisible();
    expect(within(atRisk[0]).getByText("Auto")).toBeVisible();
    expect(screen.getAllByText("Info")).toHaveLength(17);
  });

  it("says a row without a risk or a link has none", () => {
    render(<DpgfRowList filteredRows={[row(1, { risk: null, matched_by: null })]} total={1} selectedRowId={null} onSelectRow={vi.fn()} />);
    const line = screen.getByRole("row", { name: /Ligne fictive 1/ });
    expect(within(line).queryByText(/^(Auto|Lien manuel)$/)).toBeNull();
    expect(within(line).queryByText(/\/100/)).toBeNull();
  });
});
