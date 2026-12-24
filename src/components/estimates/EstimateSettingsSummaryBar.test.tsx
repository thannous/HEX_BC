import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EstimateSettingsSummaryBar } from "@/components/estimates/EstimateSettingsSummaryBar";

afterEach(cleanup);

const summary = {
  totalHtCents: 10_000, totalTaxCents: 2_000, payableTtcCents: 12_000, grossHtCents: 10_000,
  discountAppliedCents: 0, commercialRoundingCents: 0, costSubtotalCents: 7_000,
  taxByRate: [{ rateBp: 2000, baseCents: 10_000, taxCents: 2_000 }],
};
const text = (node: HTMLElement) => node.textContent!.replace(/\s/g, " ");

function renderBar(missingSupplyCostCount: number) {
  render(<EstimateSettingsSummaryBar totals={null} currency="EUR" taxRateBp={2000} isExpert
    onOpenSettings={vi.fn()} v3Summary={summary} missingSupplyCostCount={missingSupplyCostCount} />);
  return screen.getByRole("region", { name: "Résumé du paramétrage" });
}

describe("EstimateSettingsSummaryBar", () => {
  it("shows the margin when every supply has a cost", () => {
    expect(text(renderBar(0))).toContain("Marge 30,00 € · 30,0 %");
  });

  it("replaces the margin by a dash and counts the missing costs, the totals staying shown", () => {
    const bar = text(renderBar(196));
    expect(bar).toContain("Marge —");
    expect(bar).not.toContain("30,00 €");
    expect(bar).toContain("196 fournitures sans coût");
    expect(bar).toContain("100,00 €");
    expect(bar).toContain("120,00 €");
  });
});
