import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { EstimateV3GridProvider } from "@/components/estimates/v3/V3LineCells";
import { V3ImposedPuField, V3PuCell } from "@/components/estimates/v3/V3PuCell";
import type { EstimateItem } from "@/components/estimates/components/estimate-editor-row/shared";
import { useSpreadsheetNavigation } from "@/hooks/useSpreadsheetNavigation";
import type { EstimateV3LineResult } from "@/lib/estimates/engine-v3";
import type { EstimateV3GridModel } from "@/lib/estimates/v3-editor";
import { SENT_ENGINE_1_LINE } from "@/test/fixtures/sent-estimate";

// PU imposé (décision du 08/12/2026) : la cellule « PU HT » d'une v3 impose le PU saisi ; la vider revient au PU calculé.
// Valeurs fictives : PU calculé 71,35 €, vendu 56,66 €.

type Item = EstimateItem;
const computedLine = { ...SENT_ENGINE_1_LINE, title: "Tube cuivre", pricing_status: "priced" as const, pu_ht_cents: 7135,
  imposed_pu_ht_cents: null } as Item;
const imposedLine = { ...computedLine, pu_ht_cents: 5666, imposed_pu_ht_cents: 5666 } as Item;
const engine = { id: imposedLine.id, pu_ht_cents: 5666, computed_pu_ht_cents: 7135, gross_ht_cents: 5666,
  cost_ht_cents: 5000, pu_imposed: true } as EstimateV3LineResult;
const imposedGrid: EstimateV3GridModel = { lines: new Map([[imposedLine.id, engine]]), allowedTaxRatesBp: [2000] };
const supplyLine: Item = { ...computedLine, line_nature: "supply_only", unit_price_ht_cents: 2065, k_fo: 1.02,
  h_mo: 0, labor_role_id: null, pu_ht_cents: 2738 };
const supplyGrid: EstimateV3GridModel = { ...imposedGrid, saleCoefficientFo: "1.3000",
  lines: new Map([[supplyLine.id, { ...engine, pricing_status: "priced", pu_ht_cents: 2738,
    computed_pu_ht_cents: 2738, pu_imposed: false, gross_mo_ht_cents: 0 }]]) };

/** The cell under the grid's real navigation; `setItem` replaces the stored line meanwhile (another save, a reread). */
function renderCell(initial: Item, grid: EstimateV3GridModel | null = null, showSupplyFactors = false) {
  const cell = { rowId: initial.id, columnKey: "pu_ht" };
  const rows = [{ rowId: initial.id, columnKeys: [cell.columnKey] }];
  const save = vi.fn();
  let setItem!: (item: Item) => void;
  function PuEditor() {
    const [item, replace] = useState(initial);
    setItem = replace;
    const navigation = useSpreadsheetNavigation({ rows });
    return <V3PuCell item={item} cell={cell} navigation={navigation} cellProps={navigation.getCellProps(cell)}
      showSupplyFactors={showSupplyFactors}
      editorProps={navigation.getEditorProps<HTMLInputElement>(cell)} isReadOnly={false} onPatchItem={save} />;
  }
  render(<EstimateV3GridProvider value={grid}><PuEditor /></EstimateV3GridProvider>);
  return { save, setItem: (item: Item) => act(() => setItem(item)), input: screen.getByLabelText(`Prix de vente unitaire HT pour ${initial.title}`) };
}

function type(input: HTMLElement, value: string) {
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
}

