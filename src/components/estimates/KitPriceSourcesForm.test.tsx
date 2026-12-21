import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KitPriceSourcesForm } from "@/components/estimates/KitPriceSourcesForm";
import { parseKitPriceOptions } from "@/lib/estimates/kit-price-sources";

const id = (suffix: string) => `c8a00000-0000-4000-8000-${suffix.padStart(12, "0")}`;
const tariff = (suffix: string, supplier: string, name: string, price: number, state: "current" | "watch" = "current") => ({
  supplier_price_id: id(suffix), supplier_id: id(supplier), supplier_name: name, supplier_reference: `REF-${suffix}`,
  unit: "ml", line_price_cents: price, valid_from: "2026-12-01", valid_to: "2026-12-20", validity_end: "2026-12-20",
  validity_state: state,
});

const options = parseKitPriceOptions({
  day: "2026-12-09",
  currency: "EUR",
  kits: [
    {
      assembly_id: id("401"), name: "Kit tube",
      lines: [
        { assembly_item_id: id("501"), assembly_id: id("401"), title: "Tube", unit: "ml", product_id: id("121"),
          product_reference: "KP-1", product_designation: "Tube acier", reference_price_cents: 1000,
          tariffs: [tariff("301", "111", "Acier", 900), tariff("302", "112", "Bois", 950, "watch")] },
        { assembly_item_id: id("502"), assembly_id: id("401"), title: "Collier", unit: "u", product_id: id("122"),
          product_reference: "KP-2", product_designation: "Collier", reference_price_cents: 300, tariffs: [] },
      ],
    },
    {
      assembly_id: id("403"), name: "Kit raccord",
      lines: [
        { assembly_item_id: id("506"), assembly_id: id("403"), title: "Raccord", unit: "u", product_id: id("123"),
          product_reference: null, product_designation: "Raccord", reference_price_cents: 0,
          tariffs: [{ ...tariff("310", "112", "Bois", 250), unit: "u" }] },
      ],
    },
  ],
});

function renderForm() {
  const onConfirm = vi.fn();
  render(<KitPriceSourcesForm options={options} isInserting={false} error={null} onBack={vi.fn()} onConfirm={onConfirm} />);
  return { onConfirm };
}

const confirm = () => fireEvent.click(screen.getByRole("button", { name: "Ajouter les 2 ouvrages" }));

afterEach(cleanup);

describe("KitPriceSourcesForm", () => {
  it("explains quote-only preferences and a different delivery basis before inserting", () => {
    const kit = options.kits[0];
    const automatic = { assembly_item_id: id("501"), title: "Tube", k_fo: 1.08, supply_type_id: id("20"),
      transport_mode: null, base: 1.08, included: 1.01, preference: null };
    const preview = parseKitPriceOptions({ ...options, kits: [{ ...kit,
      kfo_lines: [automatic, { ...automatic, assembly_item_id: id("510"), supply_type_id: id("21"), title: "Support libre", preference: 1.04 }],
      lines: [{ ...kit.lines[0], tariffs: [{ ...kit.lines[0].tariffs[0], transport_mode: "included" }] }],
    }] });
    render(<KitPriceSourcesForm options={preview} isInserting={false} error={null} onBack={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByText(/Support libre · K FO 1,08 → 1,04 · préférence/)).toBeVisible();
    expect(screen.queryByText(/Tube · K FO/)).toBeNull();
    const row = screen.getByRole("combobox", { name: "Source du prix de Tube" });
    fireEvent.change(row, { target: { value: id("301") } });
    expect(screen.getByText(/Tube · K FO 1,08 → 1,01 · transport inclus/)).toBeVisible();
    fireEvent.change(row, { target: { value: "reference" } });
    expect(screen.queryByText(/Tube · K FO/)).toBeNull();
  });

  it("inserts every article line at its reference price by default", () => {
    const { onConfirm } = renderForm();
    const tubeRow = screen.getByRole("combobox", { name: "Source du prix de Tube" });
    expect(tubeRow).toHaveValue("reference");
    expect(screen.getByRole("region", { name: "Lignes d’articles de Kit tube" })).toHaveTextContent("Prix de référence — 3,00 €");
    expect(screen.getByRole("region", { name: "Lignes d’articles de Kit raccord" })).toHaveTextContent("aucun prix validé");
    confirm();
    expect(onConfirm).toHaveBeenCalledWith([{ assemblyId: id("401"), choices: [] }, { assemblyId: id("403"), choices: [] }]);
  });

  it("applies one supplier to every kit being inserted, lines without its tariff keeping the reference price", () => {
    const { onConfirm } = renderForm();
    fireEvent.change(screen.getByLabelText("Prendre les prix chez"), { target: { value: id("112") } });
    expect(screen.getByRole("combobox", { name: "Source du prix de Tube" })).toHaveValue(id("302"));
    expect(screen.getByRole("option", { name: /Bois · REF-302 — 9,50\s€ \/ ml \(jusqu’au 20\/12\/2026\)/ })).toBeInTheDocument();
    confirm();
    expect(onConfirm).toHaveBeenCalledWith([
      { assemblyId: id("401"), choices: [{ assembly_item_id: id("501"), supplier_price_id: id("302") }] },
      { assemblyId: id("403"), choices: [{ assembly_item_id: id("506"), supplier_price_id: id("310") }] },
    ]);
  });

  it("lets one line take another valid tariff or go back to the reference price", () => {
    const { onConfirm } = renderForm();
    fireEvent.change(screen.getByLabelText("Prendre les prix chez"), { target: { value: id("112") } });
    fireEvent.change(screen.getByRole("combobox", { name: "Source du prix de Tube" }), { target: { value: id("301") } });
    fireEvent.change(screen.getByRole("combobox", { name: "Source du prix de Raccord" }), { target: { value: "reference" } });
    const tubeKit = screen.getByRole("region", { name: "Lignes d’articles de Kit tube" });
    expect(within(tubeKit).getAllByRole("row")[1]).toHaveTextContent("9,00 €");
    confirm();
    expect(onConfirm).toHaveBeenCalledWith([
      { assemblyId: id("401"), choices: [{ assembly_item_id: id("501"), supplier_price_id: id("301") }] },
      { assemblyId: id("403"), choices: [] },
    ]);
  });

  it("starts the lines over when the supplier changes", () => {
    renderForm();
    fireEvent.change(screen.getByRole("combobox", { name: "Source du prix de Tube" }), { target: { value: id("302") } });
    fireEvent.change(screen.getByLabelText("Prendre les prix chez"), { target: { value: id("111") } });
    expect(screen.getByRole("combobox", { name: "Source du prix de Tube" })).toHaveValue(id("301"));
  });
});
