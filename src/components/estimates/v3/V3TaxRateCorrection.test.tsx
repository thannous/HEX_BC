import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EstimateItem } from "@/components/estimates/components/estimate-editor-row/shared";
import { EstimateV3GridProvider, V3LineStateControls } from "./V3LineCells";

afterEach(cleanup);
function show(rate: number, reverseCharge: boolean, isReadOnly = false) {
  const patch = vi.fn();
  const item = { id: "a", item_type: "line", title: "Essais", pricing_status: "priced", tax_rate_bp: rate } as EstimateItem;
  render(<EstimateV3GridProvider value={{ lines: new Map(), allowedTaxRatesBp: [2000], reverseCharge }}>
    <V3LineStateControls hideTax item={item} isReadOnly={isReadOnly} onPatchItem={patch}/>
  </EstimateV3GridProvider>);
  return patch;
}

it.each([0, 2000])("laisse le champ masqué pour un taux autorisé en autoliquidation (%i)", rate => {
  show(rate, true);
  expect(screen.queryByRole("combobox", { name: /Taux de TVA/ })).toBeNull();
});

it("permet de corriger le taux conservé sans changer de régime ni propager", () => {
  const patch = show(1960, true);
  const field = screen.getByRole("combobox", { name: "Taux de TVA pour Essais" });
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("option", { name: "TVA 0 %" })).toBeEnabled();
  fireEvent.change(field, { target: { value: "0" } });
  expect(patch).toHaveBeenCalledExactlyOnceWith("a", { tax_rate_bp: 0 }, { persist: true });
});

it("garde le zéro interdit en TVA ordinaire et respecte la lecture seule", () => {
  show(0, false, true);
  expect(screen.getByRole("combobox", { name: /Taux de TVA/ })).toBeDisabled();
  expect(screen.getByRole("option", { name: /TVA 0 %/ })).toBeDisabled();
});