describe("V3PuCell", () => {
  it("explains the hidden supply factors and prompts to check installation on focus without writing", () => {
    const { input, save } = renderCell(supplyLine, supplyGrid, true);
    const formula = /Achat HT × K FO 1,02 × vente 1,30\. Pose à confirmer/u;
    expect(input).toHaveValue("27,38");
    expect(input.getAttribute("title")).toMatch(formula);
    fireEvent.focus(input);
    expect(input).toHaveAccessibleDescription(formula);
    expect(screen.getByText(formula)).toHaveTextContent("Fournitures + pose");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByText(formula)).toBeNull();
    fireEvent.blur(input);
    expect(save).not.toHaveBeenCalled();
  });

  it("limits the explanation to supplies on a mixed line and dismisses it while typing", () => {
    // One unit: €29.44 of supplies including provision, plus €5.00 of installation.
    const mixed: Item = { ...supplyLine, line_nature: "supply_and_labor", fo_provision: 1.075,
      quantity: 1, h_mo: 0.1, pu_ht_cents: 3444 };
    const preview: EstimateV3LineResult = { ...engine, pricing_status: "priced", pu_imposed: false,
      pu_ht_cents: 3444, computed_pu_ht_cents: 3444, gross_ht_cents: 3444, gross_mo_ht_cents: 500, cost_ht_cents: 2764 };
    const { input, save } = renderCell(mixed, { ...supplyGrid, lines: new Map([[mixed.id, preview]]) }, true);
    expect(input).toHaveValue("34,44");
    expect(input.getAttribute("title")).toContain("Part fourniture · Achat HT × provision 1,075 × K FO 1,02 × vente 1,30");
    expect(input.getAttribute("title")).not.toContain("Pose à confirmer");
    type(input, "42");
    expect(screen.queryByText(/Part fourniture/u)).toBeNull();
    fireEvent.blur(input);
    expect(save).toHaveBeenCalledExactlyOnceWith(supplyLine.id, { imposed_pu_ht_cents: 4200 }, { persist: true });
  });

  it.each([
    ["visible K FO", supplyLine, supplyGrid, false],
    ["missing coefficient", supplyLine, { ...supplyGrid, saleCoefficientFo: null }, true],
    ["stale preview", { ...supplyLine, pu_ht_cents: 2850 }, supplyGrid, true],
    ["imposed PU", { ...supplyLine, imposed_pu_ht_cents: 2738 }, supplyGrid, true],
    ["missing purchase", { ...supplyLine, unit_price_ht_cents: 0 }, supplyGrid, true],
  ] as const)("keeps the existing PU help with %s", (_, item, grid, hidden) => {
    const { input } = renderCell(item, grid, hidden);
    expect(input.getAttribute("title")).not.toContain("K FO");
    expect(input).not.toHaveAccessibleDescription(/K FO/u);
  });

  it("imposes the PU typed in the cell, in cents", () => {
    const { save, input } = renderCell(computedLine);
    type(input, "56,66");
    fireEvent.blur(input);
    expect(save).toHaveBeenCalledExactlyOnceWith(computedLine.id, { imposed_pu_ht_cents: 5666 }, { persist: true });
  });

  it("accepte un calcul explicite même si le PU est égal au calcul automatique", () => {
    const { save, input } = renderCell(computedLine);
    type(input, "=70+1,35");
    fireEvent.blur(input);
    expect(save).toHaveBeenCalledExactlyOnceWith(computedLine.id, { imposed_pu_ht_cents: 7135 }, { persist: true });
  });

  it.each(["=0", "=1-2", "=1/0", "=0,004", "=21474836,475", "=A1"])("conserve le PU si %s est refusé", (value) => {
    const { input, save } = renderCell(imposedLine, imposedGrid);
    type(input, value);
    fireEvent.blur(input);
    expect(save).not.toHaveBeenCalled();
    expect(input).toHaveValue("56,66");
    expect(screen.getByRole("alert")).toHaveTextContent(value);
  });

  it("imposes nothing when the cell is only visited, or keeps the computed PU", () => {
    const { save, input } = renderCell(computedLine);
    fireEvent.focus(input);
    fireEvent.blur(input);
    type(input, "71,35");
    fireEvent.blur(input);
    expect(save).not.toHaveBeenCalled();
  });

  it("imposes nothing after Escape, even when the stored PU changed during the edit", () => {
    const { save, setItem, input } = renderCell(computedLine);
    type(input, "56,66");
    // Another write recomputes the line meanwhile: the PU shown at focus is no longer the stored one.
    setItem({ ...computedLine, pu_ht_cents: 7500 });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);
    expect(save).not.toHaveBeenCalled();
    expect(input).toHaveValue("75,00");
  });

  it("returns a refused draft to the stored PU and announces why", () => {
    const { save, input } = renderCell(computedLine);
    for (const value of ["0", "12,345", "-3", "=1/0"]) {
      type(input, value);
      expect(input).toHaveAttribute("aria-invalid", "true");
      fireEvent.blur(input);
      expect(input).toHaveValue("71,35");
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByRole("alert")).toHaveTextContent(`« ${value} » n'est pas un PU accepté`);
      expect(input).toHaveAccessibleDescription(/Le PU de la ligne est gardé/u);
      fireEvent.focus(input);
      expect(input).toHaveAttribute("aria-invalid", "true");
      fireEvent.keyDown(input, { key: "Escape" });
      fireEvent.blur(input);
      expect(input).not.toHaveAttribute("aria-invalid");
      expect(screen.queryByRole("alert")).toBeNull();
    }
    expect(save).not.toHaveBeenCalled();
  });

  it("returns to the computed PU when an imposed PU is cleared, and describes the gap with the field", () => {
    const { save, input } = renderCell(imposedLine, imposedGrid);
    expect(screen.getByLabelText("Écart avec le PU calculé pour Tube cuivre")).toHaveTextContent("-20,6 %");
    expect(input).toHaveAccessibleDescription(/^PU imposé\. PU calculé 71,35\s€, écart -14,69\s€ \(-20,6\s%\)\.$/u);
    type(input, "");
    fireEvent.blur(input);
    expect(save).toHaveBeenCalledExactlyOnceWith(imposedLine.id, { imposed_pu_ht_cents: null }, { persist: true });
  });
});

