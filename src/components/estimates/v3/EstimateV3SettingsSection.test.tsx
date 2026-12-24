import type { ComponentProps } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { EstimateV3SettingsSection } from "./EstimateV3SettingsSection";

afterEach(cleanup);

type Totals = { gross: number; discount: number; net: number; rates: { rate_bp: number; tax_cents: number }[]; tax: number; reverse?: boolean };

function show({ gross, discount, net, rates, tax, reverse = false }: Totals) {
  const controller = { errors: {}, texts: {}, draft: null, taxPropagation: null, preview: { breakdown: {
    params: { reverse_charge: reverse }, warnings: [], discount: { applied_cents: discount },
    totals: { cost_subtotal_cents: 100, gross_ht_cents: gross, discount_applied_cents: discount, commercial_rounding_cents: 0,
      total_ht_cents: net, tax_breakdown: rates, total_tax_cents: tax, total_ttc_cents: net + tax, realized_sale_coefficient: 1.3 },
  } } } as unknown as ComponentProps<typeof EstimateV3SettingsSection>["controller"];
  render(<EstimateV3SettingsSection controller={controller} fallbackCurrency="EUR" isSaving={false} isReadOnly onSave={vi.fn()} />);
}

it("gives each amount of the summary once with a single rate and no discount", () => {
  show({ gross: 20000, discount: 0, net: 20000, rates: [{ rate_bp: 2000, tax_cents: 4000 }], tax: 4000 });
  expect(screen.getAllByText(/^200,00/)).toHaveLength(1);
  expect(screen.getAllByText(/^40,00/)).toHaveLength(1);
  expect(screen.getByText("TVA 20 %")).toBeVisible();
});

it("keeps the gross amount before a discount, and the whole tax of several rates", () => {
  show({ gross: 20000, discount: 1000, net: 19000, rates: [{ rate_bp: 2000, tax_cents: 2000 }, { rate_bp: 1000, tax_cents: 900 }], tax: 2900 });
  expect(screen.getByText("HT brut")).toBeVisible();
  expect(screen.getByText(/^29,00/)).toBeVisible();
});

it("says the reverse charge even though its tax is nil", () => {
  show({ gross: 20000, discount: 0, net: 20000, rates: [{ rate_bp: 0, tax_cents: 0 }], tax: 0, reverse: true });
  expect(screen.getByText("TVA en autoliquidation")).toBeVisible();
});
