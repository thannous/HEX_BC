import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MobileEstimateList } from "@/components/estimates/components/estimate-editor-table/MobileEstimateList";
import { computeEstimateV3Breakdown } from "@/lib/estimates/engine-v3";
import { v3Input, v3Line } from "@/lib/estimates/engine-v3/oracle.fixtures";
import { buildEstimateV3SummaryView, readEstimateV3TotalsRecap, type EstimateV3TotalsRecap } from "@/lib/estimates/v3-editor";

afterEach(() => cleanup());

function bandText(totals?: EstimateV3TotalsRecap) {
  render(
    <MobileEstimateList
      rows={[]}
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
  );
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
});
