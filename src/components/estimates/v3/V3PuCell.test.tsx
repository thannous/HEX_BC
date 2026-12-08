import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { UiLanguageProvider } from "@/components/i18n/ui-copy";
import { EstimateV3GridProvider } from "@/components/estimates/v3/V3LineCells";
import { V3ImposedPuField, V3PuCell } from "@/components/estimates/v3/V3PuCell";
import { useSpreadsheetNavigation } from "@/hooks/useSpreadsheetNavigation";
import type { EstimateV3LineResult } from "@/lib/estimates/engine-v3";
import type { EstimateV3GridModel } from "@/lib/estimates/v3-editor";
import { SENT_ENGINE_1_LINE } from "@/test/fixtures/sent-estimate";

// PU imposé (décision du 08/12/2026) : la cellule « PU HT » d'une v3 impose le PU saisi ; la vider revient au PU calculé.
// Valeurs fictives : PU calculé 71,35 €, vendu 56,66 €.

type Item = typeof SENT_ENGINE_1_LINE;
const computedLine = { ...SENT_ENGINE_1_LINE, title: "Tube cuivre", pricing_status: "priced" as const, pu_ht_cents: 7135,
  imposed_pu_ht_cents: null } as Item;
const imposedLine = { ...computedLine, pu_ht_cents: 5666, imposed_pu_ht_cents: 5666 } as Item;
const engine = { id: imposedLine.id, pu_ht_cents: 5666, computed_pu_ht_cents: 7135, gross_ht_cents: 5666,
  cost_ht_cents: 5000, pu_imposed: true } as EstimateV3LineResult;
const imposedGrid: EstimateV3GridModel = { lines: new Map([[imposedLine.id, engine]]), allowedTaxRatesBp: [2000] };

/** The cell under the grid's real navigation; `setItem` replaces the stored line meanwhile (another save, a reread). */
function renderCell(initial: Item, grid: EstimateV3GridModel | null = null) {
  const cell = { rowId: initial.id, columnKey: "pu_ht" };
  const rows = [{ rowId: initial.id, columnKeys: [cell.columnKey] }];
  const save = vi.fn();
  let setItem!: (item: Item) => void;
  function PuEditor() {
    const [item, replace] = useState(initial);
    setItem = replace;
    const navigation = useSpreadsheetNavigation({ rows });
    return <V3PuCell item={item} cell={cell} navigation={navigation} cellProps={navigation.getCellProps(cell)}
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
  it("imposes the PU typed in the cell, in cents", () => {
    const { save, input } = renderCell(computedLine);
    type(input, "56,66");
    fireEvent.blur(input);
    expect(save).toHaveBeenCalledExactlyOnceWith(computedLine.id, { imposed_pu_ht_cents: 5666 }, { persist: true });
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
    for (const value of ["0", "12,345", "-3"]) {
      type(input, value);
      expect(input).toHaveAttribute("aria-invalid", "true");
      fireEvent.blur(input);
      expect(input).toHaveValue("71,35");
      expect(input).not.toHaveAttribute("aria-invalid");
      expect(screen.getByRole("alert")).toHaveTextContent(`« ${value} » n'est pas un PU accepté`);
      expect(input).toHaveAccessibleDescription(/Le PU de la ligne est gardé/u);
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

describe("V3PuCell in another language", () => {
  it("describes the imposed PU and its gap in the reader's language, with the amounts", async () => {
    localStorage.setItem("mergeone.ui.language", "en");
    vi.stubGlobal("fetch", async (url: string) => new Response(readFileSync(resolve("public", "." + url), "utf8")));
    const cell = { rowId: imposedLine.id, columnKey: "pu_ht" };
    const rows = [{ rowId: cell.rowId, columnKeys: [cell.columnKey] }];
    function PuEditor() {
      const navigation = useSpreadsheetNavigation({ rows });
      return <V3PuCell item={imposedLine} cell={cell} navigation={navigation} cellProps={navigation.getCellProps(cell)}
        editorProps={navigation.getEditorProps<HTMLInputElement>(cell)} isReadOnly={false} onPatchItem={vi.fn()} />;
    }
    try {
      render(<UiLanguageProvider><EstimateV3GridProvider value={imposedGrid}><PuEditor /></EstimateV3GridProvider></UiLanguageProvider>);
      await waitFor(() => expect(document.documentElement.lang).toBe("en"));
      const input = screen.getByLabelText("Sale unit price excl. tax for Tube cuivre");
      expect(input).toHaveAccessibleDescription(
        /^Fixed unit price\. Calculated unit price 71,35\s€, gap -14,69\s€ \(-20,6\s%\)\.$/u);
      expect(screen.getByLabelText("Gap from the calculated unit price for Tube cuivre")).toHaveTextContent("-20,6 %");
    } finally {
      vi.unstubAllGlobals();
      localStorage.removeItem("mergeone.ui.language");
      document.documentElement.lang = "fr";
    }
  });
});
