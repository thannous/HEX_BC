import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { readStoredEstimateV3DraftSummary } from "@/lib/estimates/v3-editor";
import { EstimateV3DraftTotals } from "./EstimateV3DraftSummary";

afterEach(cleanup);

const line = { item_type: "line" as const, pricing_status: "priced" as const, tax_rate_bp: 2000, line_total_ht_cents: 10000 };
const version = { total_ht_cents: 10000, gross_ht_cents: 10000, discount_applied_cents: 0, commercial_rounding_cents: 0 };

it("names the reverse charge once instead of a tax rate that yields nothing", () => {
  const summary = readStoredEstimateV3DraftSummary(
    { ...version, contractor_role: "subcontractor", total_tax_cents: 0, total_ttc_cents: 10000 }, [{ ...line, line_tax_cents: 0 }]);
  render(<EstimateV3DraftTotals summary={summary} currency="EUR" />);
  expect(screen.getByText("TVA en autoliquidation").nextElementSibling).toHaveTextContent("0,00 €");
  expect(screen.queryByText(/TVA 20 %/)).toBeNull();
});

it("keeps the base and the tax of each rate otherwise", () => {
  const summary = readStoredEstimateV3DraftSummary(
    { ...version, contractor_role: "principal", total_tax_cents: 2000, total_ttc_cents: 12000 }, [{ ...line, line_tax_cents: 2000 }]);
  render(<EstimateV3DraftTotals summary={summary} currency="EUR" />);
  expect(screen.getByText(/TVA 20 % sur 100,00 €/).nextElementSibling).toHaveTextContent("20,00 €");
  expect(screen.queryByText("TVA en autoliquidation")).toBeNull();
});
