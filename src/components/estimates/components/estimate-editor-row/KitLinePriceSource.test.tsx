import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KitLinePriceSource } from "./KitLinePriceSource";
import { parseEstimateLinePriceSources, type EstimateLinePriceSources } from "@/lib/estimates/kit-price-sources";

const id = (suffix: string) => `c8b00000-0000-4000-8000-${suffix.padStart(12, "0")}`;

const sources = (current: EstimateLinePriceSources["current"]) => parseEstimateLinePriceSources({
  item_id: id("701"), version_id: id("601"), day: "2026-12-09", currency: "EUR", unit: "ml",
  product_id: id("121"), product_reference: "LP-1", product_designation: "Tube", reference_price_cents: 1000, current,
  tariffs: [
    { supplier_price_id: id("301"), supplier_id: id("111"), supplier_name: "LP Acier", supplier_reference: "ACI-TUBE",
      unit: "ml", line_price_cents: 900, valid_from: "2026-12-01", valid_to: "2027-03-01", validity_end: "2027-03-01",
      validity_state: "current", transport_mode: null },
    { supplier_price_id: id("302"), supplier_id: id("112"), supplier_name: "LP Bois", supplier_reference: null,
      unit: "ml", line_price_cents: 950, valid_from: "2026-11-01", valid_to: "2026-12-20", validity_end: "2026-12-20",
      validity_state: "watch", transport_mode: null },
  ],
});

const expiredCurrent = { supplier_price_id: id("303"), supplier_name: "LP Acier", supplier_reference: null,
  valid_from: "2026-07-01", valid_to: "2026-12-05", validity_end: "2026-12-05", validity_state: "expired" as const };

const line = (selected: { id: string; valid_from: string; valid_to: string } | null) => ({
  id: id("701"), version_id: id("601"), title: "Tube", product_id: id("121"),
  selected_supplier_price_id: selected?.id ?? null,
  selected_supplier_details: selected
    ? { price_id: selected.id, name: "LP Acier", reference: null, valid_from: selected.valid_from, valid_to: selected.valid_to }
    : null,
});

function renderSource(input: {
  selected: { id: string; valid_from: string; valid_to: string } | null;
  isV3?: boolean;
  isReadOnly?: boolean;
  current?: EstimateLinePriceSources["current"];
}) {
  const onPatchItem = vi.fn();
  const loadSources = vi.fn(async () => sources(input.current ?? null));
  render(<KitLinePriceSource item={line(input.selected)} isV3={input.isV3 ?? false} isReadOnly={input.isReadOnly ?? false}
    onPatchItem={onPatchItem} loadSources={loadSources} today="2026-12-09" />);
  return { onPatchItem, loadSources };
}

afterEach(cleanup);