describe("V3ImposedPuField (mobile editor)", () => {
  function renderField(item: Item, grid: EstimateV3GridModel | null = null) {
    const save = vi.fn();
    render(<EstimateV3GridProvider value={grid}><V3ImposedPuField item={item} isReadOnly={false} onPatchItem={save} /></EstimateV3GridProvider>);
    return { save, input: screen.getByLabelText(`PU de vente imposé HT pour ${item.title}`) };
  }

  it("sur mobile, distingue un PU identique d’un calcul volontaire et arrondit au centime", () => {
    const { save, input } = renderField(computedLine);
    type(input, "71,35");
    fireEvent.blur(input);
    expect(save).not.toHaveBeenCalled();
    type(input, "=64,995+6,35");
    fireEvent.blur(input);
    expect(save).toHaveBeenCalledExactlyOnceWith(computedLine.id, { imposed_pu_ht_cents: 7135 }, { persist: true });
  });

  it("is empty on a computed PU and imposes a typed PU", () => {
    const { save, input } = renderField(computedLine);
    expect(input).toHaveValue("");
    type(input, "56,66");
    fireEvent.blur(input);
    expect(save).toHaveBeenCalledExactlyOnceWith(computedLine.id, { imposed_pu_ht_cents: 5666 }, { persist: true });
  });

  it("shows the imposed PU with its gap, and clears it to the computed PU", () => {
    const { save, input } = renderField(imposedLine, imposedGrid);
    expect(input).toHaveValue("56,66");
    expect(input).toHaveAccessibleDescription(/^PU imposé\. PU calculé 71,35\s€, écart -14,69\s€/u);
    type(input, "");
    fireEvent.blur(input);
    expect(save).toHaveBeenCalledExactlyOnceWith(imposedLine.id, { imposed_pu_ht_cents: null }, { persist: true });
  });

  it("imposes nothing after Escape, and returns a refused draft with its reason", () => {
    const { save, input } = renderField(imposedLine, imposedGrid);
    type(input, "40");
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);
    type(input, "0");
    fireEvent.blur(input);
    expect(input).toHaveValue("56,66");
    expect(screen.getByRole("alert")).toHaveTextContent("« 0 » n'est pas un PU accepté");
    expect(save).not.toHaveBeenCalled();
  });
});
