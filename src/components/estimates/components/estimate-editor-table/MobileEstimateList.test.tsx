import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MobileEstimateList,
  type MobileEstimateListRow,
} from "@/components/estimates/components/estimate-editor-table/MobileEstimateList";
import { EstimateV3GridProvider } from "@/components/estimates/v3/V3LineCells";
import { computeEstimateV3Breakdown } from "@/lib/estimates/engine-v3";
import { v3Input, v3Line } from "@/lib/estimates/engine-v3/oracle.fixtures";
import {
  buildEstimateV3SummaryView,
  readEstimateV3TotalsRecap,
  type EstimateV3GridModel,
  type EstimateV3TotalsRecap,
} from "@/lib/estimates/v3-editor";
import { SENT_ENGINE_1_LINE } from "@/test/fixtures/sent-estimate";

afterEach(() => cleanup());

const LINE = { ...SENT_ENGINE_1_LINE, title: "Collecteur", pricing_status: "priced", pu_ht_cents: 1000, line_total_ht_cents: 105_000 };
const ROWS = [
  { item: { ...LINE, id: "lot", item_type: "section", title: "Lot" }, sectionTotalCents: 105_000 },
  { item: LINE, sectionTotalCents: null },
].map((row) => ({ depth: 0, itemNumber: null, unitValue: "u", qualityFlags: [], isCollapsed: false, canAddLine: false, canAddSection: false,
  addLineLabel: "", addSectionLabel: "", ...row })) as unknown as MobileEstimateListRow[];

function renderList(totals?: EstimateV3TotalsRecap, grid: Partial<EstimateV3GridModel> = {}, rows: MobileEstimateListRow[] = []) {
  render(
    <EstimateV3GridProvider value={{ lines: new Map(), allowedTaxRatesBp: [2000], ...grid }}>
    <MobileEstimateList
      rows={rows}
      currency="EUR"
      lineCount={1}
      grandTotalCents={105_000}
      totals={totals}
      isReadOnly={false}
      showFullTable={false}
      columnPreset="essential"
      columnPresetLabels={{ essential: "Essentiel", standard: "Standard", full: "Complet", custom: "Personnalisé" }}
      onShowFullTableChange={vi.fn()}
      onColumnPresetChange={vi.fn()}
      onOpenLine={vi.fn()}
      onToggleSection={vi.fn()}
      onExpandAllSections={vi.fn()}
      onCollapseAllSections={vi.fn()}
      onAddLine={vi.fn()}
      onAddSection={vi.fn()}
      rootAddSectionLabel="+ Lot"
    />
    </EstimateV3GridProvider>
  );
}

function bandText(totals?: EstimateV3TotalsRecap) {
  renderList(totals);
  return [...screen.getByTestId("estimate-mobile-totals").children]
    .map((figure) => (figure.textContent ?? "").replace(/[\u00a0\u202f]/gu, " "));
}

// TI-855: on a narrow screen the band read the HT alone; the tax and the TTC stood behind « … ».
describe("mobile recap of the estimate", () => {
  it("shows HT, tax and TTC together: 1 050 € HT at 20 % give 210 € of tax and 1 260 € TTC", () => {
    const breakdown = computeEstimateV3Breakdown(v3Input([v3Line(1, { quantity: 10, unit_price_ht_cents: 10_500 })]));
    const summary = buildEstimateV3SummaryView(breakdown);
    if (!summary) throw new Error("No summary");
    const totals = readEstimateV3TotalsRecap(summary);

    expect(totals).toEqual({ htCents: 105_000, taxLabel: "TVA 20 %", taxCents: 21_000, ttcCents: 126_000 });
    expect(bandText(totals)).toEqual(["Total HT1 050,00 €", "TVA 20 %210,00 €", "TTC1 260,00 €"]);
  });

  it("gives several rates the plain « TVA » of their sum", () => {
    const breakdown = computeEstimateV3Breakdown(v3Input([
      v3Line(1, { quantity: 10, unit_price_ht_cents: 10_000 }),
      v3Line(2, { quantity: 1, unit_price_ht_cents: 10_000, tax_rate_bp: 1000 }),
    ]));
    const summary = buildEstimateV3SummaryView(breakdown);
    if (!summary) throw new Error("No summary");

    expect(readEstimateV3TotalsRecap(summary)).toEqual({ htCents: 110_000, taxLabel: "TVA", taxCents: 21_000, ttcCents: 131_000 });
  });

  it("keeps the grid's HT alone while the engine gives no total", () => {
    expect(bandText()).toEqual(["Total HT1 050,00 €"]);
  });

  it("reads « - » for the total, the lots and the lines of an issued version whose amounts are unavailable", () => {
    renderList(undefined, { isFrozen: true, amountsUnavailable: true }, ROWS);
    expect(screen.getByTestId("estimate-mobile-totals")).toHaveTextContent(/^Total HT-$/);
    expect(screen.getByTestId("estimate-mobile-section-lot")).toHaveTextContent(/-$/);
    const line = screen.getByTestId(`estimate-mobile-line-${LINE.id}`);
    expect(line).toHaveTextContent(/-$/);
    expect(line).not.toHaveTextContent("Prix à saisir");
    expect(screen.getByTestId("estimate-mobile-list-rows").textContent).not.toMatch(/\d,\d\d/);
  });
});