describe("KitLinePriceSource", () => {
  it.each(["dialogue", "raccourci"])("garde le volume de référence après un tarif expiré depuis le %s", async path => {
    const onPatchItem = vi.fn();
    const price = { product_id: id("121"), unit: "m", unit_price_cents: 1000, reference_quantity: 800 };
    const item = { ...line({ id: id("303"), valid_from: "2026-07-01", valid_to: "2026-12-05" }), quantity: 30, unit_code: "ml" };
    render(<KitLinePriceSource item={item} isV3 isReadOnly={false} onPatchItem={onPatchItem} today="2026-12-09"
      loadSources={async () => parseEstimateLinePriceSources({ ...sources(expiredCurrent), reference_price: price })} />);
    if (path === "dialogue") {
      fireEvent.click(screen.getByRole("button", { name: "Source du prix de Tube" }));
      expect(await screen.findByText("Prix à vérifier pour 30 ml. Référence validée pour 800 m.")).toBeVisible();
      fireEvent.click(screen.getByRole("radio", { name: /Prix de référence/ }));
      fireEvent.click(screen.getByRole("button", { name: "Appliquer" }));
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Prendre le prix de référence pour Tube" }));
    }
    await waitFor(() => expect(onPatchItem).toHaveBeenCalledWith(id("701"),
      expect.objectContaining({ unit_price_ht_cents: 1000, selected_supplier_price_id: null }),
      { persist: true, referencePrice: price }));
  });

  it.each([true, false])("compare la quantité à l’unité de l’éditeur pendant l’enregistrement · v3 %s", async isV3 => {
    const price = { product_id: id("121"), unit: "m", unit_price_cents: 1000, reference_quantity: 800 };
    const loadSources = async () => parseEstimateLinePriceSources({ ...sources(null), reference_price: price });
    const display = (unit: string | null) => <KitLinePriceSource isV3={isV3} isReadOnly={false}
      item={{ ...line(null), quantity: 30, unit_code: isV3 ? unit : "ml", description: isV3 ? "ml" : unit }}
      onPatchItem={vi.fn()} loadSources={loadSources} />;
    const { rerender } = render(display("u"));
    fireEvent.click(screen.getByRole("button", { name: "Source du prix de Tube" }));
    expect(await screen.findByRole("radio", { name: /Prix de référence/ })).toBeVisible();
    expect(screen.queryByText(/Référence validée pour/)).toBeNull();
    rerender(display("m"));
    expect(screen.getByText("Prix à vérifier pour 30 m. Référence validée pour 800 m.")).toBeVisible();
    rerender(display(null));
    expect(screen.queryByText(/Référence validée pour/)).toBeNull();
  });

  it("says nothing more than « Source du prix » while the line's tariff is valid", () => {
    renderSource({ selected: { id: id("301"), valid_from: "2026-12-01", valid_to: "2027-03-01" } });
    expect(screen.queryByTestId("estimate-line-tariff-expired")).toBeNull();
    expect(screen.getByRole("button", { name: "Source du prix de Tube" })).toBeTruthy();
  });

  it("flags a tariff that expired after it was chosen and takes the reference price on request", async () => {
    const { onPatchItem, loadSources } = renderSource({
      selected: { id: id("303"), valid_from: "2026-07-01", valid_to: "2026-12-05" }, current: expiredCurrent,
    });
    expect(screen.getByTestId("estimate-line-tariff-expired").textContent).toBe("Tarif expiré depuis le 06/12/2026");
    expect(onPatchItem).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Prendre le prix de référence pour Tube" }));
    await waitFor(() => expect(onPatchItem).toHaveBeenCalledTimes(1));
    expect(loadSources).toHaveBeenCalledWith(id("601"), id("701"));
    expect(onPatchItem).toHaveBeenCalledWith(id("701"), { unit_price_ht_cents: 1000, selected_supplier_price_id: null },
      { persist: true });
  });

  it("records the reference price origin on engine 3", async () => {
    const { onPatchItem } = renderSource({
      selected: { id: id("303"), valid_from: "2026-07-01", valid_to: "2026-12-05" }, current: expiredCurrent, isV3: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Prendre le prix de référence pour Tube" }));
    await waitFor(() => expect(onPatchItem).toHaveBeenCalledTimes(1));
    expect(onPatchItem.mock.calls[0][1]).toMatchObject({
      unit_price_ht_cents: 1000, selected_supplier_price_id: null,
      fo_price_origin: { kind: "reference", source_id: id("121") },
    });
  });

  it("shows the flag but no action on a read-only estimate", () => {
    renderSource({ selected: { id: id("303"), valid_from: "2026-07-01", valid_to: "2026-12-05" }, isReadOnly: true });
    expect(screen.getByTestId("estimate-line-tariff-expired")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers the reference price and the valid tariffs, and applies the one chosen", async () => {
    const { onPatchItem } = renderSource({ selected: null, isV3: true });
    fireEvent.click(screen.getByRole("button", { name: "Source du prix de Tube" }));
    const form = await screen.findByRole("form", { name: "Source du prix de Tube" });
    const radios = await within(form).findAllByRole("radio");
    expect(radios.map((radio) => radio.closest("label")?.textContent?.replace(/\s/g, " "))).toEqual([
      "Prix de référence — 10,00 €",
      "LP Acier · ACI-TUBE — 9,00 € (valable jusqu’au 01/03/2027)",
      "LP Bois — 9,50 € (valable jusqu’au 20/12/2026, à surveiller)",
    ]);
    expect((radios[0] as HTMLInputElement).checked).toBe(true);
    fireEvent.click(radios[2]);
    fireEvent.click(within(form).getByRole("button", { name: "Appliquer" }));
    expect(onPatchItem).toHaveBeenCalledTimes(1);
    expect(onPatchItem.mock.calls[0][1]).toMatchObject({
      unit_price_ht_cents: 950, selected_supplier_price_id: id("302"),
      fo_price_origin: { kind: "supplier", source_id: id("302") },
    });
    await waitFor(() => expect(screen.queryByRole("form", { name: "Source du prix de Tube" })).toBeNull());
  });

  it("never preselects an expired tariff and says the line keeps its price until another source is chosen", async () => {
    const { onPatchItem } = renderSource({
      selected: { id: id("303"), valid_from: "2026-07-01", valid_to: "2026-12-05" }, current: expiredCurrent,
    });
    fireEvent.click(screen.getByRole("button", { name: "Source du prix de Tube" }));
    const form = await screen.findByRole("form", { name: "Source du prix de Tube" });
    expect((await within(form).findByTestId("kit-line-current-tariff-expired")).textContent).toContain("expiré le 06/12/2026. La ligne garde son prix");
    expect(within(form).getAllByRole("radio").some((radio) => (radio as HTMLInputElement).checked)).toBe(false);
    expect((within(form).getByRole("button", { name: "Appliquer" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(form).getByRole("button", { name: "Annuler" }));
    expect(onPatchItem).not.toHaveBeenCalled();
  });

  it("does not announce a tariff the line no longer holds while its change is not saved yet", async () => {
    // The editor already took the reference price; the server still reads the saved line, with the expired tariff.
    renderSource({ selected: null, current: expiredCurrent });
    fireEvent.click(screen.getByRole("button", { name: "Source du prix de Tube" }));
    const form = await screen.findByRole("form", { name: "Source du prix de Tube" });
    expect(((await within(form).findAllByRole("radio"))[0] as HTMLInputElement).checked).toBe(true);
    expect(within(form).queryByTestId("kit-line-current-tariff-expired")).toBeNull();
  });
});
